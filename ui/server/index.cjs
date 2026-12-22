const express = require('express');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const { StringDecoder } = require('node:string_decoder');
const { createOriginGuard, validateItemIds } = require('./security.cjs');
const { API_PORT, DEV_PORT } = require('./ports.cjs');

// Named protocol/config literals that must not be inlined at each call site.
const CHILD_TIMEOUT_MS = 300000;
const EXIT_OPTIONAL_RESTORE_UNAVAILABLE = 4;

const app = express();
app.use(express.json({ limit: '10mb' }));

// Structured error for malformed JSON bodies: express.json() throws a
// SyntaxError that would otherwise reach Express's default error handler and
// answer HTML - the frontend's res.json() would then fail with its own parse
// error instead of showing the real cause (delphi walkthrough 2026-10-16).
app.use((err, req, res, next) => {
  if (err.type === 'entity.parse.failed' || err instanceof SyntaxError) {
    return res.status(400).json({ error: 'Malformed JSON body' });
  }
  next(err);
});

// Server start
// Bind loopback ONLY: this server spawns admin-privileged, destructive
// clean-residuals.ps1. Default app.listen() binds 0.0.0.0 (all interfaces),
// exposing those endpoints to the LAN. Override via HOST only deliberately.
const HOST = process.env.HOST || '127.0.0.1';
const PORT = API_PORT;

// Loopback does not stop a browser: any page the user opens can POST here.
// `app.use(cors())` used to answer those with Access-Control-Allow-Origin: *, so
// even the response was readable cross-origin. The dev server proxies /api
// (ui/vite.config.ts) and production serves the SPA from this same origin, so no
// CORS is needed; the guard rejects browser cross-origin requests instead.
const originGuard = createOriginGuard({
  allowedOrigins: (process.env.ALLOWED_ORIGINS || `http://localhost:${DEV_PORT},http://127.0.0.1:${DEV_PORT}`)
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean),
});
app.use('/api', originGuard);

// Paths
// PROJECT_ROOT is a module contract (round-2 walkthrough 2026-10-16): it is the
// single authority for where /api/confirm writes confirmed-ids.json and where
// the PowerShell pipeline is spawned. It is intentionally NOT environment
// overridable - an env-driven root would let a caller redirect where deletion
// credentials land. ui/server/index.test.mjs pins exports.PROJECT_ROOT to the
// repo root structurally.
const PROJECT_ROOT = path.resolve(__dirname, '../..');
const SCRIPTS_DIR = path.join(PROJECT_ROOT, 'references', 'scripts');

const POWERSHELL = 'powershell.exe';
const PS_FLAGS = ['-ExecutionPolicy', 'Bypass', '-NoProfile', '-NonInteractive'];

function createOutputCollector(child) {
  const output = { stdout: '', stderr: '' };
  const stdoutDecoder = new StringDecoder('utf8');
  const stderrDecoder = new StringDecoder('utf8');
  child.stdout.on('data', data => { output.stdout += stdoutDecoder.write(data); });
  child.stderr.on('data', data => { output.stderr += stderrDecoder.write(data); });
  return {
    output,
    finish() {
      output.stdout += stdoutDecoder.end();
      output.stderr += stderrDecoder.end();
    },
  };
}

