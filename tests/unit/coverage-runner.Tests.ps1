#Requires -Version 5.1
<#
.SYNOPSIS
    Guards for the repository-owned push-stage regression runner (Gate T).

.DESCRIPTION
    xp-gate prefers a root package.json `test:coverage` script when one exists.
    This repository had none, so Gate T ran vitest and reported the TypeScript
    subset's coverage while the product code is PowerShell
    (docs/gate-operations.md §4.3 I-6/I-7). These guards keep the declaration and
    the runner from drifting apart; the runner itself is exercised on every real
    push and by a manual `npm run test:coverage`.
#>

Describe 'push-stage full regression runner (Gate T test:coverage wiring)' {
    BeforeAll {
        $script:Root = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..\..')).Path
        $script:Package = Get-Content -LiteralPath (Join-Path $script:Root 'package.json') -Raw | ConvertFrom-Json
        $script:Runner = Join-Path $script:Root 'tools\run-coverage.cjs'
    }

    It '根 package.json 声明 test:coverage 且指向仓库内的 runner' {
        $script:Package.scripts | Should -Not -BeNullOrEmpty -Because 'xp-gate 的 Gate T 只有看到根 package.json 的 test:coverage 才会用仓库自己的回归入口（docs/gate-operations.md §4.3 I-6/I-7）'
        $script:Package.scripts.'test:coverage' | Should -Be 'node tools/run-coverage.cjs' -Because '测试入口必须指向本仓库的 runner；声明缺失或改指向会让 Gate T 退回 vitest，覆盖率又变成 TS 子集'
        Test-Path -LiteralPath $script:Runner | Should -BeTrue
    }

    It 'runner 读取 Pester 的 JaCoCo LINE counter，而不是 JS 覆盖率' {
        $text = Get-Content -LiteralPath $script:Runner -Raw
        $text | Should -Match 'type="LINE"' -Because 'Gate T 的产物读取器不认 JaCoCo（I-6），runner 必须自己从 coverage.xml 的 LINE counter 算数'
        $text | Should -Match 'missed="' -Because '读的必须是 JaCoCo 计数器的 missed/covered 两个字段，而不是别的百分比'
        $text | Should -Match 'Total \|' -Because 'xp-gate 的表格回退按 All files|Total 取首个数字；输出行是它与仓库间的契约'
        $text | Should -Match 'coverage-summary\.json' -Because 'Gate T 先读 coverage/coverage-summary.json；不清掉陈旧摘要会重新报 TS 覆盖率'
    }

    It 'runner 会跑两套 JS 回归套件，而不只是 PowerShell' {
        $text = Get-Content -LiteralPath $script:Runner -Raw
        $text | Should -Match "runJsSuite\('server'" -Because '根 vitest 套件（服务端）属于 push 全量回归的一部分'
        $text | Should -Match "runJsSuite\('ui'" -Because 'UI 套件（ui/）也属于 push 全量回归的一部分'
    }
}
