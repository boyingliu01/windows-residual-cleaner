# 2026-12-17 外部质量台账：open issue 清零 + 已知限制逐条改判

> **一次性巡检（2026-12-17）**。口径来自 `AGENTS.md`「质量口径：内部质量与外部质量（2026-12-17）」：
> 外部质量 = 仓库**没有 open issue 和已知的遗留问题**。本份记录该轮巡检做了什么、
> 每条「已知限制」/「仍然未解决」被判成什么、以及外部质量当前是否达标。
> 内部质量一侧的实测证据在 [`docs/gate-operations.md`](../gate-operations.md) §四，两份分开记账。

## 1. 巡检动作与结果（现跑现读）

| 检查 | 命令 / 位置 | 2026-12-17 结果 |
|------|------------|-----------------|
| open issue | `gh issue list --state open` | **0**（全部 11 条历史 issue 均为 CLOSED） |
| open PR | `gh pr list --state open` | **0**（5 条历史 PR 全部 MERGED） |
| Discussion | GraphQL `discussions.totalCount` | **0**（仓库未启用 Discussions） |
| Security advisory | `gh api …/security-advisories` | **0** |
| Dependabot alert | `gh api …/dependabot/alerts` | **未测**：API 403「Dependabot alerts are disabled for this repository」；vulnerability-alerts API 404「Vulnerability alerts are disabled」。仓库未开启该功能，故无法读数——按口径「测不了就写测不了」 |
| 远端分支 | `git ls-remote --heads origin` | 仅剩 `master`。`fix/admin-gate-null-override`（PR #15 已 MERGED，树 = `5fe2f79`）、`fix/false-positive-paths`（PR #11 已 MERGED，树 = `ff96d17`）已删除（`git push origin --delete`，钩子打印 branch deletion 跳过校验） |
| `TODO/FIXME` 残留 | 全仓 grep | 0 处（只有规格文档里的一句「无 TBD/TODO 占位符」） |
| 文档-代码不一致 | 现跑校验：`package.json` version vs `VERSION` | `1.4.15.3` 一致 |

## 2. `AGENTS.md`「已知限制」逐条改判

`已知限制` 里 14 条 `- ` 条目，按外部质量口径「会修 → 开 issue（标 quality-external /
known-limitation）；不会修 → 显式改判为『永久接受』并写为何接受」逐条判定。
**2026-12-17 判定结果：全部为「永久接受」或「已实现机制的说明」，无一条需要开 issue。**
之所以能这么说，是每条都给出了接受理由，而不是因为「没人报 issue」：

| # | 条目（截断标题） | 判定 | 接受理由 |
|---|---|---|---|
| 1 | xp-gate 代码不在本仓维护 | 永久接受（边界声明） | 上游项目自己的职责；本仓真正负责的 `core.hooksPath` 解析有测试守（`platform-hygiene.Tests.ps1`） |
| 2 | 根目录 `package.json` / `VERSION` 同意规则 | 永久接受（规范） | 是约定说明，不是待修缺陷；已实测一致 |
| 3 | MSI `UninstallString` 被跳过 | 永久接受（设计） | `MsiExec.exe /X{GUID}` 是系统卸载器，不是残留，不应出现在清理集里 |
| 4 | `uninstalled_software` 只有 `actionable:true` 才可清 | 已修（#12 CLOSED） | 是已实现机制的说明（`Test-UninstalledActionable`），不是遗留缺陷 |
| 5 | `candidate_directories` 永久只读 | 已显式「永久」 | 证据只有「目录在、索引里没有」，缺活性/保护判定；误删风险 > 收益 |
| 6 | 系统 PATH 损坏只报告不自动修 | 永久接受 | 自动改系统 PATH 的破坏面大于收益；由用户自行处理 |
| 7 | 计划任务里 bare exe 名跳过 | 永久接受 | 解析策略（PATH 解析）会引入误报；跳过是保守正确 |
| 8 | `confirm-cleanup.ps1` 在 OpenCode 内置终端 `Read-Host` 闪退 | 永久接受（环境） | 交互式终端的环境限制，非代码缺陷；在独立 Windows Terminal 可正常使用 |
| 9 | TUI 命令循环难被单测覆盖 | 永久接受（测试边界） | `Read-Host` 驱动；6 个纯展示函数已覆盖，其余需要真实终端驱动 |
| 10 | 产品源覆盖率缺口是结构性的 | 永久接受（设计边界） | 未覆盖集中在管理员演练/TUI 交互路径，不用 Mock 硬拉；当前覆盖率 83.4%（≥80%） |
| 11 | 双引擎测试要求（5.1 与 pwsh 7） | 永久接受（规范） | 是要求与约定，已实现（双引擎串行各 922 passed） |
| 12 | 双引擎 Pester 必须串行 | 永久接受（纪律） | 测试 fixture 固定路径污染，串行是正确做法 |
| 13 | 测试密闭性（backup-* 自建自清） | 永久接受（纪律） | 测试必须自建自清 fixture，见 hermeticity 测试 |
| 14 | `tools/*.ps1` 必须能 dot-source | 永久接受（规范） | 与 ADR-001 同一结构；hermeticity 契约穷举 |