// ====== HELPER: Run PowerShell and return output ======
function runPS(scriptName, args = []) {
  return new Promise((resolve, reject) => {
    const fullArgs = [
      ...PS_FLAGS,
      '-File', path.join(SCRIPTS_DIR, scriptName),
      ...args
    ];

    const child = spawn(POWERSHELL, fullArgs, {
      cwd: PROJECT_ROOT,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const { output, finish } = createOutputCollector(child);
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
      reject(new Error(`Script ${scriptName} timed out after 300s`));
    }, CHILD_TIMEOUT_MS);

    child.on('close', (code) => {
      clearTimeout(timer);
      if (timedOut) return;
      finish();
      if (code === 0) {
        resolve(output.stdout.trim());
      } else {
        // 带上真实退出码：/api/restore-point 必须区分「4=可选层未建立（可继续）」
        // 与「1/2/3=真失败」，两者对用户的含义完全不同。
        const err = new Error(output.stderr.trim() || `Exit code: ${code} for ${scriptName}`);
        err.exitCode = code;
        reject(err);
      }
    });

    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

function attachChunkedLines(stream, onLine, prefix = '') {
  let buffer = '';
  const decoder = new StringDecoder('utf8');
  const consume = (line) => {
    const text = line.trim();
    if (text) onLine(prefix + text);
  };
  stream.on('data', (data) => {
    buffer += decoder.write(data);
    let newline = buffer.indexOf('\n');
    while (newline !== -1) {
      consume(buffer.slice(0, newline));
      buffer = buffer.slice(newline + 1);
      newline = buffer.indexOf('\n');
    }
  });
  stream.on('end', () => {
    buffer += decoder.end();
    consume(buffer);
    buffer = '';
  });
}

// ====== HELPER: Stream PowerShell output ======
function streamPS(scriptName, args = [], onLine, onDone, onError) {
  const fullArgs = [
    ...PS_FLAGS,
    '-File', path.join(SCRIPTS_DIR, scriptName),
    ...args
  ];

  const child = spawn(POWERSHELL, fullArgs, {
    cwd: PROJECT_ROOT,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    child.kill();
    onError('Script timed out');
  }, CHILD_TIMEOUT_MS);

  attachChunkedLines(child.stdout, onLine);
  attachChunkedLines(child.stderr, onLine, '[stderr] ');

  child.on('close', (code) => {
    clearTimeout(timer);
    if (timedOut) return;
    // 把真实退出码一并交给调用方：REQ-026 的 10..15 是「清理/回滚到底怎么样」的唯一
    // 机读信号，只回一句 "exited with code N" 的字符串会让 UI 无法区分「已修复」与「仍受损」。
    if (code === 0) {
      onDone(code);
    } else {
      onError(`Process exited with code ${code}`, code);
    }
  });

  child.on('error', (err) => {
    clearTimeout(timer);
    onError(err.message);
  });

  return child;
}

// ====== JSON file helpers ======
function readJSON(filename) {
  const filepath = path.join(PROJECT_ROOT, filename);
  try {
    if (fs.existsSync(filepath)) {
      return JSON.parse(fs.readFileSync(filepath, 'utf8'));
    }
  } catch (e) {
    console.warn(`Failed to read ${filepath}:`, e.message);
  }
  return null;
}

// ====== HELPER: honest two-layer protection status ======
// REQ-014 / DD-011 / AC-023 / AC-065：UI 只能转述盘上真实存在的证据。
// 「保护」分两层，绝不能混为一谈（REQ-017）：
//   (a) 强制逐项精准保护 = 本轮删除之前由 clean-residuals.ps1 创建的 rollback-journal.json。
//       它不可用时清理会在第一次删除前中止，所以这里**不**替尚未开始的本轮预先宣称
//       「已就绪」，只报机制 + 遗留的未完成日志（那才是「上一轮没修好」的真实信号）。
//   (b) 可选系统还原点 = 尽力而为的最后手段，唯一权威来源是 restore-status.json。
// 读不到 / 解析不了 / 字段缺失 → 一律如实返回「不知道」，绝不默认成可用。
const RECOVERY_WINDOW_HOURS = 24;

// PowerShell 写的 JSON 常常带 UTF-8 BOM，Node 的 JSON.parse 会因此直接抛错。
function readJSONFile(filepath) {
  try {
    return JSON.parse(fs.readFileSync(filepath, 'utf8').replace(/^\uFEFF/, ''));
  } catch (e) {
    return { __error: e.message };
  }
}

function listBackupDirs() {
  try {
    return fs.readdirSync(PROJECT_ROOT, { withFileTypes: true })
      .filter(d => d.isDirectory() && d.name.startsWith('backup-'))
      .map(d => ({ name: d.name, full: path.join(PROJECT_ROOT, d.name) }));
  } catch {
    return [];
  }
}

// 同名文件在各备份目录里取「最近写入」的那份——与 clean-residuals.ps1 的
// Get-OptionalProtectionStatus 同一口径（按 LastWriteTime，不按目录名排序）。
function isJSONRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function considerBackupFile(best, dir, fileName) {
  const file = path.join(dir.full, fileName);
  try {
    if (!fs.existsSync(file)) return best;
    const stat = fs.statSync(file);
    if (best && stat.mtimeMs <= best.mtimeMs) return best;
    return { file, dir: dir.name, mtime: stat.mtimeMs };
  } catch {
    return best;
  }
}

function newestFileInBackups(dirs, fileName) {
  let best = null;
  for (const dir of dirs) {
    best = considerBackupFile(best, dir, fileName);
  }
  return best;
}

function createRestorePointStatus() {
  return {
    state: 'unknown',
    enabled: false,
    attempted: null,
    detail: '',
    source: null,
    timestamp: null,
  };
}

function getRestorePointDetail(enabled, attempted) {
  if (enabled) return '系统还原点已建立（尽力而为的最后手段）';
  if (attempted === false) return '按请求跳过（-SkipRestorePoint），未尝试建立';
  return '系统还原点未建立（System Protection 关闭 / 24h 节流 / 无权限）';
}

function isRestorePointDocument(doc) {
  return isJSONRecord(doc) && 'restore_point_enabled' in doc;
}

function getRestorePointAttempted(value) {
  return typeof value === 'boolean' ? value : null;
}

function applyRestorePointDocument(status, doc) {
  if (!isRestorePointDocument(doc)) {
    status.detail = 'restore-status.json 缺少有效状态字段';
    return status;
  }
  status.enabled = doc.restore_point_enabled === true;
  status.state = status.enabled ? 'available' : 'unavailable';
  status.attempted = getRestorePointAttempted(doc.restore_point_attempted);
  status.timestamp = doc.timestamp || null;
  status.detail = getRestorePointDetail(status.enabled, status.attempted);
  return status;
}

function readRestorePointStatus(dirs) {
  const status = createRestorePointStatus();
  const hit = newestFileInBackups(dirs, 'restore-status.json');
  if (!hit) {
    status.state = 'unavailable';
    status.detail = 'restore-status.json 不存在（从未运行 create-restore-point.ps1，或该步骤失败）';
    return status;
  }
  status.source = `${hit.dir}/restore-status.json`;
  const doc = readJSONFile(hit.file);
  if (doc?.__error) {
    status.detail = `restore-status.json 不可解析：${doc.__error}`;
    return status;
  }
  return applyRestorePointDocument(status, doc);
}

function pickText(record, key) {
  return record[key] || null;
}

function normalizeJournal(dir, doc) {
  return {
    backup_dir: dir.name,
    run_id: pickText(doc, 'run_id'),
    created_at: pickText(doc, 'created_at'),
    completed_at: pickText(doc, 'completed_at'),
    unfinished: !doc.completed_at,
    entries: Array.isArray(doc.entries) ? doc.entries.length : 0,
  };
}

function readJournal(dir) {
  const file = path.join(dir.full, 'rollback-journal.json');
  if (!fs.existsSync(file)) return null;
  const doc = readJSONFile(file);
  if (!isJSONRecord(doc) || doc.__error) return null;
  return normalizeJournal(dir, doc);
}

function readJournals(dirs) {
  const journals = [];
  for (const dir of dirs) {
    const journal = readJournal(dir);
    if (journal) journals.push(journal);
  }
  return journals;
}

function pickField(record, camelCase, pascalCase) {
  return record[camelCase] ?? record[pascalCase] ?? null;
}

function normalizeVerdict(verdict) {
  if (!isJSONRecord(verdict)) return null;
  return {
    item_id: pickField(verdict, 'item_id', 'ItemId'),
    kind: pickField(verdict, 'kind', 'Kind'),
    target: pickField(verdict, 'target', 'Target'),
    verdict: pickField(verdict, 'verdict', 'Verdict'),
    reason: pickField(verdict, 'reason', 'Reason'),
    evidence_incomplete: verdict.evidence_incomplete ?? (verdict.EvidenceIncomplete === true),
  };
}

function normalizeRollbackVerdicts(value) {
  if (!Array.isArray(value)) return [];
  return value.map(normalizeVerdict).filter(Boolean);
}

function createRollbackResult(hit, doc) {
  return {
    backup_dir: hit.dir,
    run_id: pickText(doc, 'run_id'),
    executed_at: pickText(doc, 'executed_at'),
    within_window: doc.within_window === true,
    counts: isJSONRecord(doc.counts) ? doc.counts : {},
    verdicts: normalizeRollbackVerdicts(doc.verdicts),
  };
}

function readLastRollback(dirs) {
  const hit = newestFileInBackups(dirs, 'rollback-result.json');
  if (!hit) return null;
  const doc = readJSONFile(hit.file);
  if (!isJSONRecord(doc) || doc.__error) return null;
  return createRollbackResult(hit, doc);
}

function getBackupStatus(dirs = listBackupDirs()) {
  const journals = readJournals(dirs);
  const pending = journals.filter(j => j.unfinished)
    .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));

  return {
    restore_point: readRestorePointStatus(dirs),
    precise_protection: {
      mechanism: 'rollback-journal.json + 逐项 pre-image，在第一次删除之前建立；建立失败则中止清理',
      journals: journals.length,
      unfinished: pending.length,
      newest_unfinished: pending[0] || null,
    },
    last_rollback: readLastRollback(dirs),
    recovery_window_hours: RECOVERY_WINDOW_HOURS,
  };
}

// ====== API Routes ======

// Streaming endpoints (scan, cleanup) share the same NDJSON framing; keep it in one place
// so a header change cannot land on one route and miss the other.
function startStream(res) {
  res.writeHead(200, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Transfer-Encoding': 'chunked',
    'X-Content-Type-Options': 'nosniff',
  });
  return (type, text, extra = {}) => {
    res.write(JSON.stringify({ type, text, timestamp: Date.now(), ...extra }) + '\n');
  };
}

