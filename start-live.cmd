@echo off
rem DMW Sales Bot: runs the bot on this computer and gives it a public https address with ngrok (free account, no card).
cd /d "%~dp0"
echo Stopping old bot windows...
for /f "tokens=5" %%p in ('netstat -ano ^| findstr /r /c:":3000 .*LISTENING"') do taskkill /F /PID %%p >nul 2>&1
for /f "tokens=5" %%p in ('netstat -ano ^| findstr /r /c:":4200 .*LISTENING"') do taskkill /F /PID %%p >nul 2>&1
taskkill /F /IM cloudflared.exe >nul 2>&1
taskkill /F /IM ngrok.exe >nul 2>&1
if exist ".tunnel-url" del ".tunnel-url"
if not exist "tools" mkdir tools
if not exist "tools\ngrok.exe" (
  echo Downloading ngrok, one time only...
  powershell -NoProfile -ExecutionPolicy Bypass -Command "Invoke-WebRequest -UseBasicParsing -Uri https://bin.equinox.io/c/bNyj1mQVY4c/ngrok-v3-stable-windows-amd64.zip -OutFile tools\ngrok.zip; Expand-Archive -Force tools\ngrok.zip tools; Remove-Item tools\ngrok.zip"
)
if not exist "tools\ngrok.exe" (
  echo.
  echo ngrok could not be downloaded, or Windows Defender removed it.
  echo Send a screenshot of this window.
  pause
  exit /b 1
)
if exist "tools\ngrok-ready.txt" goto tokenok
echo.
echo ============================================================
echo  ONE TIME ONLY: connect your free ngrok account.
echo  1. Open https://dashboard.ngrok.com/get-started/your-authtoken
echo  2. Click Copy next to Your Authtoken.
echo  3. Right-click inside this window to paste it, then press Enter.
echo  Do not send this token to anyone, not even in chat.
echo ============================================================
set "NGTOKEN="
set /p NGTOKEN=Authtoken: 
if "%NGTOKEN%"=="" (
  echo No token entered. Run start-live again.
  pause
  exit /b 1
)
"tools\ngrok.exe" config add-authtoken %NGTOKEN%
if errorlevel 1 (
  echo The token was not accepted. Copy it again and run start-live again.
  pause
  exit /b 1
)
set "NGTOKEN="
echo saved> "tools\ngrok-ready.txt"
cls
:tokenok
echo Building the dashboard, about 1 minute...
cd /d "%~dp0web"
call npx ng build
if errorlevel 1 (
  echo The dashboard build failed. Send a screenshot of this window.
  pause
  exit /b 1
)
cd /d "%~dp0"
start "DMW API" cmd /k "cd /d "%~dp0api" && npm run db:deploy && npx prisma generate && npm run start:dev"
start "DMW Tunnel" cmd /k ""%~dp0tools\ngrok.exe" http 3000"
echo Waiting for the public address...
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0tools\find-tunnel-url.ps1" -Root "%~dp0."
echo.
echo Keep the "DMW API" and "DMW Tunnel" windows open. The dashboard also opens at http://localhost:3000
pause
