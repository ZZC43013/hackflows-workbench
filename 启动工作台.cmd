@echo off
setlocal
pushd "%~dp0"
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File ".\workbench-3d\start-live.ps1" %*
if errorlevel 1 pause
popd
