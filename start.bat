@echo off
cd /d "%~dp0"
echo ==================================================
echo  Oodama Okuri (Smartphone Prototype) Local Server
echo  URL: http://localhost:8000  (Cache Disabled)
echo  Press Ctrl+C or close this window to stop.
echo ==================================================
start "" cmd /c "ping -n 2 127.0.0.1 >nul & start "" http://localhost:8000"
python -c "import http.server, socketserver; H = type('NoCacheHandler', (http.server.SimpleHTTPRequestHandler,), {'end_headers': lambda self: (self.send_header('Cache-Control', 'no-store, must-revalidate'), super(H, self).end_headers())}); socketserver.TCPServer.allow_reuse_address = True; httpd = socketserver.TCPServer(('', 8000), H); httpd.serve_forever()"
if errorlevel 1 (
    echo.
    echo Failed to start server. Please check Python is installed or port 8000 is free.
    pause
)
