# 门禁运维手册（xp-gate 侧的判断口径与坑）

> 本文件从 `AGENTS.md` 拆出（2026-10-27）：这些内容讲的是**本机门禁链怎么跑、
> 怎么判断它给的结论**，不是本项目的功能限制。放在独立文件里既好维护，也让
> `AGENTS.md` 保持能一次读完的长度。
>
> 本仓**不维护** xp-gate 本身。这里只记录「消费发布版时需要注意什么」。

---

## 一、覆盖率怎么看

### 1.1 权威口径与污染判据

引用覆盖率数字前先核对产物：

1. 本地包装脚本打印的 `CoveragePercent` 是 **Pester 命令口径**（与行口径不是一回事）；
2. JaCoCo `coverage.xml` 的 LINE counter 是**行口径**，两者不可互引；Gate 5 读的是后者；
3. 权威口径 = **产品源全集**（`.xp-gate-powershell-analysis-paths` 列出的三个范围：
   `references/scripts/*.ps1` + `tools/*.ps1` + `setup.ps1`），一个不多、一个不少。

**不要背数字**：脚本增删都要同提交改 `analysis-paths`，count 自然变；当前 count 用
`coverage.xml` 里 `<sourcefile>` 的条数现查（正常应与 analysis-paths 发现数相等）。

产物会被**任何**用默认 CodeCoverage 配置跑 Pester 的会话覆写污染——实测评审期间
一次运行把 `.workbuddy/` 下的文件与根目录本地脚本混进了 sourcefile 列表，顶层 counter
随之失真；**另一种观测形态（R5 走查实测）**：产物被整个写成 **2 字节空文档
（0 sourcefile）**。两种形态都会被 sourcefile 计数自检抓出，混入/清空即重跑覆盖率管线。

### 1.2 分母怎么调

`xp-gate` 的 80% 阈值写死在共享 hook 里。调节分母的正确手段是
`.xp-gate-powershell-prune-dirs`（非产品脚手架目录在**发现阶段**整体离场，发现=分母）；
`.xp-gate-powershell-coverage-ignore` 保持**空列表**（按产物减扣会把真实产品代码静默
移出分母，已由 `platform-hygiene.Tests.ps1`「门禁边界一致性」守卫）。

该文件的注释已明确写下「Do NOT add files here merely because they are hard to test」——
所以**不要**为了过门禁而把 `clean-residuals.ps1` / `confirm-cleanup.ps1` 整文件排除：
那会连同已覆盖的 163/170 行一起丢掉。正确方向是把可测逻辑抽成纯函数
（`ConvertFrom-*`、`Get-*Verdict`、`Get-MatchingRestorePoint` 等）并补测。

**判断口径**：若某脚本看起来「结构性不可插桩」，先怀疑它违反了 ADR-001（`Main` 内
`exit`），而不是往列表里加一行——`setup.ps1` 正是这样一条被写成豁免的代码缺陷，
2026-10-08 已重构消除。

### 1.3 「本地绿、CI 红」先看分子分母的方向

两边都只打印 `pct% (covered/total)`，判断依据就在这四个数字里。

- **分子大、分母也大** → 统计**口径**不同，不是少覆盖。去查工具链版本，补测试没用。
  例：CI 报约 79.6%、本机报约 80.3%，而**分母也同时变大**（CI 的 total 比本机大一截）
  ——分子分母同向变化就是口径差异，不是少覆盖。
  真因是 `ci.yml` 的 `Install-Module Pester -MinimumVersion 5.5.0 -Force` ——
  `-MinimumVersion` 是**下限**，PSGallery 最新是 6.2.0 时 CI 就装 6.2.0，而本机是 5.7.1。
  Pester 6 把更多**单语句** `continue`/`break`/`throw` 计为序列点：
  同一份 `confirm-cleanup.ps1` 在 5.7.1 下插桩 282 行、6.2.0 下 294 行。
- **分子小、分母相同** → 真的少覆盖，去补测试。

排查时**三个看起来很像的假设要先用隔离实验否证**，否则会照着假线索改：
① 行尾 CRLF/LF —— 字节差异真实存在（CI 检出 CRLF、本机 LF），但对插桩行集**无影响**
（真实文件双份 × 双引擎 2×2 矩阵实测，行集完全相同）；② 双引擎剖析器不同 ——
CI 两份产物行集**逐行相同**；③ Pester 版本 —— 成立。

**复现方式**：把 CI 同版本的 Pester（`ci.yml` 里实际装到的那个）`Save-Module` 到临时目录，
`Import-Module <临时>/Pester/<版本>/Pester.psd1` 后跑全量覆盖率——分母会与 CI 逐项相同。
这一步本身就是「口径确认」：分母对上就证明差异在工具版本，不必再补测试。

### 1.4 Gate 5 的陈旧 `coverage.xml` 陷阱

hook 适配器在找不到 pwsh 时跳过测试与覆盖率**生成**，但 Stage-2 仍会解析仓库根目录
**既有的** `coverage.xml`（只要 node 在 PATH 上）。于是旧产物会拦新提交（实测：
2026-10-01 的 68% 产物拦下了 2026-10-07 的提交）。**不跑 pwsh 覆盖率就提交时，先手动
跑一次覆盖率管线刷新 `coverage.xml`**（该文件已 gitignore，属于本机门禁工件）。
加固后 Gate 5 在 PS-only 提交上会真跑 Pester 并重新生成 coverage.xml，此陷阱只剩
「纯文档提交」时仍适用。

### 1.5 Pester 与测试对齐引擎的语言盲区

