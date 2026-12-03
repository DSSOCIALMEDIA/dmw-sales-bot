@echo off
cd /d "%~dp0"
echo Stopping old DMW bot windows on ports 3000 and 4200...
for /f "tokens=5" %%p in ('netstat -ano ^| findstr /r /c:":3000 .*LISTENING"') do taskkill /F /PID %%p >nul 2>&1
for /f "tokens=5" %%p in ('netstat -ano ^| findstr /r /c:":4200 .*LISTENING"') do taskkill /F /PID %%p >nul 2>&1
taskkill /F /IM cloudflared.exe >nul 2>&1
taskkill /F /IM ngrok.exe >nul 2>&1
if exist ".tunnel-url" del ".tunnel-url"
echo Done. Now double-click start-bot or start-live.
pause