## 3. `CHANGELOG.md`「仍然未解决」逐条改判

两处「仍然未解决（如实记录）」（1.4.5.0 与 1.4.4.0 段落）：

| 条目 | 判定 | 说明 |
|---|---|---|
| Gate 2 `jscpd` 解析不了 `.ps1`；Gate 4 无 PowerShell 检测器；Gate 9 `tsc` 不适用 | 永久接受（记录） | 属上游适配器缺口（`docs/gate-operations.md` §4.3 I-3 / I-5），本仓只记不打补丁；不是本仓代码缺陷 |
| `confirm-cleanup.ps1` 的 `Read-Host` TUI 在部分内嵌终端闪退 | 永久接受（环境） | 同上表 #8 |
| HKLM/PATH 写入分支只在管理员演练中覆盖 | 永久接受（测试边界） | 同上表 #10 的结构性缺口，需要管理员环境 |
| `docs/agent-workflow-pattern.md` 与 `SKILL.md` 有意保留部分重复叙述 | 永久接受（有意为之） | 抽象层 vs 操作层；`SKILL.md` 要自包含（随包分发），pattern 文档单向链接到它（见 CHANGELOG 1.4.5.0 那段「文档：pattern 文档不再复述 SKILL.md 的表格」） |
| Gate 2/4 对 PowerShell 零覆盖（1.4.4.0 段） | 永久接受（记录） | 与 I-3 同 |
| Gate 3 纯文档提交时 SKIP | 永久接受（机制） | 没有改动 `.ps1` 时棘轮分支不触发是正确行为；不是「漏检」 |
| sprint 已开 21 天 | 已记录（机制） | Gate 11 把这句话印在 PASS 行里；是否收尾由人决定，门禁只负责呈现 |

## 4. 上游欠账（不计入本仓外部质量）

`docs/gate-operations.md` §4.3 的 I-1..I-11 是**上游（xp-gate）行为**，按「只消费发布版、
不打下游补丁」的口径只记不改；它们属于**内部质量**维度的「该维度未测」欠账，
不因为「GitHub 上没有本仓的 open issue」而消失（见 AGENTS 质量口径里那条「升级依赖/门禁的影响
要单独列一项，不能被外部质量的 issue 清零覆盖掉」）。本轮未在 xp-gate 仓库开新 issue——
上游已有的相关开放 issue（如 #936 Gate 3 CLI 与钩子两套实现、#957 Gate T 非 JS 项目不跑测试套件）
覆盖了其中一部分；是否再开新的上游 issue 不改变本仓外部质量状态。

## 5. 结论

**外部质量：达标**（截至 2026-12-17）：

- GitHub open issue = 0、open PR = 0、Discussion = 0、security advisory = 0；
- 远端分支只剩 `master`（两个已合并的陈旧分支已删）；
- `AGENTS.md`「已知限制」14 条与 `CHANGELOG`「仍然未解决」逐条改判完毕：**无一条「待修未修」**，
  全部是「永久接受」或「已实现机制的说明」，理由见上表；
- 唯一未测项是 Dependabot alerts（仓库功能未启用，API 403/404），已如实记为未测而非通过。

**内部质量：不达标**——见 `docs/gate-operations.md` §四结论：Gate 3 混合语言只走 lizard 臂、
Gate T 的覆盖率数字是 TS 子集、以及 §4.3 上游欠账。**两者分开断言，互不折抵。**
