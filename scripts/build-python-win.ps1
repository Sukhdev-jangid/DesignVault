$ErrorActionPreference = "Stop"

$RootDir = (Resolve-Path "$PSScriptRoot\..").Path
$PyDir = Join-Path $RootDir "python_engine"
$OutDir = Join-Path $RootDir "resources\python-engine"

Push-Location $PyDir
try {
    if (-not (Test-Path ".venv")) {
        python -m venv .venv
    }
    $VenvPython = Join-Path $PyDir ".venv\Scripts\python.exe"
    & $VenvPython -m pip install --upgrade pip
    & $VenvPython -m pip install -e ".[dev]"

    if (Test-Path "build") { Remove-Item -Recurse -Force "build" }
    if (Test-Path "dist") { Remove-Item -Recurse -Force "dist" }
    if (Test-Path $OutDir) { Remove-Item -Recurse -Force $OutDir }

    & (Join-Path $PyDir ".venv\Scripts\pyinstaller.exe") --noconfirm --clean "designvault-engine.spec"

    New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
    Copy-Item -Recurse -Force (Join-Path $PyDir "dist\designvault-engine\*") $OutDir
    Write-Host "Bundled Windows Python engine into $OutDir"
}
finally {
    Pop-Location
}
