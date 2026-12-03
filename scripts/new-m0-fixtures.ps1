# Create isolated Windows folders containing real UTF-8, GBK and Git status fixtures.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
# Keep the ordinary fixture outside the source Git worktree. An ignored child can still belong to Git.
$fixtures = Join-Path ([IO.Path]::GetTempPath()) 'code-workspace-m0-fixtures'
$parent = Join-Path $fixtures ('m0-' + [guid]::NewGuid().ToString('N'))
$ordinary = Join-Path $parent '普通目录'
$repository = Join-Path $parent '中文 Git 仓库'
[IO.Directory]::CreateDirectory($ordinary) | Out-Null
[IO.Directory]::CreateDirectory($repository) | Out-Null

# Writes Value to Path as UTF-8 without BOM. Returns no value and changes only that fixture.
function Write-Utf8([string]$Path, [string]$Value) {
    [IO.File]::WriteAllText($Path, $Value, [Text.UTF8Encoding]::new($false))
}

Write-Utf8 (Join-Path $ordinary 'UTF-8 中文.txt') ("中文工作台" + [Environment]::NewLine + "第二行" + [Environment]::NewLine)
# The GBK fixture uses fixed bytes independent of the PowerShell source encoding.
[IO.File]::WriteAllBytes((Join-Path $ordinary 'GBK 中文.txt'), [byte[]]@(214,208,206,196,177,224,194,235,178,226,202,212,13,10))
$git = Get-Command git.exe -ErrorAction SilentlyContinue
$gitExe = if ($git) { $git.Source } else { Join-Path $root 'runtime\mingit\cmd\git.exe' }

# Runs Arguments in the newly created repository. Throws on failure.
function Invoke-FixtureGit([string[]]$Arguments) {
    & $gitExe -C $repository @Arguments
    if ($LASTEXITCODE -ne 0) { throw "Fixture Git command failed: $($Arguments -join ' ')" }
}

Invoke-FixtureGit @('init', '--quiet', '--template=')
$path = Join-Path $repository '中文 文件.txt'
Write-Utf8 $path '初始内容'
Invoke-FixtureGit @('-c', 'core.autocrlf=false', 'add', '--', '中文 文件.txt')
Write-Utf8 $path '工作区修改后内容'
Write-Utf8 (Join-Path $repository '未跟踪.txt') '新文件'
Invoke-FixtureGit @('status', '--porcelain=v1')
[pscustomobject]@{ Ordinary = $ordinary; Repository = $repository }
