# Validate release rendering, native folder selection, independent windows and real Git/encoding data.
param([string]$Fixture)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName WindowsBase,UIAutomationClient,UIAutomationTypes
$root = Split-Path -Parent $PSScriptRoot
$exe = Join-Path $root 'runtime\cargo-target\release\BambooLeaf.exe'
if (!(Test-Path -LiteralPath $exe)) { throw 'Build the release executable before testing.' }
if (!$Fixture) {
    $sample = & (Join-Path $PSScriptRoot 'new-m0-fixtures.ps1') | Select-Object -Last 1
    $Fixture = Split-Path -Parent $sample.Ordinary
}
$app = Start-Process -FilePath $exe -PassThru -WindowStyle Normal

# Waits for Find to return an automation element. Throws with Label after a bounded wait.
function Wait-For([scriptblock]$Find, [string]$Label) {
    $deadline = [DateTime]::UtcNow.AddSeconds(18)
    do {
        try { $item = & $Find; if ($item) { return $item } }
        catch [Windows.Automation.ElementNotAvailableException] { }
        Start-Sleep -Milliseconds 150
    } until ([DateTime]::UtcNow -ge $deadline)
    throw "Timed out waiting for $Label"
}

# Finds an element named Name within Root and returns the first match, if any.
function Find-Named($Root, [string]$Name) {
    $condition = [Windows.Automation.PropertyCondition]::new(
        [Windows.Automation.AutomationElement]::NameProperty, $Name
    )
    $Root.FindFirst([Windows.Automation.TreeScope]::Descendants, $condition)
}

# Finds this application's top-level window by title.
function Find-Window([string]$Name) {
    $desktop = [Windows.Automation.AutomationElement]::RootElement
    $byProcess = [Windows.Automation.PropertyCondition]::new(
        [Windows.Automation.AutomationElement]::ProcessIdProperty, [int]$app.Id
    )
    foreach ($child in $desktop.FindAll([Windows.Automation.TreeScope]::Children, $byProcess)) {
        if ($child.Current.Name -eq $Name) { return $child }
    }
}

# Invokes an accessible button, returning no value.
function Invoke-Button($Control) {
    $pattern = $Control.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern)
    $pattern.Invoke()
}

# Selects Path through the native folder dialog opened from Window. Completes the dialog.
function Open-Folder($Window, [string]$Path) {
    $button = Wait-For { Find-Named $Window '打开文件夹' } 'folder picker button'
    Invoke-Button $button
    $dialog = Wait-For {
        $desktop = [Windows.Automation.AutomationElement]::RootElement
        $byProcess = [Windows.Automation.PropertyCondition]::new(
            [Windows.Automation.AutomationElement]::ProcessIdProperty, [int]$app.Id
        )
        foreach ($child in $desktop.FindAll([Windows.Automation.TreeScope]::Children, $byProcess)) {
            if ($child.Current.ClassName -eq '#32770') { return $child }
        }
        $byClass = [Windows.Automation.PropertyCondition]::new(
            [Windows.Automation.AutomationElement]::ClassNameProperty, '#32770'
        )
        $Window.FindFirst([Windows.Automation.TreeScope]::Descendants, $byClass)
    } 'native folder dialog'
    $scope = [Windows.Automation.TreeScope]::Descendants
    $property = [Windows.Automation.AutomationElement]::AutomationIdProperty
    $editor = $dialog.FindFirst($scope, [Windows.Automation.PropertyCondition]::new($property, '1152'))
    if (!$editor) {
        $null = Invoke-Button ($dialog.FindFirst($scope, [Windows.Automation.PropertyCondition]::new($property, '2')))
        throw 'Native dialog did not expose the folder-name edit control.'
    }
    $value = $editor.GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern)
    $value.SetValue($Path)
    $accept = $dialog.FindFirst($scope, [Windows.Automation.PropertyCondition]::new($property, '1'))
    if (!$accept) { throw 'Native dialog did not expose the confirmation control.' }
    Invoke-Button $accept
}

try {
    $launcher = Wait-For { Find-Window 'BambooLeaf' } 'launcher'
    Open-Folder $launcher (Join-Path $Fixture '普通目录')
    $ordinary = Wait-For { Find-Window 'BambooLeaf · 普通目录' } 'ordinary workspace'
    $null = Wait-For { Find-Named $ordinary '普通目录' } 'ordinary directory status'
    $gbk = Wait-For { Find-Named $ordinary 'GBK 中文.txt' } 'GBK fixture row'
    Invoke-Button $gbk
    $null = Wait-For { Find-Named $ordinary '中文编码测试' } 'decoded GBK text'
    Write-Host 'PASS: native folder picker, ordinary directory, Chinese filename and decoded GBK content'

    Open-Folder $ordinary (Join-Path $Fixture '中文 Git 仓库')
    $git = Wait-For { Find-Window 'BambooLeaf · 中文 Git 仓库' } 'separate Git window'
    $null = Wait-For { Find-Named $git '已暂存 1 · 未暂存 1 · 未跟踪 1' } 'Git counts'
    $null = Wait-For { Find-Named $git '中文 文件.txt' } 'Git fixture row'
    $null = Wait-For { Find-Window 'BambooLeaf · 普通目录' } 'ordinary workspace remains open'
    Write-Host 'PASS: second window, separate workspace state and real staged/unstaged/untracked counts'

    Open-Folder $ordinary (Join-Path $Fixture '中文 Git 仓库')
    # The picker closes before its selection is routed back to Rust. Wait for the existing window to take focus.
    $focused = Wait-For {
        $active = [Windows.Automation.AutomationElement]::FocusedElement
        $walker = [Windows.Automation.TreeWalker]::ControlViewWalker
        while ($active) {
            if ($active.Current.ProcessId -eq $app.Id -and $active.Current.Name -eq 'BambooLeaf · 中文 Git 仓库') {
                return $active
            }
            $active = $walker.GetParent($active)
        }
    } 'existing Git window focused'
    if ($focused.Current.NativeWindowHandle -ne $git.Current.NativeWindowHandle) {
        throw 'Opening the same root created a different window.'
    }
    Write-Host 'PASS: opening the same repository reuses its existing window'
} catch {
    Write-Host ($_ | Out-String)
    foreach ($title in 'BambooLeaf · 中文 Git 仓库','BambooLeaf · 普通目录','BambooLeaf') {
        $window = Find-Window $title
        if ($window) {
            $window.FindAll([Windows.Automation.TreeScope]::Descendants,[Windows.Automation.Condition]::TrueCondition) |
                Select-Object -First 55 | ForEach-Object { $_.Current } |
                Where-Object Name | Select-Object Name,ClassName | Format-Table -AutoSize
        }
    }
    throw
} finally {
    foreach ($title in 'BambooLeaf · 中文 Git 仓库','BambooLeaf · 普通目录','BambooLeaf') {
        $window = Find-Window $title
        if ($window) {
            $pattern = $window.GetCurrentPattern([Windows.Automation.WindowPattern]::Pattern)
            $pattern.Close()
        }
    }
    if (!$app.HasExited) { $null = $app.CloseMainWindow() }
    if (!$app.WaitForExit(10000)) { throw 'Last-window close did not exit the app.' }
    $app.Dispose()
}
