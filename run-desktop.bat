@echo off
setlocal
cd /d "%~dp0"
if not exist ".venv\Scripts\python.exe" (
  python -m venv .venv
  .venv\Scripts\pip install -e .
)
if not exist "desktop\node_modules\electron" (
  pushd desktop
  call npm install
  popd
)
pushd desktop
call npx electron . %*
popd
