@echo off
chcp 936 >nul
setlocal enabledelayedexpansion
cd /d "%~dp0"
title 河南万楼商贸 - 进销存系统

set "PORT=3000"

echo.
echo  ==========================================
echo      河南万楼商贸有限公司  进销存系统
echo  ==========================================
echo.

REM ---------- 1. 查找 Node.js ----------
set "NODE_EXE="
for /f "delims=" %%i in ('where node 2^>nul') do if not defined NODE_EXE set "NODE_EXE=%%i"
if not defined NODE_EXE if exist "%ProgramFiles%\nodejs\node.exe" set "NODE_EXE=%ProgramFiles%\nodejs\node.exe"
if not defined NODE_EXE if exist "%ProgramFiles(x86)%\nodejs\node.exe" set "NODE_EXE=%ProgramFiles(x86)%\nodejs\node.exe"
if not defined NODE_EXE if exist "%LOCALAPPDATA%\Programs\nodejs\node.exe" set "NODE_EXE=%LOCALAPPDATA%\Programs\nodejs\node.exe"
if not defined NODE_EXE goto :no_node

for /f "tokens=1 delims=." %%v in ('"%NODE_EXE%" --version') do set "NODE_MAJOR=%%v"
set "NODE_MAJOR=!NODE_MAJOR:v=!"
set "WARNFLAG="
if !NODE_MAJOR! GEQ 21 set "WARNFLAG=--disable-warning=ExperimentalWarning"

REM ---------- 2. 检查程序文件是否齐全 ----------
if not exist "src\server\server.js" goto :no_src
if not exist "scripts\start-prod.js" goto :no_src

REM ---------- 3. 自动清掉占用 3000 端口的旧服务 ----------
set "BUSY="
for /f "tokens=5" %%p in ('netstat -ano ^| findstr /r /c:":%PORT% .*LISTENING"') do if not defined BUSY set "BUSY=%%p"
if not defined BUSY goto :start

echo  [提示] 端口 %PORT% 已被进程 %BUSY% 占用，正在关闭旧的服务...
taskkill /PID %BUSY% /T /F >nul 2>&1
ping -n 3 127.0.0.1 >nul
echo  旧服务已关闭。
echo.

REM ---------- 4. 启动 ----------
:start
echo  ------------------------------------------
echo   本机访问：
echo      http://localhost:%PORT%
echo.
echo   同一局域网的其他电脑 / 手机访问：
for /f "tokens=2 delims=:" %%a in ('ipconfig ^| findstr /c:"IPv4" ^| findstr /v "169.254"') do (
  set "IP=%%a"
  set "IP=!IP: =!"
  if defined IP echo      http://!IP!:%PORT%
)
echo  ------------------------------------------
echo   上面 192.168 开头的地址，就是给同事用的
echo   请保持本窗口打开，关闭窗口 = 停止系统
echo  ------------------------------------------
echo.

chcp 65001 >nul
"%NODE_EXE%" %WARNFLAG% scripts\start-prod.js
set "EXITCODE=%ERRORLEVEL%"
chcp 936 >nul

echo.
echo  ------------------------------------------
if not "%EXITCODE%"=="0" (
  echo   [错误] 服务异常退出，代码 %EXITCODE%
  echo   如果提示端口被占用，请再运行一次本文件
) else (
  echo   服务已停止。
)
echo  ------------------------------------------
echo.
pause
exit /b %EXITCODE%

:no_src
echo  [错误] 找不到 src\server\server.js
echo.
echo  当前目录：%CD%
echo  请确认本文件放在系统根目录下（和 src 文件夹同级）。
echo.
pause
exit /b 1

:no_node
echo  [错误] 这台电脑没有找到 Node.js
echo.
echo  请先安装 Node.js 18 或更高版本：https://nodejs.org
echo  装好后重新双击本文件。
echo.
pause
exit /b 1
