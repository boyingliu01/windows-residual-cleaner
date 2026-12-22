#!/usr/bin/env node
// Full regression + product coverage for the repository's push-stage Gate T.
//
// Why this exists (docs/gate-operations.md §4.3 I-6/I-7): xp-gate's push-stage
// "full suite + coverage" helper prefers a root `package.json` `test:coverage`
// script. Without one it runs the root vitest runner and reports the TypeScript
// subset's coverage (88.03% at 2026-12-17) as if it were the project's coverage,
// while the product code of this repository is PowerShell and its coverage lives
// in Pester's JaCoCo `coverage.xml` (83.35% LINE at 2026-12-17, floor 80%).
//
// The script therefore owns the whole push-stage measurement in one place:
//   1. PowerShell Pester suite (the product suite) with JaCoCo coverage output
//      to coverage.xml, over the same source/test discovery the xp-gate adapter
//      uses (so the denominator is the product files, not test files);
//   2. the two JavaScript suites (server at the root, UI under ui/) without
//      coverage, so a push still runs the full regression;
//   3. removes stale JS coverage summary files that the gate would otherwise
//      prefer over the PowerShell number, and prints the PowerShell LINE
//      coverage as a "Total | <pct> | ..." row the gate's table fallback reads.
//
// A failing suite exits non-zero, so Gate T blocks instead of reporting a
// coverage number for a red suite.

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const COVERAGE_XML = path.join(ROOT, 'coverage.xml');
const MANIFEST_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'wrc-coverage-'));

// Named limits so the principles rule sees initializers, not inlined literals.
const COVERAGE_TIMEOUT_MS = 900000;
const MAX_BUFFER_MB = 64;
const MAX_BUFFER_BYTES = MAX_BUFFER_MB * 1024 * 1024;

// Mirrors the prune list in xp-gate adapters/powershell.sh (#538, #573):
// artifact directories are not product code and must not enter the denominator
// or test discovery.
const PRUNE_NAMES = new Set([
  '.git',
  'node_modules',
  'dist',
  'coverage',
  '.worktrees',
  '.delphi-work',
  '.workbuddy',
  '.sprint-state',
  'wrc-drill',
  '.xp-gate',
  '.vscode',
  '.idea',
  '.qoder',
]);

const PRUNED_TREES = new Set([
  'plugins/claude-code/skills',
  'plugins/opencode/skills',
  'plugins/qoder/skills',
  'src/npm-package/skills',
  'src/npm-package/plugins',
]);

for (const line of readLines('.xp-gate-powershell-prune-dirs')) {
  if (line) PRUNE_NAMES.add(line);
}

function readLines(relPath) {
  const full = path.join(ROOT, relPath);
  if (!fs.existsSync(full)) return [];
  try {
    return fs
      .readFileSync(full, 'utf8')
      .replace(/^\uFEFF/, '')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith('#'));
  } catch (err) {
    // An unreadable prune-list must never silently widen the coverage scope
    // (that would change the denominator the gate reports).
    console.error(`cannot read ${relPath}: ${err.message}`);
    return [];
  }
}

function readDir(dirRel) {
  try {
    return fs.readdirSync(path.join(ROOT, dirRel), { withFileTypes: true });
  } catch {
    return [];
  }
}

function joinRel(dirRel, name) {
  return dirRel ? `${dirRel}/${name}` : name;
}

function isPruned(rel) {
  const name = rel.slice(rel.lastIndexOf('/') + 1);
  return PRUNE_NAMES.has(name) || PRUNED_TREES.has(rel);
}

function isPowerShellFile(entry) {
  return entry.isFile() && entry.name.toLowerCase().endsWith('.ps1');
}

function walk(dirRel, out) {
  for (const entry of readDir(dirRel)) {
    const rel = joinRel(dirRel, entry.name);
    if (isPruned(rel)) continue;
    if (entry.isDirectory()) walk(rel, out);
    if (isPowerShellFile(entry)) out.push(rel);
  }
}

function discoverPowerShellFiles() {
  const found = [];
  const tests = [];
  const sources = [];
  walk('', found);
  for (const rel of found) {
    if (/\.Tests\.ps1$/i.test(rel)) tests.push(rel);
    else if (!isCoverageIgnored(rel)) sources.push(rel);
  }
  return { tests, sources };
}

// `.xp-gate-powershell-coverage-ignore`: one glob per line (currently empty and
// expected to stay empty). Honored here so the runner and the adapter cannot
// drift if the file ever gains an entry.
function isCoverageIgnored(rel) {
  const normalized = rel.split('\\').join('/');
  return readLines('.xp-gate-powershell-coverage-ignore').some((pattern) => {
    const re = new RegExp(
      '^' +
        pattern
          .split('\\').join('/')
          .replace(/[.+^${}()|[\]\\]/g, '\\$&')
          .replace(/\*/g, '[^/]*')
          .replace(/\?/g, '[^/]') +
        '$'
    );
    return re.test(normalized);
  });
}

function childOptions(cwd) {
  return {
    cwd,
    encoding: 'utf8',
    timeout: Number(process.env.WRC_COVERAGE_TIMEOUT_MS || COVERAGE_TIMEOUT_MS),
    maxBuffer: MAX_BUFFER_BYTES,
  };
}

function reportFailure(label, res) {
  process.stdout.write(res.stdout || '');
  process.stderr.write(res.stderr || '');
  if (res.error) console.error(`${label}: ${res.error.message}`);
  else console.error(`${label} failed; no coverage is reported.`);
}

