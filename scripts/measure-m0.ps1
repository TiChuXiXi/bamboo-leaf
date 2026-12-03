# Measure the release launcher and its WebView2 process tree on an interactive Windows desktop.
param(
    [ValidateRange(5, 120)][int]$IdleSeconds = 60,
    [ValidateRange(1, 10)][int]$Starts = 5
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$runtime = Join-Path $root 'runtime'
$exe = Join-Path $runtime 'cargo-target\release\code-workspace.exe'
if (!(Test-Path -LiteralPath $exe)) { throw 'Build the release executable before measuring.' }
Add-Type -AssemblyName WindowsBase,UIAutomationClient,UIAutomationTypes
# Use a separate WebView2 profile to prevent sharing a renderer with another open workbench.
$env:WEBVIEW2_USER_DATA_FOLDER = Join-Path $runtime 'm0-benchmark-webview'

# Returns whether the launcher window at Handle exposes the visible folder button. Does not click.
function Test-RendererReady([IntPtr]$Handle) {
    $element = [Windows.Automation.AutomationElement]::FromHandle($Handle)
    $condition = [Windows.Automation.PropertyCondition]::new(
        [Windows.Automation.AutomationElement]::NameProperty, '打开文件夹'
    )
    $button = $element.FindFirst([Windows.Automation.TreeScope]::Descendants, $condition)
    return $null -ne $button -and !$button.Current.IsOffscreen -and $button.Current.IsEnabled
}

# Returns a live subtree identified by RootId with per-PID private working set and CPU counters.
function Get-ProcessTree([int]$RootId) {
    $processes = @(Get-CimInstance Win32_Process)
    $remaining = [Collections.Generic.Queue[int]]::new()
    $seen = [Collections.Generic.HashSet[int]]::new()
    $remaining.Enqueue($RootId)
    while ($remaining.Count -gt 0) {
        $current = $remaining.Dequeue()
        if (!$seen.Add($current)) { continue }
        foreach ($child in $processes) {
            if ($child.ParentProcessId -eq $current) { $remaining.Enqueue([int]$child.ProcessId) }
        }
    }
    $counters = Get-CimInstance Win32_PerfRawData_PerfProc_Process
    foreach ($record in $processes) {
        if (!$seen.Contains([int]$record.ProcessId)) { continue }
        $proc = Get-Process -Id $record.ProcessId -ErrorAction SilentlyContinue
        if (!$proc) { continue }
        $counter = $counters | Where-Object IDProcess -eq $record.ProcessId | Select-Object -First 1
        [pscustomobject]@{
            Id = [int]$record.ProcessId
            Parent = [int]$record.ParentProcessId
            Name = $record.Name
            PrivateBytes = if ($counter) { [long]$counter.WorkingSetPrivate } else { $null }
            WorkingSetBytes = [long]$proc.WorkingSet64
            CpuSeconds = [double]$proc.CPU
        }
    }
}

$launches = @()
$baseline = $null
for ($index = 0; $index -lt $Starts; $index++) {
    $watch = [Diagnostics.Stopwatch]::StartNew()
    $app = Start-Process -FilePath $exe -PassThru -WindowStyle Normal
    $ready = $false
    try {
        do {
            Start-Sleep -Milliseconds 100
            $app.Refresh()
            if ($app.HasExited) { throw "App exited before rendering (code $($app.ExitCode))." }
            try { $ready = $app.MainWindowHandle -ne 0 -and (Test-RendererReady $app.MainWindowHandle) }
            catch [Windows.Automation.ElementNotAvailableException] { $ready = $false }
        } until ($ready -or $watch.Elapsed.TotalSeconds -ge 30)
        if (!$ready) { throw 'UI Automation did not find the rendered launcher button.' }
        $launches += [math]::Round($watch.Elapsed.TotalMilliseconds, 1)
        $startupTree = @(Get-ProcessTree $app.Id)
        $observed = @($startupTree)

        if ($index -eq 0) {
            Start-Sleep -Seconds 5
            $initial = @(Get-ProcessTree $app.Id)
            $idle = [Diagnostics.Stopwatch]::StartNew()
            Start-Sleep -Seconds $IdleSeconds
            $stable = @(Get-ProcessTree $app.Id)
            $elapsed = $idle.Elapsed.TotalSeconds
            $observed += $initial + $stable
            $app.Refresh()
            if ($app.HasExited) { throw 'The launcher closed during the idle sample.' }
            if (!($stable | Where-Object Name -eq 'msedgewebview2.exe')) {
                $names = @($stable | Select-Object -ExpandProperty Name) -join ', '
                throw "No WebView2 process was attributed to the measured workbench. Observed: $names"
            }
            $cpu = 0.0
            foreach ($record in $stable) {
                $previous = $initial | Where-Object Id -eq $record.Id | Select-Object -First 1
                if ($previous) { $cpu += [math]::Max(0.0, $record.CpuSeconds - $previous.CpuSeconds) }
            }
            $allPrivate = @($stable | Where-Object { $null -eq $_.PrivateBytes }).Count -eq 0
            $baseline = [ordered]@{
                IdleSeconds = [math]::Round($elapsed, 2)
                MachineCpuPercent = [math]::Round($cpu / ($elapsed * [Environment]::ProcessorCount) * 100, 3)
                PrivateWorkingSetBytes = if ($allPrivate) { ($stable | Measure-Object PrivateBytes -Sum).Sum } else { $null }
                WorkingSetBytes = ($stable | Measure-Object WorkingSetBytes -Sum).Sum
                StartupTree = $startupTree
                StableTree = $stable
            }
        }

        if (!$app.CloseMainWindow() -or !$app.WaitForExit(10000)) { throw 'Launcher did not close normally.' }
        $ids = @($observed | Select-Object -ExpandProperty Id -Unique)
        $exitWatch = [Diagnostics.Stopwatch]::StartNew()
        do {
            $remaining = @(Get-Process -Id $ids -ErrorAction SilentlyContinue)
            if ($remaining.Count) { Start-Sleep -Milliseconds 100 }
        } until (!$remaining.Count -or $exitWatch.Elapsed.TotalSeconds -ge 10)
        if ($remaining.Count) { throw "Observed child processes remained: $($remaining.Id -join ', ')." }
    } finally {
        if (!$app.HasExited) { $null = $app.CloseMainWindow() }
        $app.Dispose()
    }
}

$sorted = @($launches | Sort-Object)
$center = [int][math]::Floor($sorted.Count / 2)
$median = if ($sorted.Count % 2) { $sorted[$center] } else { ($sorted[$center - 1] + $sorted[$center]) / 2 }
$report = [ordered]@{
    CollectedAt = [DateTimeOffset]::Now.ToString('o')
    Executable = $exe
    LaunchesMs = $launches
    MedianLaunchMs = $median
    SlowestLaunchMs = $sorted[-1]
    AllObservedProcessesExited = $true
    LogicalProcessors = [Environment]::ProcessorCount
    Baseline = $baseline
}
$path = Join-Path $runtime 'm0-baseline.json'
[IO.File]::WriteAllText($path, ($report | ConvertTo-Json -Depth 6), [Text.UTF8Encoding]::new($false))
$report | ConvertTo-Json -Depth 6
