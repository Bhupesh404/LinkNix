@echo off
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -File "%~dp0uninstall.ps1"
set "rio_rc=%errorlevel%"
if not "%rio_rc%"=="0" (
  echo.
  echo Removal did not complete. Read the message above.
  pause
)
exit /b %rio_rc%
