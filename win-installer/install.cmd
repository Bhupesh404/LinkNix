@echo off
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -File "%~dp0install.ps1"
set "rio_rc=%errorlevel%"
if not "%rio_rc%"=="0" (
  echo.
  echo Setup did not complete. Read the message above. The Execution Policy was not changed.
  pause
)
exit /b %rio_rc%
