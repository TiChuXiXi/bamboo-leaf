# Drive the real per-user NSIS installer and capture bounded Windows process evidence for M6.
param(
    [Parameter(Mandatory)][ValidateSet('install','uninstall','sample','traffic')][string]$Mode,
    [string]$Setup,
    [string]$InstallDir,
    [switch]$InPlace,
    [int]$AppId
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)

# Read product uninstall entries in user/machine registry views without changing any key.
function Get-WorkbenchInstall {
    $product = -join [char[]](0x4EE3,0x7801,0x5DE5,0x4F5C,0x53F0)
    $uninstallRoots = @(
        'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall',
        'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall',
        'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall'
    )
    foreach ($registryRoot in $uninstallRoots) {
        $key = Join-Path $registryRoot $product
        $entry = Get-ItemProperty -LiteralPath $key -ErrorAction SilentlyContinue
        if ($entry) {
            [pscustomobject]@{ Version = $entry.DisplayVersion; Location = ([string]$entry.InstallLocation).Trim('"') }
        }
    }
}

# Returns the process IDs rooted at appPid, including descendants and excluding unrelated WebViews.
function Get-WorkbenchProcessIds([int]$appPid) {
    $rows = @(Get-CimInstance Win32_Process)
    $ids = [Collections.Generic.HashSet[int]]::new()
    [void]$ids.Add($appPid)
    do {
        $before = $ids.Count
        foreach ($row in $rows) {
            if ($ids.Contains([int]$row.ParentProcessId)) { [void]$ids.Add([int]$row.ProcessId) }
        }
    } while ($before -lt $ids.Count)
    return ,$ids
}

if ($Mode -in 'sample','traffic') {
    if ($AppId -le 0) { throw 'A positive test process ID is required.' }
    $fixtureIds = Get-WorkbenchProcessIds $AppId
    if ($Mode -eq 'traffic') {
        # The CDP socket is loopback. Preserve every other connected peer for the evidence record.
        $peers = @(Get-NetTCPConnection -State Established -ErrorAction SilentlyContinue | Where-Object {
            $fixtureIds.Contains([int]$_.OwningProcess) -and
                $_.RemoteAddress -notin '127.0.0.1','::1','::ffff:127.0.0.1'
        } | Select-Object OwningProcess,RemoteAddress,RemotePort)
        ConvertTo-Json -Compress -InputObject $peers
        exit
    }
    $counters = @(Get-CimInstance Win32_PerfRawData_PerfProc_Process)
    $owned = @($counters | Where-Object { $fixtureIds.Contains([int]$_.IDProcess) } | ForEach-Object {
        [pscustomobject]@{
            Id = [int]$_.IDProcess
            Name = $_.Name
            PrivateBytes = [double]$_.WorkingSetPrivate
            Cpu100ns = [double]$_.PercentProcessorTime
        }
    })
    [pscustomobject]@{ Utc = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds(); LogicalCpu = [Environment]::ProcessorCount; Processes = $owned } |
        ConvertTo-Json -Compress -Depth 4
    exit
}

# Require an exact, precreated fixture root under the OS temp folder before invoking NSIS.
$installTarget = [IO.Path]::GetFullPath($InstallDir).TrimEnd('\')
$tempRoot = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\')
$fixtureRoot = Split-Path -Parent $installTarget
if ((Split-Path -Parent $fixtureRoot) -ne $tempRoot -or
    (Split-Path -Leaf $fixtureRoot) -notmatch '^code-workspace-m6-install-[A-Za-z0-9]+$' -or
    (Split-Path -Leaf $installTarget) -ne 'program' -or
    !(Test-Path -LiteralPath $fixtureRoot -PathType Container) -or
    ((Get-Item -LiteralPath $fixtureRoot).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
    throw 'The installation destination is outside the dedicated M6 fixture.'
}
$existing = @(Get-WorkbenchInstall)
if ($existing.Count -gt 1 -or ($existing | Where-Object { $_.Location -ne $installTarget })) {
    throw 'An existing installation is outside the test fixture. Its registration will be left alone.'
}
if (Test-Path -LiteralPath $installTarget) {
    if ((Get-Item -LiteralPath $installTarget).Attributes -band [IO.FileAttributes]::ReparsePoint) {
        throw 'The fixture installation directory is redirected.'
    }
}

if ($Mode -eq 'install') {
    if (!(Test-Path -LiteralPath $Setup -PathType Leaf)) { throw 'The setup executable is missing.' }
    # An existing fixture is upgraded at its registered path, as in a normal installer launch.
    # The unquoted /D option is last only for a fresh install with an explicit destination.
    $installSwitches = if ($existing.Count) { '/S /UPDATE' } else { "/S /D=$installTarget" }
    $result = Start-Process -FilePath $Setup -ArgumentList $installSwitches -WindowStyle Hidden -PassThru -Wait
    if ($result.ExitCode -ne 0) { throw "NSIS install exited $($result.ExitCode)." }
    $installed = @(Get-WorkbenchInstall)
    if ($installed.Count -ne 1 -or $installed[0].Location -ne $installTarget) { throw 'Incorrect installation registration.' }
    $installed[0] | ConvertTo-Json -Compress
    exit
}

# Invoke only the fixture's registered uninstaller, with the default data-preserving option.
if ($existing.Count -ne 1) { throw 'No fixture installation is registered.' }
$uninstaller = Join-Path $installTarget 'uninstall.exe'
if (!(Test-Path -LiteralPath $uninstaller -PathType Leaf)) { throw 'The fixture uninstaller is missing.' }
# NSIS can run an old fixture uninstaller in place when its temporary bootstrap fails.
$uninstallSwitches = if ($InPlace) { "/S _?=$installTarget" } else { '/S' }
$result = Start-Process -FilePath $uninstaller -ArgumentList $uninstallSwitches -WindowStyle Hidden -PassThru -Wait
if ($result.ExitCode -ne 0) { throw "NSIS uninstall exited $($result.ExitCode)." }
$program = Join-Path $installTarget 'code-workspace.exe'
$waitUntil = [DateTime]::UtcNow.AddSeconds(15)
do {
    $registrationRemains = @(Get-WorkbenchInstall).Count -gt 0
    $programRemains = Test-Path -LiteralPath $program
    if (!$registrationRemains -and !$programRemains) { break }
    Start-Sleep -Milliseconds 350
} while ([DateTime]::UtcNow -lt $waitUntil)
if ($registrationRemains -or $programRemains) {
    throw ("Uninstall did not settle. Registration remains: {0}. Program remains: {1}." -f $registrationRemains,$programRemains)
}
Write-Output 'Uninstalled'
