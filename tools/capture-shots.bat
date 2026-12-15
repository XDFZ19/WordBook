@echo off
cd /d "%~dp0"
echo Generating WordBook demo screenshots - an Edge window will open, do NOT minimize it...
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0capture-shots.ps1"
echo.
pause
