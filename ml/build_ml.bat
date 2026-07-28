@echo off
chcp 65001 > nul
setlocal

REM P0-E：旧的在线装包、ml\dist 原地覆盖和按映像名终止进程已永久退役。
REM 必填环境变量：
REM   COGNIG_PYTHON_EXE      Python 3.11.9 AMD64 的绝对路径
REM   COGNIG_ML_WHEELHOUSE   已由 hash lock 准备的受控 wheelhouse 绝对路径
REM   COGNIG_ML_STAGING      不存在的 staging 绝对路径（绝不允许 ml\dist）

node "%~dp0..\scripts\ml-release-build.js" artifact
exit /b %errorlevel%
