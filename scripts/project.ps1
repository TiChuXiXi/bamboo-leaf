# Runs project commands with the pinned runtime and build caches scoped to this process.
param(
    [Parameter(Mandatory)]
    [ValidateSet('info', 'install', 'dev', 'check', 'test', 'build', 'bundle', 'start')]
    [string]$Action
)
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$runtime = Join-Path $projectRoot 'runtime'
$nodeBin = Join-Path $runtime 'node-v22.23.2-win-x64'
$node = Join-Path $nodeBin 'node.exe'
$pnpm = Join-Path $runtime 'pnpm\node_modules\pnpm\bin\pnpm.cjs'
$env:CARGO_HOME = Join-Path $runtime 'cargo'
$env:RUSTUP_HOME = Join-Path $runtime 'rustup'
$env:CARGO_TARGET_DIR = Join-Path $runtime 'cargo-target'
$env:npm_config_store_dir = Join-Path $runtime 'pnpm-store'
$env:npm_config_cache = Join-Path $runtime 'npm-cache'
$env:PATH = "$nodeBin;$(Join-Path $runtime 'pnpm\node_modules\.bin');$(Join-Path $env:CARGO_HOME 'bin');$(Join-Path $runtime 'ripgrep-15.2.0-x86_64-pc-windows-msvc');$env:PATH;$(Join-Path $runtime 'mingit\cmd')"
if (!(Test-Path -LiteralPath $node) -or !(Test-Path -LiteralPath $pnpm)) {
    throw 'Run scripts/bootstrap.ps1 first.'
}

# Runs the given pnpm arguments through local Node. Returns no value and throws on a nonzero exit.
function Invoke-Pnpm([string[]]$Arguments) {
    & $node $pnpm @Arguments
    if ($LASTEXITCODE -ne 0) { throw "pnpm failed: $($Arguments -join ' ')" }
}

# Runs Cargo with the supplied arguments using the pinned project toolchain. Throws on failure.
function Invoke-Cargo([string[]]$Arguments) {
    & cargo.exe @Arguments
    if ($LASTEXITCODE -ne 0) { throw "cargo failed: $($Arguments -join ' ')" }
}

Push-Location -LiteralPath $projectRoot
try {
    switch ($Action) {
        'info' {
            & $node --version
            Invoke-Pnpm @('--version')
            & rustc.exe --version
            & cargo.exe --version
            & git.exe --version
            & rg.exe --version
        }
        'install' {
            Invoke-Pnpm @('install', '--frozen-lockfile')
            Invoke-Cargo @('fetch', '--locked', '--target', 'x86_64-pc-windows-msvc', '--manifest-path', 'src-tauri/Cargo.toml')
        }
        'dev' { Invoke-Pnpm @('exec', 'tauri', 'dev') }
        'check' {
            Invoke-Pnpm @('run', 'check')
            Invoke-Cargo @('fmt', '--manifest-path', 'src-tauri/Cargo.toml', '--', '--check')
            Invoke-Cargo @('check', '--locked', '--manifest-path', 'src-tauri/Cargo.toml')
        }
        'test' {
            Invoke-Pnpm @('run', 'test')
            Invoke-Cargo @('test', '--locked', '--manifest-path', 'src-tauri/Cargo.toml')
        }
        'build' { Invoke-Pnpm @('exec', 'tauri', 'build', '--no-bundle', '--', '--locked') }
        'bundle' {
            # Compile the executable with BambooLeaf metadata before applying legacy NSIS upgrade keys.
            Invoke-Pnpm @('exec', 'tauri', 'build', '--no-bundle', '--', '--locked')
            # Bundle the existing executable with legacy installer identity for upgrades.
            Invoke-Pnpm @('exec', 'tauri', 'bundle', '--config', 'src-tauri/legacy-nsis.toml', '--bundles', 'nsis')
        }
        'start' {
            $exe = Join-Path $env:CARGO_TARGET_DIR 'release\BambooLeaf.exe'
            Start-Process -FilePath $exe -WindowStyle Normal
        }
    }
} finally {
    Pop-Location
}
