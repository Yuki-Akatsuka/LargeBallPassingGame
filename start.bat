@echo off
cd /d "%~dp0"
echo ==================================================
echo  Oodama Okuri (Smartphone Prototype) Local Server
echo  URL: http://localhost:8000
echo  Press Ctrl+C or close this window to stop.
echo ==================================================
start "" cmd /c "ping -n 2 127.0.0.1 >nul & start "" http://localhost:8000"
python -m http.server 8000
if errorlevel 1 (
    echo.
    echo Failed to start server. Please check Python is installed or port 8000 is free.
    pause
)
