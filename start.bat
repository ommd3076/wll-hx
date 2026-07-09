@echo off
REM wxll.hx — Windows launcher
REM Use IPv4 explicitly to avoid IPv6 empty-response bug
REM If Python fails, falls back to Node.js

cd /d "%~dp0"

echo == wxll.hx ==
echo Starting server at http://127.0.0.1:8080/app/
echo.

REM Try Python on IPv4
echo [trying python...]
start "" http://127.0.0.1:8080/app/
python -m http.server 8080 --bind 127.0.0.1
if not errorlevel 1 goto :eof

REM Try Python launcher
echo [trying py...]
start "" http://127.0.0.1:8080/app/
py -m http.server 8080 --bind 127.0.0.1
if not errorlevel 1 goto :eof

REM Try Node npx serve
echo [trying npx serve...]
where npx >nul 2>nul
if not errorlevel 1 (
    start "" http://127.0.0.1:3000/app/
    npx serve --cors -p 3000 -l 3000
    goto :eof
)

REM Try VS Code Live Server or similar
echo [trying python3...]
where python3 >nul 2>nul
if not errorlevel 1 (
    start "" http://127.0.0.1:8080/app/
    python3 -m http.server 8080 --bind 127.0.0.1
    goto :eof
)

echo.
echo ============================================================
echo Could not start a server. Install Python from python.org
echo or use VS Code with the Live Server extension.
echo ============================================================
pause
