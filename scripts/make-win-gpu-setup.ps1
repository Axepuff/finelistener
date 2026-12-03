param(
    [string] $AppDirectory = "$PSScriptRoot/../out/Finelistener-win32-x64",
    [string] $OutputDirectory = "$PSScriptRoot/../out/make"
)

$ErrorActionPreference = 'Stop'
$version = (Get-Content -LiteralPath "$PSScriptRoot/../package.json" -Raw | ConvertFrom-Json).version
$app = (Resolve-Path -LiteralPath $AppDirectory).Path
if (-not (Test-Path -LiteralPath (Join-Path $app 'Finelistener.exe') -PathType Leaf)) {
    throw "FineListener.exe is missing from '$app'."
}
$output = (New-Item -ItemType Directory -Path $OutputDirectory -Force).FullName

$compiler = (Get-Command ISCC.exe -CommandType Application -ErrorAction SilentlyContinue).Source
if (-not $compiler) {
    $compiler = Join-Path ${env:ProgramFiles(x86)} 'Inno Setup 6/ISCC.exe'
}
if (-not (Test-Path -LiteralPath $compiler -PathType Leaf)) {
    throw 'Install Inno Setup 6 or add ISCC.exe to PATH before building the GPU installer.'
}

& $compiler "/DAppVersion=$version" "/DAppFiles=$app" "/O$output" "$PSScriptRoot/windows-gpu-setup.iss"
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
