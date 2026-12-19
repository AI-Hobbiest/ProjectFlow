@echo off
setlocal
cd /d "%~dp0"
if not exist "user-data" mkdir "user-data"
start "" "http://127.0.0.1:4179"
node.exe server.mjs
if errorlevel 1 (
  echo.
  echo ProjectFlow runtime pilot stopped with an error.
  pause
)