`xp-gate check-alignment` 的已发布语言适配器目前不发现 `.ps1` / `.Tests.ps1`：
文件既不进入测试解析，也不进入 `unsupportedFiles`。因此在本仓运行它会给出
`alignment_status=FAIL`、`score=0`，并把 Pester 已覆盖的需求全部报成未覆盖；
Gate 5c 也会因缺少 `req-ids.json` 而明确 NOT CHECKED。**这不是测试失败的证据**，
而是上游缺少 PowerShell/Pester 适配器。

不得为了把这份真实报告改成 PASS 而手改 JSON、伪造 `@test` 标注或生成空的
`req-ids.json`。在本仓，「测试与规格是否对齐」仍以 `specification.yaml`、
Pester 用例及双引擎实跑为准；上游补齐适配器后，再用同一命令复核。

---

## 二、Gate 1 / Gate 3 的专用坑

### 2.1 analysis-paths 与发现范围（Gate 1）

`.xp-gate-powershell-analysis-paths` 是 Gate 1 的产品分析范围——**新产品脚本必须同提交
把路径加进去**，缺失条目现会 fail-closed 发 WARN
（`XP_G1_REASON: analysis-path-missing:<路径>`，R6 前是静默跳过）；一致性由
「门禁边界一致性」测试守卫（tracked 产品源必须全被 scope 覆盖 + scope 条目必须真实存在
+ coverage-ignore 必须空 + prune-dirs 必须含 wrc-drill）。

注意发现是 `*.ps1` 端到端：`.psm1` 模块不在发现/覆盖率/分析三处分母内
（见 analysis-paths 文件头 R6 note）。

prune 列表覆盖 xp-gate 脚手架 dot 目录
（`.worktrees/.workbuddy/.sprint-state/.delphi-work/.qoder/.vscode/.idea/.xp-gate`），
项目专属目录经 `.xp-gate-powershell-prune-dirs`（本仓含 `wrc-drill`）注入。
发现结果包含全部测试文件 + 全部产品源（`references/scripts/*.ps1` + `setup.ps1` +
`tools/*.ps1`，**具体条数以发现命令实跑为准**），`wrc-drill` 不进测试发现与覆盖率分母。

Gate 1 的 PSSA 经 `.xp-gate-powershell-analysis-paths` 收敛到产品范围
（references/scripts + tools + setup.ps1），Pester 测试文件按 Pester 执行模型产生的数百条
规则误报不再进入门禁判据（328 条清单见 `docs/audits/`；同规则、收范围，非放宽规则）。

### 2.2 Gate 3 基线四前提

任一条件不满足，**每个** CCN > 阈值的函数都被报成「new function at ccn=N」，
而 22 条误报的症状**一字不差**——这正是它连耗三轮的原因。

1. **键名**：`gate-3.sh` L175 读 `e.name`，上游点名的生成器写的是 `function`；
2. **测量器**：门禁用 `<xp-gate>/hooks/lib/Measure-PowerShellComplexity.ps1`（L79），
   **不是**仓库里那份。两者是不同实现，`clean-residuals.ps1` 的 `Main` 算成 **139**
   （仓库版 143）；
3. **路径口径**：基线存**仓库相对、正斜杠**路径（如 `references/scripts/x.ps1`）。
   门禁两侧都做 `norm()`：剥掉盘符、反斜杠统一成 `/`，再按 `norm(file)+'::'+name`
   精确匹配；未命中时按「仓库根及其后」整段做后缀回退。因此相对路径在**任意克隆根**
   下都成立，绝对路径只在作者机器上成立（issue #7）。2026-11-25 复算：旧基线（绝对
   路径）在临时克隆下把该文件 7 个函数全判成 new function，新基线（相对路径）0 拦截；
4. **全集**：门禁带 `-List`，会输出 `FUNC` 行覆盖**所有**函数，包括 `ccn=1` 那些永远
   「不大于阈值」的。生成器不带 `-List` 就会漏条目，漏的那条又被报成「新函数」。

所以生成器必须：写 `name` 键 + 用 live 测量器 + `file` 存仓库相对正斜杠路径 + 传 `-List`。
**任何一项单独修，回归数都一点不变**（实测 22 → 22 → 22 → 0）。

**判断口径**：门禁说「new function」时，别猜自己的代码变复杂了——按 `gate-3.sh`
L157-253 的原逻辑（**`norm()` 逐字照抄**，别「顺手修正」它的正则）用 `node` 复算一遍
`known` 与实测键的交集。我第一次复现时就是把它改成了 `/\\/g`，于是本地算 0 回归、
真实门禁照旧拦人，白跑一轮。守卫：`tests/unit/complexity-tool.Tests.ps1` 有一条用例
一次钉住这四个前提，另有一条把匹配逻辑本身跑在**替换过的克隆根**上。**不要**为此
改动 xp-gate 或 `~/.config/xp-gate/`。