// GET /api/backup-status - Real protection state (never a promise)
app.get('/api/backup-status', (req, res) => {
  res.json(getBackupStatus());
});

// GET /api/report - Load existing final-report.json
app.get('/api/report', (req, res) => {
  const report = readJSON('final-report.json');
  if (report) {
    res.json(report);
  } else {
    res.status(404).json({ error: 'No report found' });
  }
});

// POST /api/scan - Run full scan pipeline (streaming)
app.post('/api/scan', (req, res) => {
  const emit = startStream(res);

  const scripts = [
    { name: 'create-restore-point.ps1', label: '正在创建系统还原点...' },
    { name: 'build-installed-index.ps1', label: '正在构建已安装软件索引...' },
    { name: 'scan-uninstalled.ps1', label: '正在扫描已卸载残留...' },
    { name: 'scan-filesystem-residuals.ps1', label: '正在扫描文件系统残留...' },
    { name: 'scan-residuals.ps1', label: '正在扫描注册表/服务/任务残留...' },
    { name: 'generate-report.ps1', label: '正在生成最终报告...' },
  ];

  let idx = 0;

  function runNext() {
    if (idx >= scripts.length) {
      // Done - emit report data
      const report = readJSON('final-report.json');
      if (report) {
        emit('done', '扫描完成', { report });
      } else {
        emit('error', '扫描完成但未找到报告文件');
      }
      res.end();
      return;
    }

    const script = scripts[idx];
    emit('step', script.label);

    const child = streamPS(
      script.name,
      [],
      (line) => emit('info', line),
      () => {
        emit('success', `${script.name} 完成`);
        idx++;
        runNext();
      },
      (err, code) => {
        // 某些脚本在特定机器上会失败——记录并继续。
        // 但要如实分类：create-restore-point.ps1 的 4 是「可选还原点未建立」这一
        // 已知状态（REQ-004），不是脚本坏了。标成 error 会让人以为扫描失败。
        if (script.name === 'create-restore-point.ps1' && code === EXIT_OPTIONAL_RESTORE_UNAVAILABLE) {
          emit('caution', '可选系统还原点未建立（System Protection 关闭 / 24h 节流 / 无权限）；强制逐项精准保护不受影响，扫描继续');
        } else {
          emit('error', `${script.name}: ${err}`);
        }
        idx++;
        runNext();
      }
    );

    // Store child reference for abort
    req.on('close', () => {
      if (!child.killed) child.kill();
    });
  }

  runNext();
});

