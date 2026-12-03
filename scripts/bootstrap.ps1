# Installs pinned Windows x64 development tools into the ignored project runtime.
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$runtime = Join-Path $projectRoot 'runtime'
$downloads = Join-Path $runtime 'downloads'
New-Item -ItemType Directory -Force -Path $downloads | Out-Null

# Downloads Uri to Destination and throws on a failed transfer. Replaces only the download cache file.
function Receive-Archive([string]$Uri, [string]$Destination) {
    $partial = "$Destination.partial"
    & curl.exe --fail --location --silent --show-error --retry 2 --retry-delay 1 --connect-timeout 20 --max-time 600 --output $partial $Uri
    if ($LASTEXITCODE -ne 0) { throw "Download failed: $Uri" }
    Move-Item -LiteralPath $partial -Destination $Destination -Force
}

# Verifies Path against Expected SHA-256. Returns nothing and leaves project files untouched.
function Assert-Hash([string]$Path, [string]$Expected) {
    $stream = [IO.File]::OpenRead($Path)
    $sha = [Security.Cryptography.SHA256]::Create()
    try { $actual = [BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-', '') }
    finally { $sha.Dispose(); $stream.Dispose() }
    if ($Expected -notmatch '^[a-fA-F0-9]{64}$' -or $actual -ne $Expected) {
        throw "SHA-256 verification failed: $Path"
    }
}

$nodeVersion = '22.23.2'
$nodeFolder = "node-v$nodeVersion-win-x64"
$node = Join-Path $runtime "$nodeFolder\node.exe"
if (!(Test-Path -LiteralPath $node)) {
    $uri = "https://nodejs.org/dist/v$nodeVersion"
    $zip = Join-Path $downloads "$nodeFolder.zip"
    $hashFile = Join-Path $downloads 'node-shasums.txt'
    Receive-Archive "$uri/$nodeFolder.zip" $zip
    Receive-Archive "$uri/SHASUMS256.txt" $hashFile
    $entry = Select-String -LiteralPath $hashFile -Pattern "^[a-fA-F0-9]{64}\s+$([regex]::Escape("$nodeFolder.zip"))$"
    Assert-Hash $zip ($entry.Line -split '\s+')[0]
    & tar.exe -xf $zip -C $runtime
    if ($LASTEXITCODE -ne 0) { throw 'Local Node extraction failed.' }
}

$env:PATH = "$(Split-Path -Parent $node);$env:PATH"
$pnpmVersion = '10.34.5'
$pnpmRoot = Join-Path $runtime 'pnpm'
$pnpm = Join-Path $pnpmRoot 'node_modules\pnpm\bin\pnpm.cjs'
$installedPnpm = if (Test-Path -LiteralPath $pnpm) { & $node $pnpm --version }
if ($installedPnpm -ne $pnpmVersion) {
    $package = Join-Path $downloads "pnpm-$pnpmVersion.tgz"
    Receive-Archive "https://registry.npmjs.org/pnpm/-/pnpm-$pnpmVersion.tgz" $package
    # Use the version-specific integrity value published by the npm registry.
    $stream = [IO.File]::OpenRead($package)
    $sha = [Security.Cryptography.SHA512]::Create()
    try { $integrity = [Convert]::ToBase64String($sha.ComputeHash($stream)) }
    finally { $sha.Dispose(); $stream.Dispose() }
    if ($integrity -cne 'pO4F8vc2WCVb1qiYWcBlpFwopX2u+uLIk6Fo7itzFow3uR6D5X6mdlStA/AwMXRkMOi84442LgQmBfuKvIAZLg==') {
        throw 'pnpm tarball integrity mismatch.'
    }
    & (Join-Path (Split-Path -Parent $node) 'npm.cmd') install --prefix $pnpmRoot --cache (Join-Path $runtime 'npm-cache') --no-audit --no-fund --ignore-scripts $package
    if ($LASTEXITCODE -ne 0) { throw 'Local pnpm installation failed.' }
}

$env:CARGO_HOME = Join-Path $runtime 'cargo'
$env:RUSTUP_HOME = Join-Path $runtime 'rustup'
$rustup = Join-Path $env:CARGO_HOME 'bin\rustup.exe'
if (!(Test-Path -LiteralPath $rustup)) {
    $uri = 'https://static.rust-lang.org/rustup/archive/1.29.0/x86_64-pc-windows-msvc/rustup-init.exe'
    $installer = Join-Path $downloads 'rustup-init.exe'
    $hashFile = Join-Path $downloads 'rustup-init.sha256'
    Receive-Archive $uri $installer
    Receive-Archive "$uri.sha256" $hashFile
    Assert-Hash $installer ((Get-Content -LiteralPath $hashFile -Raw).Trim() -split '\s+')[0]
    & $installer -y --no-modify-path --default-host x86_64-pc-windows-msvc --default-toolchain none --profile minimal
    if ($LASTEXITCODE -ne 0) { throw 'Local rustup installation failed.' }
}
& $rustup toolchain install 1.100.0-x86_64-pc-windows-msvc --profile minimal --component rustfmt --no-self-update
if ($LASTEXITCODE -ne 0) { throw 'Local Rust toolchain installation failed.' }

$rgFolder = 'ripgrep-15.2.0-x86_64-pc-windows-msvc'
if (!(Test-Path -LiteralPath (Join-Path $runtime "$rgFolder\rg.exe"))) {
    $zip = Join-Path $downloads 'ripgrep.zip'
    if (!(Test-Path -LiteralPath $zip)) {
        Receive-Archive "https://github.com/BurntSushi/ripgrep/releases/download/15.2.0/$rgFolder.zip" $zip
    }
    Assert-Hash $zip '71b2fef860abe467217a538ff31de02f5258807c0129f771846f87bd029aafc5'
    & tar.exe -xf $zip -C $runtime
    if ($LASTEXITCODE -ne 0) { throw 'Local ripgrep extraction failed.' }
}

$minGit = Join-Path $runtime 'mingit'
if (!(Test-Path -LiteralPath (Join-Path $minGit 'cmd\git.exe'))) {
    $zip = Join-Path $downloads 'MinGit-2.49.0-64-bit.zip'
    if (!(Test-Path -LiteralPath $zip)) {
        Receive-Archive "https://github.com/git-for-windows/git/releases/download/v2.49.0.windows.1/MinGit-2.49.0-64-bit.zip" $zip
    }
    Assert-Hash $zip '971cdee7c0feaa1e41369c46da88d1000a24e79a6f50191c820100338fb7eca5'
    New-Item -ItemType Directory -Force -Path $minGit | Out-Null
    & tar.exe -xf $zip -C $minGit
    if ($LASTEXITCODE -ne 0) { throw 'Local MinGit extraction failed.' }
}
