$ErrorActionPreference = 'Stop'
Push-Location -LiteralPath $PSScriptRoot
try {
    $env:UV_CACHE_DIR = Join-Path $PSScriptRoot '.d3/uv-cache'
    $python = '.d3/cuda-venv/Scripts/python.exe'
    if (!(Test-Path -LiteralPath $python)) {
        uv venv --python 3.12 .d3/cuda-venv
        if ($LASTEXITCODE) { throw 'Could not create the D3-Lite Python environment.' }
    }
    uv pip install --python $python 'torch==2.9.1' 'torchvision==0.24.1' --index-url https://download.pytorch.org/whl/cu128
    if ($LASTEXITCODE) { throw 'Could not install CUDA PyTorch.' }
    uv pip install --python $python 'transformers==5.17.0' 'accelerate>=1.10,<2' 'safetensors>=0.6,<1'
    if ($LASTEXITCODE) { throw 'Could not install the D3-Lite runtime dependencies.' }
    & $python scripts/d3_service.py --download
    if ($LASTEXITCODE) { throw 'Could not download or verify D3-Lite.' }
} finally {
    Pop-Location
}
