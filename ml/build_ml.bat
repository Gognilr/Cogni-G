@echo off
chcp 65001 > nul
REM ========================================================================
REM GongZhiCe ML Service Build Script (Windows)
REM Output: dist\ml_server.exe
REM Usage:  double-click or run in cmd inside the ml\ folder
REM Prereq: Python 3.10+  +  pip install pyinstaller
REM ========================================================================

REM Use PYTHON_EXE env var if provided (set by Electron), else fall back to system python
if "%PYTHON_EXE%"=="" set PYTHON_EXE=python

echo [ML Build] Starting...
echo [ML Build] Python: %PYTHON_EXE%

REM Check Python
"%PYTHON_EXE%" --version
if %errorlevel% neq 0 (
    echo [Error] Python not found at: %PYTHON_EXE%
    echo         Please configure the correct Python path in Settings ^> ML.
    exit /b 1
)

REM Install dependencies via python -m pip (avoids PATH pip confusion)
echo [Deps] Installing requirements.txt ...
"%PYTHON_EXE%" -m pip install -r requirements.txt --quiet
if %errorlevel% neq 0 (
    echo [Error] pip install requirements failed
    exit /b 1
)

echo [Deps] Installing PyInstaller ...
"%PYTHON_EXE%" -m pip install pyinstaller --quiet
if %errorlevel% neq 0 (
    echo [Error] pip install pyinstaller failed
    exit /b 1
)

REM Kill any running ml_server.exe FIRST. If the ML service is still running
REM (e.g. build triggered from inside the app), it locks dist\ml_server\ml_server.exe
REM and both rmdir below and PyInstaller's final write fail with "Access denied"
REM -> the whole build aborts with exit 1. Terminate it so dist\ can be replaced.
echo [Clean] Stopping any running ml_server.exe ...
taskkill /F /IM ml_server.exe >nul 2>&1

REM Clean old output
if exist "dist" (
    echo [Clean] Removing old dist\ ...
    rmdir /s /q dist
)
if exist "build" (
    rmdir /s /q build
)

REM Run PyInstaller via python -m PyInstaller
echo [Pack] Running PyInstaller ...
"%PYTHON_EXE%" -m PyInstaller ml_server.spec --clean --noconfirm
set PYI_EXIT=%errorlevel%

REM Check result: PyInstaller MUST exit 0. Checking file existence alone is wrong,
REM because if the new exe fails to write (WinError 5 access denied, locked by a
REM running ml_server.exe), the OLD exe remains and the old logic falsely reports
REM "Build successful" with exit 0 while nothing was actually updated.
if not "%PYI_EXIT%"=="0" (
    echo [Error] PyInstaller failed with exit code %PYI_EXIT%
    echo         If "Access denied": dist\ml_server.exe is locked by a running
    echo         ml_server.exe process. Close the app / kill ml_server.exe and retry.
    exit /b 1
)
REM onedir mode: output is the folder dist\ml_server\, entry exe is dist\ml_server\ml_server.exe
if exist "dist\ml_server\ml_server.exe" (
    echo.
    echo [Done] Build successful (onedir)
    echo   Output: %~dp0dist\ml_server\ml_server.exe
    for %%F in ("dist\ml_server\ml_server.exe") do echo   Size: %%~zF bytes
    exit /b 0
) else (
    echo [Error] Build failed - dist\ml_server\ml_server.exe not found
    exit /b 1
)
