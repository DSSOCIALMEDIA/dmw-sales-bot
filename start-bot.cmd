@echo off
rem DMW Sales Bot: opens the API window first, then the dashboard window.
cd /d "%~dp0"
start "DMW API" cmd /k "cd /d "%~dp0api" && npm run db:deploy && npx prisma generate && npm run start:dev"
echo Waiting 30 seconds for the API to start...
timeout /t 30 /nobreak >nul
start "DMW Dashboard" cmd /k "cd /d "%~dp0web" && npx ng serve --proxy-config proxy.conf.json"
echo Both windows are open. Keep them open while you use the bot.
timeout /t 5 >nul
