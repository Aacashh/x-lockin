$ErrorActionPreference = 'Stop'
$python = Join-Path $PSScriptRoot '.d3/cuda-venv/Scripts/python.exe'
if (!(Test-Path -LiteralPath $python)) {
    throw 'Run Setup-D3.ps1 first to install the CUDA runtime and download D3-Lite.'
}
& $python (Join-Path $PSScriptRoot 'scripts/d3_service.py')
exit $LASTEXITCODE