function finishRun(label, res) {
  if (!res.error && res.status === 0) return res;
  reportFailure(label, res);
  process.exit(1);
}

function runPester(tests, sources) {
  const manifest = path.join(MANIFEST_DIR, 'manifest.json');
  const runner = path.join(MANIFEST_DIR, 'run-pester.ps1');
  try {
    fs.writeFileSync(manifest, JSON.stringify({ tests, sources, coverageXml: COVERAGE_XML }));
    fs.writeFileSync(
      runner,
      [
        'param([string]$ManifestPath)',
        "$m = [System.IO.File]::ReadAllText($ManifestPath, [System.Text.Encoding]::UTF8) | ConvertFrom-Json",
        '$cfg = New-PesterConfiguration',
        '$cfg.Run.Path = @($m.tests)',
        '$cfg.Run.PassThru = $true',
        "$cfg.Output.Verbosity = 'Minimal'",
        '$cfg.CodeCoverage.Enabled = $true',
        '$cfg.CodeCoverage.Path = @($m.sources)',
        "$cfg.CodeCoverage.OutputFormat = 'JaCoCo'",
        '$cfg.CodeCoverage.OutputPath = $m.coverageXml',
        '$results = Invoke-Pester -Configuration $cfg',
        'Write-Host ("PESTER_RESULT passed={0} failed={1} total={2}" -f $results.PassedCount, $results.FailedCount, $results.TotalCount)',
        'if ($results.FailedCount -gt 0) { exit 1 }',
        'exit 0',
        '',
      ].join('\n')
    );
  } catch (err) {
    console.error(`cannot prepare PowerShell suite fixtures: ${err.message}`);
    process.exit(1);
  }
  const res = finishRun(
    'PowerShell suite',
    spawnSync(
      'pwsh',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', runner, manifest],
      childOptions(ROOT)
    )
  );
  const summary = (res.stdout || '')
    .split(/\r?\n/)
    .filter((line) => line.startsWith('PESTER_RESULT '))
    .pop();
  console.log(`PowerShell suite: ${summary || 'PESTER_RESULT unavailable'}`);
}

function readLineCoverage() {
  let xml;
  try {
    xml = fs.readFileSync(COVERAGE_XML, 'utf8');
  } catch {
    console.error('coverage.xml was not produced by the PowerShell suite.');
    process.exit(1);
  }
  const matches = [...xml.matchAll(/<counter\s+type="LINE"\s+missed="(\d+)"\s+covered="(\d+)"\s*\/>/g)];
  if (matches.length === 0) {
    console.error('coverage.xml has no LINE counter (JaCoCo report level).');
    process.exit(1);
  }
  const last = matches[matches.length - 1];
  const missed = Number(last[1]);
  const covered = Number(last[2]);
  const total = missed + covered;
  if (total === 0) {
    console.error('coverage.xml LINE counter covers 0 lines; refusing to report 0%.');
    process.exit(1);
  }
  return (covered / total) * 100;
}

function runJsSuite(label, scriptPath, cwd) {
  if (!fs.existsSync(scriptPath)) {
    console.error(`${label}: runner not found at ${scriptPath}`);
    process.exit(1);
  }
  let res;
  try {
    res = spawnSync(process.execPath, [scriptPath, 'run'], childOptions(cwd));
  } catch (err) {
    console.error(`${label} suite: ${err.message}`);
    process.exit(1);
  }
  finishRun(`${label} suite`, res);
  console.log(`${label} suite: passed`);
}

function removeStaleJsSummaries() {
  // Gate T prefers coverage/coverage-summary.json and coverage/coverage-final.json
  // over the printed table. A leftover from a commit-time vitest run would put
  // the TypeScript subset's number back in front of the PowerShell one.
  for (const name of ['coverage-summary.json', 'coverage-final.json']) {
    const full = path.join(ROOT, 'coverage', name);
    if (!fs.existsSync(full)) continue;
    try {
      fs.unlinkSync(full);
    } catch (err) {
      // Stale summaries are best-effort: report the failure, never let a locked
      // artifact silently swap the coverage number back to the JS subset.
      console.error(`cannot remove stale ${name}: ${err.message}`);
      process.exit(1);
    }
  }
}

function main() {
  const { tests, sources } = discoverPowerShellFiles();
  if (tests.length === 0 || sources.length === 0) {
    console.error(`discovery incomplete: ${tests.length} test files, ${sources.length} source files`);
    process.exit(1);
  }
  runJsSuite('server', path.join(ROOT, 'node_modules', 'vitest', 'vitest.mjs'), ROOT);
  runJsSuite('ui', path.join(ROOT, 'ui', 'node_modules', 'vitest', 'vitest.mjs'), path.join(ROOT, 'ui'));
  runPester(tests, sources);
  const pct = readLineCoverage();
  removeStaleJsSummaries();
  console.log(
    `PowerShell line coverage: ${pct.toFixed(2)}% (JaCoCo LINE counter in coverage.xml; floor 80%)`
  );
  // The last line is what xp-gate's table fallback reads: /All files|^ *Total/,
  // taking the first numeric field.
  const rounded = (Math.round(pct * 100) / 100).toFixed(2);
  console.log(`Total | ${rounded} | 100 | ${rounded} | ${rounded} |`);
}

main();