// POST /api/confirm - Save selected IDs
app.post('/api/confirm', (req, res) => {
  const { ids } = req.body;
  const checked = validateItemIds(ids);
  if (!checked.ok) {
    return res.status(400).json({ error: checked.error });
  }
  // Write as single-line JSON array (matching PS format)
  const filepath = path.join(PROJECT_ROOT, 'confirmed-ids.json');
  fs.writeFileSync(filepath, JSON.stringify(ids), 'utf8');
  res.json({ ok: true, count: ids.length });
});

// POST /api/cleanup - Run cleanup or dry-run (streaming)
app.post('/api/cleanup', (req, res) => {
  const { dryRun } = req.body;
  const emit = startStream(res);

  const confirmPath = path.join(PROJECT_ROOT, 'confirmed-ids.json');
  if (!fs.existsSync(confirmPath)) {
    emit('error', '未找到 confirmed-ids.json，请先确认选择');
    res.end();
    return;
  }

  // clean-residuals.ps1 is invoked with -File (does NOT change the process cwd,
  // which stays PROJECT_ROOT). Pass an ABSOLUTE path so the ConfirmFile resolves
  // deterministically; a wrong relative path previously escaped the repo and,
  // combined with the script's old fail-open branch, silently over-deleted.
  const args = ['-ConfirmFile', confirmPath];
  if (dryRun) args.push('-DryRun');

  emit('step', dryRun ? '正在执行 DryRun 预览...' : '正在执行清理...');

  const child = streamPS(
    'clean-residuals.ps1',
    args,
    (line) => emit('info', line),
    () => {
      emit('success', dryRun ? 'DryRun 预览完成' : '清理完成');
      const log = readJSON('cleanup-log.json');
      if (log) {
        emit('done', '操作完成', { log, exit_code: 0 });
      }
      res.end();
    },
    (err, code) => {
      // Even on error, try to read log
      const log = readJSON('cleanup-log.json');
      if (log) {
        // 退出码必须原样带出去：REQ-026 用它区分 10/11/12/13/14/15
        // （「部分失败但已回滚」与「仍受损」是两件事）。
        emit('done', '操作完成（有错误）', { log, exit_code: code ?? null, detail: err });
      } else {
        emit('error', err);
      }
      res.end();
    }
  );

  const cancelChild = () => {
    if (!child.killed) child.kill();
  };
  // req close also fires after a normal body; only abort or an unfinished response means the client left.
  req.on('aborted', cancelChild);
  res.on('close', () => {
    if (!res.writableEnded) cancelChild();
  });
});

