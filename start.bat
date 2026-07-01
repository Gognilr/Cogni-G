@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo 正在关闭已运行实例（优雅关闭，避免强杀损坏数据库）...
taskkill /im electron.exe >nul 2>&1
echo 等待数据库安全落盘...
timeout /t 4 /nobreak >nul
echo 启动应用...
npm start
pause
