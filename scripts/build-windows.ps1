$ErrorActionPreference = 'Stop'
$triple = 'x86_64-pc-windows-msvc'
$root = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path

Push-Location -LiteralPath $root
try {
    rustup run stable-x86_64-pc-windows-msvc cargo build --locked --release --target $triple -p empd
    if ($LASTEXITCODE -ne 0) { throw 'Building empd.exe failed.' }

    npm.cmd run build -w '@emp/desktop'
    if ($LASTEXITCODE -ne 0) { throw 'Building the EMP frontend failed.' }

    $binaries = Join-Path $root 'apps/desktop/src-tauri/binaries'
    New-Item -ItemType Directory -Path $binaries -Force | Out-Null
    Copy-Item -LiteralPath "target/$triple/release/empd.exe" -Destination (Join-Path $binaries "empd-$triple.exe")

    $previous = $env:RUSTUP_TOOLCHAIN
    $env:RUSTUP_TOOLCHAIN = 'stable-x86_64-pc-windows-msvc'
    try {
        npm.cmd run tauri -w '@emp/desktop' -- build --target $triple --bundles nsis -- --locked
        if ($LASTEXITCODE -ne 0) { throw 'Building the EMP NSIS installer failed.' }
    } finally {
        $env:RUSTUP_TOOLCHAIN = $previous
    }
} finally {
    Pop-Location
}