> **连带后果：CI 上不能用「绝对路径存在」来校验基线。** 历史基线写的是**作者机器**的
> 绝对前缀，而 CI 跑在 `D:\a\windows-residual-cleaner\...`——直接断言那条绝对路径存在，
> 会在 CI 上对**每一条**都失败（2026-10-26 实测：CI run 40356891173 的红就是这条，
> `Tests Passed` 有 1 条失败，而本地当时全绿）。
> `tests/unit/complexity-tool.Tests.ps1` 因此按**仓库相对尾段**校验：把前缀剥到
> `references\scripts\` / `tools\` / `setup.ps1` 之一，再拼当前 checkout 检查存在性。
> 它守的不变式是「没有死条目」（文件改名/删除没同步基线），与「本机路径能否解析」无关。
> 已用脚本把 168 条全改成 CI 前缀验证过：0 条无法解析。

> **基线何时该重生成**：门禁只在**暂存了 `.ps1` 变更**时才比对基线，所以一次只改
> 基线 `json` 的提交不会触发 ratchet。于是「上一轮改了脚本、忘了重跑生成器」会让基线
> 停在旧值：之后任何触碰同一文件的提交，都会因函数 CCN 已高于记录值而被拦。
> 重生成只应在**这些上升是本轮已合入代码的既成事实**时进行，并在提交信息里写明；
> 用它去掩盖一次正在发生的复杂度回归，等于关掉棘轮。


---

## 三、本机工具链与适配器

### 3.1 工具链路径与降级链

`pwsh` 7 位于 `%LOCALAPPDATA%\Microsoft\WindowsApps\pwsh.exe`，`node.exe`
位于 `C:\Program Files\nodejs\node.exe`——git-bash 的 PATH 里没有裸命令名，`jq` 未安装。

适配器 `_detect_pwsh` 会显式探测 WindowsApps pwsh 与 System32 powershell.exe 的标准
安装位置（PATH 剥离也找得到）；Gate 1 有 fail-closed 的 powershell 分支（引擎/PSSA 模块
缺席 → WARN 计入分母，绝不静默 PASS）；`gate-10.sh` 会兜底探测
`%APPDATA%\Python\*\Scripts\semgrep.exe`。commit 时仍建议前置
`C:\Program Files\nodejs`（Gate 10 verdict 解析与 Stage-2 覆盖率解析都依赖 node）。

**仓内适配器的形参，import 时也会被当成钩子变量**（2026-11-25 实测）。适配器按「被钩子
`source` 进函数作用域」设计，其中用 `$1` 判断提交类型（如 `Modified files:` 与
`Files changed:` 两种 diff 头）。一旦某段脚本把适配器路径写进 `BASH_ENV`——本意只是让
`exec` 出的子进程用上工具目录、顺带把 `semgrep` 的所在目录带上 PATH——这段全局代码就会
在**每个** bash 子进程启动时再跑一遍，`$1` 变成该脚本自己的参数：

```
$ BASH_ENV=~/.config/xp-gate/adapters/gate-10.sh node -e '...'   # 以为它只设 PATH
→ Gate 10: Semgrep SAST Security Scan...                         # 门禁在陌生上下文里跑起来了
```

**做法**：需要给子进程补工具目录时，用 `env`（`env PATH=... exec node ...`）或命令级的
PATH 前缀，不要把适配器放进 `BASH_ENV`；也不要为它写 `.bashrc`——非交互 shell 不读。

### 3.2 适配器断言只写性质，不钉形状

`powershell.sh` 的覆盖率/超时形态、`gate-10.sh` 的 semgrep 探测，断言对象都是
`~/.config/xp-gate/adapters/*`——即「本机实际跑的那份」。未安装时用例 Inconclusive。

这类断言只应写**性质**（「覆盖率那一步受超时保护」「能探测到 semgrep」），
不钉具体参数排列：0.31.1→0.31.4 期间该函数形状变了三次，钉死任一写法都会让升级本身
变成红。

### 3.3 本仓只消费发布版，不存副本

钩子、适配器与门禁逻辑一律归 xp-gate 项目；本机安装的版本升级由系统管理流程执行。
本仓**只消费发布版**，不存副本、不打下游补丁、不做「live == 仓库副本」的字节比对。

早期（2026-10-17 起）确实 vendored 过一份加固副本并配了一致性哈希断言，前提是「本仓
维护 xp-gate 的下游加固」。这个前提在 2026-10-24～26 的多次上游升级中被反复证伪：
每次发版都整体重写 `~/.config/xp-gate/`，仓库副本随之失配，套件变红的原因与仓库质量
无关——正是「本地验证失去意义」的那类假红。因此 `githooks/` 目录与那条比对已删除。

至于本仓**真正能负责**的那一条（`core.hooksPath` 必须解析到 xp-gate 的 hooks 目录、
该目录里有 `pre-commit`），它的判据与守卫在 `AGENTS.md` 的「已知限制」里，不在这里重复。

## 四、门禁入口分工与当前台账（2026-12-17）

上面三节说的是「某一门怎么读」。这一节回答另一个问题：**今天这份仓库，每一道门
到底有没有真的检查过东西**。因为 xp-gate 的门禁不在一个入口里跑完，只看其中一套
输出会把「没跑」读成「通过」。

### 4.1 三套入口，各有各的门禁

| 入口 | 跑哪些门 | 怎么触发 |
|---|---|---|
| `xp-gate check . --all` | CLI 可调用的那些（通常 10 道） | 手工 |
| pre-commit 钩子 | `XP_GATE_ORDER` 指定的 16 个键：0 11 12 12b 12c 13 9 1 2 3 8 10 7 5 6 4 | `git commit` |
| pre-push 钩子 | 12 道：MP、10、T、M、M-Python、M-Go、M-Java、M-Kotlin、MW、ML、UI、S | `git push` |

`xp-gate gate-capability .` 给出的是**同一份注册表**的权威切分（2026-12-17 实测）：
`10 runnable / 9 commit-only / 7 push-only / 0 unreachable of 26`。
「commit-only」的意思是「需要 git 暂存区（staged）的上下文，只有 commit 时才存在」——
不是「不重要」。`xp-gate check . --list` 的 CLI 列与此一致：只有 2、3、4、6、7、8、10
标 `check`，0、1、5、9、11、12、12b、12c、13 标 `commit`。

**所以「`check --all` 全绿」与「钩子链全绿」是两回事**：CLI 跑不到 0/1/5/9/11/12 等门。
本仓库 2026-12-17 的 `check --all` 结果是
`9 passed / 1 failed / 3 not-applicable / 10 total`；其中 failed 的是 Gate 3（见 4.3）。

### 4.2 当次实测（2026-12-17）

**CI 与手跑只覆盖「能手工调用的那些」。** 下表把「实测跑到了什么」与「没测到什么」
分开写——空白格不是省略，是欠账。

#### 4.2.1 `xp-gate check . --all`（10 道）

| 门 | 结果 | 依据（该门自己的输出行） |
|---|---|---|
| 0 Version Consistency | PASS | `✅ PASSED - Gate 0: Version Consistency Check (doc-only changes)` |
| 1 Code Quality | SKIP | `⏭️  SKIPPED - Code quality: no changed code files in this run (scope: diff).` |
| 2 Duplicate Code | PASS（补跑） | 单独 `--gates 2` 实跑：`Found 133 clones.`；全量 `--all` 下因 diff 范围无数值 |
| 3 Cyclomatic Complexity | **FAIL（CLI 崩溃）** | `ReferenceError: Cannot access 'POWERSHELL_EXTENSIONS' before initialization`（`gates/gate-3.ts:578`，Node v26.13.1），整段没跑 |
| 4 Clean Code + SOLID | PASS | `33 violations total / 0 errors / 0 warnings / 33 info`；`29 files checked / 21 rules run` |
| 6 Architecture + Boy Scout | PASS（棘轮） | `✅ arch: no new high+ architecture findings (baseline ratchet)`；Baseline ab43af3 → Current cef53cf；2 条 NEW MEDIUM 不阻断 |
| 7 IaC Security | PASS | `✅ PASSED - IaC security scan.` |
| 8 Secret Scanning | PASS | `✅ PASSED - No secrets detected.` |
| 10 SAST Security | WARN（非阻断） | `⚠️  PSScriptAnalyzer security check failed, skipping`（`gates/gate-9.ts:685`） |
| 13 Compiler Strictness | SKIP | `⏭️  SKIPPED - Gate 13: Compiler Strictness (gate-13-compiler-strictness.sh not found)` |

`--all` 的 3 个 not-applicable（12、12b、12c）是「CLI 没有暂存 diff」，不是门禁结果。

#### 4.2.2 pre-commit 钩子（最近一次真实提交：docs-only，报告 `.xp-gate/reports/pre-commit/2026-12-17-140527.json`）

这次提交只改 `AGENTS.md`，所以大多数门按 **SKIP** 收场，报告 `overall` 是
`gatesPassed 3 / gatesTotal 13 / gatesSkipped 10 / verdict PARTIAL`。
**这张表的意义是证明「文档提交时哪些门真的看过东西」，而不是证明门禁全绿。**

| 门 | 当次状态 | 原因（报告里的 `reason` 或门禁自己打印的行） |
|---|---|---|
| 0 | PASS | doc-only 版本一致性检查通过 |
| 1 | SKIP | `tool: typescript powershell`，本提交没改代码 |
| 2 | SKIP | `docs_only_change` |
| 3 | SKIP | `no_source_files_changed` |
| 4 | SKIP | `no_matching_files_changed` |
| 5 | SKIP | `docs_only_change` |
| 6 | SKIP | `reason` 为空（这是上游「docs-only 短路」没写 detail 的形态） |
| 7 | SKIP | `no_iac_files_changed` |
| 8 | PASS | gitleaks 真跑：`✅ PASSED - No secrets detected.` |
| 9 | SKIP | 无 TS/JS 文件在变更集里 |
| 10 | SKIP | `no_code_files_changed` |
| 11 | PASS | `sprint-gate.sh` 的 `allow`（见 4.4） |
| 12 | PASS | 文件卫生无问题 |
| 12b | SKIP | 变更集不含 `githooks/` / `src/npm-package/` 镜像族 |
| 12c | SKIP | 同上，不触发 probe-discipline |
| 13 | SKIP | 变更集无它的输入（TS/PS 源） |

**门禁「在改动真实代码时能不能 PASS」这一列，本次 docs-only 提交证明不了**——它只
说明这条链在文档提交上是自洽的。要拿该列证据，必须有一次**改到 `.ps1` 或 `.ts` 的
真实提交并推送**（见 4.5 的「未测」一栏）。

#### 4.2.3 pre-push 钩子（`2026-12-17-140715.json`，doc-only 推送）

- 这次推送只含文档：`DOC_ONLY=true` → `No source code files in this push - pre-push gates NOT applicable.`，退出码 0。
- 报告 `overall` 是 `gates_passed: 0 / gates_run: 0 / gates_total: 12 / verdict PASS`，
  **12 道门全是 SKIP**，且 12 条的 `skip_reason` 都是 `reason_not_recorded`。
  `verdict` 是「钩子退出码 0」的同义词（写报告时 `verdict = exit_code==0 ? PASS : BLOCKED`），
  不是「门禁通过」的结论——它在这里与 `gates_run: 0` 并排出现，正是不能拿 `verdict: PASS`
  当达标证据的原因。看这张表必须以逐门 `status` 为准：`gates_passed` 由 `prepush-score.py`
  从 `status == PASS` 计数，12 条 SKIP 没有任何一条被算成通过。
- 12 道 push-only 门里，对**本仓库**有实际适用面的只有：T（全量回归+覆盖率地板）、
  MP（镜像一致）、10（build integrity，无根 `tsconfig.json` 时跳过）、S（sprint 分支才强制）、
  MW（master 上按设计跳过）。M / ML / UI / M-Python / M-Go / M-Java / M-Kotlin 在本仓库
  没有对应输入（无 Stryker / 无 mock 策略需求 / 非 UI sprint / 无 py·go·java·kt 源）。

### 4.3 上游欠账（本仓只记，不打补丁）

以下条目**不是**本仓库代码的缺陷，而是 2026-12-17 实测到的 xp-gate 行为。按 §三.3
「本仓只消费发布版」的口径，这里只记录、不修改，也不通过改本地安装来「修掉」。

| # | 欠账 | 证据 | 影响 |
|---|---|---|---|
| I-1 | CLI Gate 3 崩溃（TDZ） | `gates/gate-3.ts:578` `Cannot access 'POWERSHELL_EXTENSIONS' before initialization`；`--all` 与该门单独跑 `--gates 3` 行为还不一致（单独跑它又 `SKIPPED - no PowerShell files to check`） | `check --all` 的 1 个 failed 恒由此而来，不能当代码问题 |
| I-2 | CLI Gate 13 找不到适配器脚本 | `gate-13-compiler-strictness.sh not found`；脚本只装在 `~/.config/xp-gate/adapters/`，CLI 不解析该层 | CLI 读不到这道门的结果 |
| I-3 | Gate 2 / Gate 4 对 `.ps1` 无解析 | jscpd 不支持 `.ps1`；Gate 4 无 PowerShell 检测器 | PowerShell 侧的重复代码与清洁原则**从未被检查** |
| I-4 | CLI Gate 10 的 PSSA 多文件恒失败 | `buildPSScriptAnalyzerCommand` 把多个文件拼成 `-Path 'a.ps1','b.ps1'`，`-Path` 只接受单串 → `warnAnalyzerFailed`，降级 WARN 不阻断 | 本仓库 PowerShell 安全扫描在 CLI 侧不可用；提交侧走 semgrep |
| I-5 | Gate 6 无 PowerShell 架构臂 | `gate-6-layers.sh` 没有 powershell 分支；本仓有 `tools/Test-PowerShellArchitecture.ps1` 但**未接进任何门禁**（只有测试引用它） | `architecture.yaml` 的 `powershell:` 分层只在测试里生效，不在门禁里强制 |
| I-6 | Gate T 语言探测无 PowerShell 分支、读不了 Pester 的 JaCoCo | `lib/stage-split.sh` 的扩展名探测只到 cpp/rb 等；`xp_gate_read_coverage_artefact` 认 Cobertura `line-rate=` / Clover / LCOV / Go，**不认 JaCoCo `<counter type="LINE">`** | 对纯 PowerShell 仓库，Gate T 会在「测不到覆盖率」上变红——上游缺口，不能当成仓库没覆盖 |
| I-7 | Gate T 先走 JS runner | 根 `package.json` 无 `test:coverage`、`node_modules/.bin/vitest` 存在 → 走 vitest → 读 `coverage/coverage-summary.json`，读到的是 TS 侧覆盖率 | 本仓库 push 上的覆盖率地板看的是 TS 子集，不是 PowerShell 的（2026-12-17 晚本仓已加根 `test:coverage`，见 §4.7；该行保留为上游行为记录） |
| I-8 | Gate 5 的 `coverage.xml` 无过期守卫 | `_gate5_coverage_usable` 只校验 `coverage/coverage-summary.json` / `coverage-final.json` 的 mtime，`coverage.xml` 没有对应检查 | 一份旧的覆盖率文件在形态上可以当「新鲜」 |
| I-9 | `xp-gate gate-coverage` 是陈旧快照 | 它按提交戳，当前停在 `bd699ba`，不是 HEAD | 不能拿它的 `PASS/DEBT` 当当前结论 |
| I-10 | pre-push doc-only 报告写 `skip_reason: reason_not_recorded` | 见 4.2.3 | 报告自身不能区分「没跑」与「跑了通过」 |
| I-11 | Gate 12c 的 checker 缺失 | 12c 需要 `scripts/check-no-npx-probe.sh`，本仓库没有（也不该有，那是 xp-gate 自己的脚本） | 在触发时是 `checker_missing` SKIP，不是通过 |

### 4.4 Gate 11 的证据质量问题（本仓侧，记录但不改结论）

本仓库 `.sprint-state/` 里那份 sprint（`sprint-2026-10-01-01`，phase 6、status completed）
的 `delphi-reviewed.json` 是 `verdict: APPROVED`，但 `consensus_ratio: 0.0`、`converged: false`、
`approved_expert_count: 0`，三位专家给的其实是 `REQUEST_CHANGES`；文件自己的注里写了
「sprint-gate.sh 只认 verdict == 'APPROVED' 这个字面量，没有表示『记录了异议』的形态」。

所以 Gate 11 的 `PASS` 在本仓库的语义是「文件上写着 APPROVED、sprint-gate 认了」，
**不是**「三位专家真的批准了」。这条按「内部质量欠账」记：要么补一次真正的共识，
要么把该 sprint 显式收尾、清掉 `.sprint-state/`。

**2026-12-17 晚处理**：按后一条处理——该 sprint 已收尾，`.sprint-state/` 已从仓库根清掉
（归档到仓库外的临时目录，不在工作树内）。清掉后 `sprint-gate.sh --pre-commit` 输出
`{"decision":"skip","reason":"not a sprint project"}`，Gate 11 如实记为 **SKIP**；不再有
「verdict 字面量 APPROVED、共识 0」撑出来的 PASS。见 §4.7。

### 4.5 未测 / 没拿到证据的维度（欠账，不是通过）

- **改动真实 `.ps1` 的提交**：已补一次真实提交 `861ecdc`（`setup.ps1` 加一行**注释**，
  不改行为，非 `--no-verify`），报告 `.xp-gate/reports/pre-commit/2026-12-17-151353.json`。
  **实测到的**：Gate 1 `✅ PASSED - PowerShell code quality (PSScriptAnalyzer).`；
  Gate 8 `✅ PASSED - No secrets detected.`；Gate 10 `✅ PASSED - No blocking vulnerabilities
  (files scanned: 1)`；Gate 11 PASS；Gate 12 `✅ PASSED - No file hygiene issues detected.`；
  Gate 2 走 `jscpd` 的 powershell 格式（`Found 0 clones.`）后因「无 PowerShell 原生重复
  检测器」SKIP；Gate 5 跑了 Pester（`Discovery found 922 tests`）与覆盖率
  （`PowerShell coverage: 83% ✅ (≥ 80%)`，读的是本轮刷新过的 `coverage.xml`，
  LINE counter `missed=673 covered=3370`），但**按 #907 的提交段规则被升级成 SKIP**
  （`coverage_deferred_to_push`：「the commit stage judges tests only; the coverage floor
  is enforced by pre-push」）——**提交段不再对覆盖率下结论**。
  **仍然没测到的**：Gate 3 在这份变更集上 SKIP（`no_source_files_changed`），因为
  `PROJECT_LANG=typescript`（`.xp-gate-config.json` 语言序第一项）走的是 lizard 的 else 臂，
  而 PowerShell 棘轮只装在 `PROJECT_LANG=powershell` 的臂里（`adapters/gate-3.sh:22`）；
  Gate 4/6 对 `.ps1` 无检测器（I-3 / I-5）；Gate 13 无 C/C++ 源。
- **pre-push 的非文档推送**：已补一次真实推送尝试（`quality/internal-evidence` 分支，
  含 `docs/README.md`、`docs/gate-operations.md`、`setup.ps1` 三个文件，**未被传输**。
  报告 `.xp-gate/reports/pre-push/2026-12-17-151644.json`）。**实测到的**：
  T `✅ Gate T: PASS — coverage 88.03% (floor 80%)`，但该数字由 vitest 的覆盖率输出解析而得，
  实际只覆盖 `ui/server/index.cjs`（483/557 stmts）与 `ui/server/security.cjs`
  （76/78 stmts）——**不是 PowerShell 覆盖率**（I-7）；MP SKIP
  （`mirror_script_not_found`：仓库根没有 `scripts/check-hook-mirror.sh`，那是 xp-gate 自己的脚本）；
  10 SKIP（`no_tsconfig`）；M / M-Python / M-Go / M-Java / M-Kotlin 全部 SKIP（无对应输入）；
  ML PASS、UI PASS——两者都是在跑检测前就先 `GATE_ML_STATUS="PASS"` / `GATE_UI_STATUS="PASS"`，
  实测输出只有「module not found」「detector unavailable … no UI-looking paths」这类跳过语，
  之后没有任何路径把状态改回 SKIP（`grep -n 'GATE_ML_STATUS=\|GATE_UI_STATUS=' pre-push` 只命中
  默认置 PASS 与 `not_selected` 两臂）；S PASS（pre-push 先 `GATE_S_STATUS="PASS"` 再调
  `sprint-gate.sh --pre-push`，后者对非 `sprint/*` 分支 `exit 0` 并 `{"decision":"skip"}`，
  钩子没有把 `skip` 改写成 SKIP——**这是又一个「SKIP 被记成 PASS」的形态**，而报告 `overall`
  的 `gates_passed=4` 正是 `T`、`S`、`ML`、`UI` 这四条）；
  MW **❌ BLOCKED**（feature 分支需要
  `.code-walkthrough-result.json` 绑定 HEAD，本次没有）。报告 `overall` 为
  `gates_passed 4 / gates_total 12 / gates_run 4 / gates_skipped 8 / score null
  ("4 of 12 gates is too few to summarise") / verdict BLOCKED`——推送被 MW 拦下，**分支没有落到远端**。
- **`coverage.xml` 已被 861ecdc 的提交段 Gate 5 覆盖率臂刷新**（mtime 12-17 23:13；
  JaCoCo，report-level LINE = 673 missed / 3370 covered，`sourcefile` 23 个）。
  但 Gate 5 的 `coverage.xml` 没有 mtime 新鲜度守卫（I-8），「这份文件描述的是哪个 commit」
  只能靠手读 mtime 与 sessioninfo 判断。
- **`.xp-gate/audit.jsonl` 里 71 条没有 `source` 字段**（2026-12-17 现数：111 行 / 71 条缺 / 40 条有；当天的手跑快照是 61 条，随后又跑过 CLI 才变成 71——数字会变，现跑现读）——手跑 CLI 造成（`xp-gate audit --stats`
  的 total anomalies 43 里有一部分来自它）——审计账本自身的来源标注不完整。

### 4.6 其余回归证据（2026-12-17，861ecdc 工作树）

- Pester：PowerShell 5.1 `Tests Passed: 922, Failed: 0`；pwsh 7 `Tests Passed: 922, Failed: 0`
  （**串行**跑，先 5.1 后 7）。
- PSScriptAnalyzer（带 `PSScriptAnalyzerSettings.psd1`）：`references/scripts` 0 findings、
  `setup.ps1` 0 findings、`tools` 0 findings。
- UI：`ui/` 下 `vitest run` 10 个测试文件 139 passed；`tsc --noEmit` rc=0；`eslint .` rc=0。
- Gate T 的 vitest 覆盖率文件落在 `coverage/server/`（`index.cjs` 483/557、`security.cjs`
  76/78，合 88.03%）；这是 TS 子集，不是 PowerShell 覆盖率。

> **结论口径**：内部质量当前**不达标**。4.5 的补证据把「改 .ps1」和「非文档推送」
> 两栏从空白变成了有实测记录，但也把两处**上游结构缺口**暴露成明确的欠账：Gate 3 在
> 混合语言仓库里只走 lizard 臂（PowerShell 棘轮不可达）；Gate T 的覆盖率数字是 TS 子集。
> 4.3 的上游欠账本仓不能修；因此不能把 `check --all` 的 9/10、doc-only 报告的
> `verdict: PARTIAL`，或本次 861ecdc 报告的 `verdict: PARTIAL` 当成达标。

### 4.7 2026-12-17 晚：本仓可控项的修复与复测

只改本仓能负责的部分（§三.3：不 vendored xp-gate、不打下游补丁；I-1..I-5、I-8..I-11
仍是上游欠账，结论见文末）。

- **Gate T 覆盖率口径（I-6/I-7 的本仓侧）**：根 `package.json` 新增 `test:coverage` →
  `tools/run-coverage.cjs`。它按 xp-gate PowerShell 适配器同样的发现/剪枝规则跑 PowerShell
  Pester（JaCoCo 输出 `coverage.xml`），同时跑根 vitest（server）与 `ui/` vitest，最后清掉
  可能残留的 `coverage/coverage-summary.json` / `coverage-final.json`，只打印 PowerShell
  产品代码的 LINE 覆盖率供 Gate T 的表格回退读取。实测：Pester `passed=922 failed=0
  total=922`；PowerShell LINE `missed=673 covered=3370` → **83.35%**（floor 80%）；
  server 与 UI 套件均通过。I-6 的上游读取器缺口仍在（不认 JaCoCo），本仓靠自己的 runner
  绕开它，I-7 的「先走 vitest」不再适用于本仓库。
- **Gate 11 证据（§4.4）**：`.sprint-state/` 已清掉，Gate 11 从「假 PASS」改为如实 SKIP。
- **PowerShell 侧守卫**：
  - CCN 棘轮：`tests/unit/complexity-tool.Tests.ps1` 新增用例，用 Gate 3 实际使用的
    xp-gate `hooks/lib/Measure-PowerShellComplexity.ps1` 与 `-Threshold 1` 重测全部产品
    脚本，对比 `.xp-gate-powershell-ccn-baseline.json`，要求无新增/变复杂函数（本机实测
    171 个 OVER 函数全部命中基线、0 违规；xp-gate hooks 未安装时 SKIP 并写明原因）。
    Gate 3 的 PowerShell 臂在混合语言仓库仍不可达（I-1/I-5 原样记录）。
  - 架构：`tests/unit/architecture-check.Tests.ps1` 的「真实仓库：分层能解析、边能找出、
    无违规」用例本来就在 Pester 套件里，Gate 5/CI 会跑；Gate 6 自身仍没有 PowerShell 臂（I-5）。
  - 重复代码/清洁原则（I-3）仍无仓库侧检测器；Gate 1 的 PSSA 与 Gate 5 的 Pester 仍在。
- **新增守卫用例**：`tests/unit/coverage-runner.Tests.ps1` 钉住根 `package.json` 的
  `test:coverage` 声明、runner 读 `type="LINE"`/`missed=` 的 JaCoCo 字段、以及两套 JS 套件
  都在回归范围内。
- **复测结论**：本仓可控项已修；上游 I-1..I-5、I-8..I-11 仍在，内部质量仍不满足四硬要求，
  结论继续是**不达标**（详见 §4.6 口径）。

### 4.8 2026-12-20：上游修复发布后转达标

上一节留下的是「本仓不能修的上游欠账」。本轮把其中三处**可上游修复**的缺陷在 xp-gate
项目里改掉、走发布流程发版，本仓消费发布版后复核四硬要求。

- **上游修复（xp-gate 0.41.149，PR #1065，合并提交 `668b0b6`）**：
  - `src/gates/common.ts` 的 `runPowerShellTool` 改为写临时 `.ps1` + `pwsh -NoProfile
    -NonInteractive -File` + `shell:false`，绕开 cmd.exe 的 `{}` 解析与 argv 长度上限；
  - `src/gates/gate-3.ts` 把 CLI 入口移到 `POWERSHELL_EXTENSIONS` 声明之后，消除 TDZ
    崩溃（对应 §4.3 I-1）；
  - `src/gates/gate-9.ts` 的 PSSA 命令改为逐文件 `Invoke-ScriptAnalyzer` +
    `ConvertTo-Json -InputObject @(...)`，绕开 PS 5.1/PSSA 1.25.0 的 `-Path` 只接受
    单串、以及空管道元素报错（对应 §4.3 I-4，Gate 10 的 PowerShell 安全臂）；
  - 新增 `src/gates/__tests__/wrc-quality-debt.test.ts` 钉住三处修复。
  - 该 PR 的 CI：18 pass / 1 pre-existing fail（`archunit-maven.test.js` 的 Maven
    PluginResolutionException，维护者自己 main 的同名 job 同样失败，与本改动无关）；
    Node 18/20/22 三套 First Commit Gates 全绿。合并后 npm 发布 `@boyingliu01/xp-gate@
    0.41.149` 成功（publish-cli job 带 provenance）。
- **本仓消费发布版**：全局 CLI 0.41.145 → 0.41.149，`xp-gate doctor --fix` 同步钩子版本
  标记到 0.41.149；本仓不 vendored、不打下游补丁（§三.3 口径不变）。
- **本仓侧补修**：`tools/run-coverage.cjs` 给 `readLines` / `runPester` / JS 套件 /
  `removeStaleJsSummaries` 补齐异常处理，Gate 4 的 4 条
  `clean-code.missing-error-handling` warning 归零。

**四硬要求逐项复核（0.41.149，2026-12-20 实测）**：

1. **全部门禁 PASS**：`xp-gate check . --all` → `11 passed / 3 not-applicable / 14 total`，
   rc=0；逐门自有输出行：Gate 0/2/3/4/6/7/8/10 PASS，Gate 3 `✅ PowerShell code quality
   check passed.`（I-1 消失）、Gate 10 `✅ No PowerShell security vulnerabilities found.`
   （I-4 消失）、Gate 4 `✓ No violations found`（35 info 已消除/压制，见 §4.9）。**Gate 1 被汇总计为
   PASS，但 2026-12-21 复核发现其入口实际报 SKIP（见 §4.9 与 xp-gate #1127），不是真 PASS。**
   Gate 13 SKIP 的理由是
   「无 staged C/C++ 源、未声明编译器」，Gate 12/12b/12c not-applicable 的理由是
   「full scenario 无 staged diff」——两者都是合法的不适用，不是「缺工具/适配器」的降级。
2. **双引擎 0 失败**：PS 5.1 `925 passed / 0 failed / 1 skipped`，pwsh 7 `926 passed /
   0 failed / 0 skipped`（串行；CI 的 windows-latest 上非管理员有 1 条 HKLM 读取跳过）。
3. **PSSA 带设置 0 findings**：`.xp-gate-powershell-analysis-paths` 的三个权威范围逐路径跑
   `Invoke-ScriptAnalyzer -Settings PSScriptAnalyzerSettings.psd1`，0 findings。
4. **门禁无降级**：逐门读自有输出行，无 SKIP 被当 PASS、无 WARN 被忽略（见上）。

> **结论口径（2026-12-21 更正）**：§4.3 的 I-1 / I-4 已上游修复并发布，I-2（CLI Gate 13
> 适配器缺失）随 CLI 修复一并消失；I-3 / I-5 / I-6 / I-7 / I-8 / I-9 / I-10 / I-11 属上游
> 结构性缺口（本仓无对应输入或有仓库侧绕行），不产生失败门禁、不构成本仓可修的欠账。
> 2026-12-20 曾据上表记「四硬要求成立、内部质量达标」；2026-12-21 复核发现 Gate 1 在
> `check --all` 下自报 SKIP 却被汇总计为 PASS（xp-gate #1127，见 §4.9），第 4 条「门禁无
> 降级」不成立，内部质量改为 **不达标（Gate 1 维度未测）**，其余三条仍成立。仍须区分：
> 这是上游缺陷被修复后的结果，不是把旧 SKIP 重命名为 PASS。

### 4.9 2026-12-21：Gate 4 magic-number INFO 清零

`xp-gate principles . --format json` 现为 `0 violations / 0 info`（此前 35 条
`clean-code.magic-numbers`，全是 INFO 级、不阻断）。处理分三类：

- **消除 15 条**：把超时 / 端口 / 缓冲区 / 退出码 / IPv4 / phase step 的内联字面量改为具名
  常量，或由 `PHASE_ORDER` 推导。涉及 `tools/run-coverage.cjs`、`ui/server/index.cjs`、
  `ui/server/security.cjs`、`ui/vite.config.ts`、`ui/src/App.tsx`。注意 xp-gate 的具名常量
  豁免要求初始化式以分号结尾（`namedConstLiteralOffsets`）；`CleanupPanel.tsx` /
  `ItemTable.tsx` 里原本已是具名常量但缺分号的两行也补了分号。
- **压制 20 条（12 个不同值）**：HTTP 状态码（200/400/403/404/500）、退出码字典键
  （3/11–15）、测试 fixture（1536/12）、SVG strokeWidth（3）属于协议 / 领域语义，改名
  只会增加噪音。用仓库根 `.principlesrc` 的
  `rules.clean-code.magic-numbers.exclude` 值名单压制。**该名单整体覆盖内置默认排除值**，
  所以默认值（0/1/-1/2/10/100/1000/60/24/7/30/365/256/1024）必须一并列出，否则会新增告警。
- **消除同义重复**：`ui/server/ports.cjs` 是 API 端口与 dev 端口的唯一真相源；`index.cjs`
  的 CORS allowlist 与 `vite.config.ts` 的代理目标都由它派生，不再各自硬编码同一端口。
  测试 fixture 里的端口保留硬编码（那是测试数据，不是配置）。

复测：`xp-gate check . --all` 的 Gate 4 输出 `✓ No violations found`（32 files / 33 rules），
总览 `11 passed / 3 not-applicable / 14 total`，rc=0；改动文件 `node --check` 与 `eslint`
均无告警。

**Gate 1 复核（2026-12-21）**：上述总览的 11 passed 里含 Gate 1，但 Gate 1 段自己的输出
只有两行、没有任何检查结论；`xp-gate check . --gates 1` 明示 `⏭️ SKIPPED - Requires
language detection from changed files and adapter routing`（`0 passed / 1 skipped /
partial`），`xp-gate gate-1 .` 退出码 2（`GATE_NOT_RUN`）。按 CLI 的 `--all` 调用方式复跑
Gate 1 入口得到 `⏭️ SKIPPED - Code quality: no changed code files in this run (scope: diff)`，
而 `.xp-gate/audit.jsonl` 记 `passed:false, detail:"no_matching_files"`。根因：`lib/check.js`
的 `checkAllGatesViaOrchestrator` 把 bash 门禁退出码 0 直接映射为 `clean`，未复用
`runGateWithVerdict` 的状态文件判读（该函数只在 `runGatesByIds` 使用）。同时 pre-commit
钩子侧 Gate 1 的 ESLint 分支因 `npm warn ...` 污染 JSON 输出而 `JSON.parse` 崩溃，随后
仍打印 `✅ PASSED - No new lint errors`。两者已合并为一个上游 issue **#1127**；在修复
发布前，Gate 1 属「该维度未测」，不得计入通过。

上游欠账（本仓只记录、不打补丁）：Gate 13 编译严格度不完整见 xp-gate **#1092**，
Gate 6 无 PowerShell 架构臂见 xp-gate **#1093**；两者都是 §4.3 I-5 同类的
「该维度未测，不是通过」。Gate 1 的 SKIP-as-PASS 见 **#1127**。2026-12-21 复核时
#1092 / #1093 已由上游 PR #1126 合并关闭，但 npm 最新发布仍是 0.41.149，升级发布版后
才会真实生效。
