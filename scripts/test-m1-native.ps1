# Provide Windows-only operations for the M1 release smoke test.
param(
    [Parameter(Mandatory)][ValidateSet('fixture','close','sample')][string]$Mode,
    [int]$AppId
)
$ErrorActionPreference = 'Stop'
# The Node runner parses stdout as UTF-8 even when the system code page is GBK.
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)

if ($Mode -eq 'fixture') {
    $fixtures = & (Join-Path $PSScriptRoot 'new-m0-fixtures.ps1') | Select-Object -Last 1
    $fixtures | ConvertTo-Json -Compress
    exit
}

if ($Mode -eq 'sample') {
    $processes = @(Get-CimInstance Win32_Process)
    $counters = @(Get-CimInstance Win32_PerfRawData_PerfProc_Process)
    $ids = [Collections.Generic.HashSet[int]]::new()
    $null = $ids.Add($AppId)
    # Stop traversing as soon as a pass finds no new descendants.
    do {
        $before = $ids.Count
        foreach ($record in $processes) {
            if ($ids.Contains([int]$record.ParentProcessId)) { $null = $ids.Add([int]$record.ProcessId) }
        }
    } while ($ids.Count -gt $before)
    @($counters | Where-Object { $ids.Contains([int]$_.IDProcess) } |
        Select-Object IDProcess,Name,WorkingSetPrivate) | ConvertTo-Json -Compress
    exit
}

if ($Mode -eq 'close') {
    $app = Get-Process -Id $AppId
    if (!$app.CloseMainWindow()) { throw 'The test window did not accept a close request.' }
    exit
}