// GET /api/cleanup-log - Get cleanup-log.json
app.get('/api/cleanup-log', (req, res) => {
  const log = readJSON('cleanup-log.json');
  if (log) {
    res.json(log);
  } else {
    res.status(404).json({ error: 'No cleanup log found' });
  }
});

// GET /api/status - Check overall status
app.get('/api/status', (req, res) => {
  const hasReport = fs.existsSync(path.join(PROJECT_ROOT, 'final-report.json'));
  const hasConfirmed = fs.existsSync(path.join(PROJECT_ROOT, 'confirmed-ids.json'));
  const hasLog = fs.existsSync(path.join(PROJECT_ROOT, 'cleanup-log.json'));

  res.json({
    has_report: hasReport,
    has_confirmed: hasConfirmed,
    has_log: hasLog,
  });
});

// POST /api/restore-point - Try to establish the OPTIONAL layer and report what happened
app.post('/api/restore-point', async (req, res) => {
  try {
    await runPS('create-restore-point.ps1');
    // 成功也不说「已备份」——读盘上的状态文件，按事实回答（REQ-004 / AC-018）。
    res.json({ ok: true, backup: getBackupStatus() });
  } catch (err) {
    // 4 = 尽力而为层没建立起来。注册表备份与强制精准保护都不受影响，
    // 所以这是「如实的 200」，不是 500——把它报成服务器错误反而会让人以为清理坏了。
    if (err.exitCode === EXIT_OPTIONAL_RESTORE_UNAVAILABLE) {
      res.json({ ok: false, optional_layer_unavailable: true, backup: getBackupStatus() });
      return;
    }
    res.status(500).json({ error: err.message, exit_code: err.exitCode ?? null });
  }
});

// API 404 必须在静态 SPA 分支之前：带 dist 部署时，未知 /api 路由此前会掉进
// app.get('*') 且该分支对 /api 路径不回应任何内容（2026-10-16 路由测试抓到：
// 浏览器端表现为永久挂起，连 404 都没有）。
app.all('/api/*', (req, res) => {
  res.status(404).json({ error: 'Not found' });
});

// Serve static frontend in production
const DIST_DIR = path.resolve(__dirname, '../dist');
if (fs.existsSync(DIST_DIR)) {
  app.use(express.static(DIST_DIR));
  app.get('*', (req, res) => {
    if (!req.path.startsWith('/api')) {
      res.sendFile(path.join(DIST_DIR, 'index.html'));
    }
  });
}

// HOST / PORT and the loopback rationale live with the origin guard at the top.
// 可测性（2026-10-16 审计 P3）：此前本文件在顶层无条件 app.listen —— require 即起服务、
// 撞 3456 端口，516 行的服务器壳因此零测试。现在：被 require（vitest）时只导出 app，
// 直接执行时才监听 —— 生产行为（node server/index.cjs）不变。
if (require.main === module) {
  app.listen(PORT, HOST, () => {
    console.log(`API server running on http://${HOST}:${PORT}`);
    console.log(`Project root: ${PROJECT_ROOT}`);
    console.log(`Scripts dir: ${SCRIPTS_DIR}`);
  });
}

module.exports = { app, PROJECT_ROOT, getBackupStatus, runPS, streamPS };
