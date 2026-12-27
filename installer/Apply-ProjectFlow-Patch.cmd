@echo off
setlocal
set "PF_ROOT=%LOCALAPPDATA%\Programs\ProjectFlow"
set "PF_NODE=%PF_ROOT%\Runtime\node.exe"
set "PF_ENGINE=%PF_ROOT%\App\scripts\apply-projectflow-patch.mjs"
if not exist "%PF_NODE%" (
  echo ProjectFlow installation was not found. Run the universal installer first.
  pause
  exit /b 1
)
if not exist "%PF_ENGINE%" (
  echo This ProjectFlow installation does not include the patch engine. Install the latest full setup first.
  pause
  exit /b 1
)
call "%PF_ROOT%\Stop-ProjectFlow.cmd"
if errorlevel 1 (
  echo ProjectFlow could not be stopped safely. The patch was not applied.
  pause
  exit /b 1
)
"%PF_NODE%" "%PF_ENGINE%" "%~dp0" "%PF_ROOT%"
if errorlevel 1 (
  echo The update was not applied. Review the message above; the patch engine will restore application files if an update fails.
  pause
  exit /b 1
)
echo.
choice /C YN /M "Update complete. Start ProjectFlow now"
if errorlevel 2 exit /b 0
call "%PF_ROOT%\ProjectFlow-FirstRun.cmd"
