:: One-click demo: start WordBook server, then open the demo mode in browser
@echo off
cd /d "%~dp0.."
where python >nul 2>nul
if errorlevel 1 (
    echo Python not found. Please install Python first, or open index.html directly in a browser.
    pause
    exit /b 1
)
start "WordBook Server" python -m http.server 8765
timeout /t 2 /nobreak >nul
start "" "http://localhost:8765/?demo=1"
