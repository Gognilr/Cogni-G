@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo 若已有工智策实例，请先在应用内正常退出；本脚本不会终止其他 Electron 应用。
echo 启动应用...
npm start
pause
