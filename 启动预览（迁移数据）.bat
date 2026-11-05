@echo off
chcp 936 >nul
setlocal enabledelayedexpansion
cd /d "%~dp0"
title 万楼进销存 - 迁移数据预览（演示库）

set "PORT=3100"
set "WL_DATA_DIR=data\migrate\build"

echo.
echo  ==========================================
echo     迁移数据预览服务（独立演示库）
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

REM ---------- 2. 检查文件是否齐全 ----------
if not exist "src\server\server.js" goto :no_src
if not exist "scripts\start-preview.js" goto :no_preview
if not exist "%WL_DATA_DIR%\wanlou.db" goto :no_db

REM ---------- 3. 端口被占用时先关掉旧服务 ----------
set "BUSY="
for /f "tokens=5" %%p in ('netstat -ano ^| findstr /r /c:":%PORT% .*LISTENING"') do if not defined BUSY set "BUSY=%%p"
if not defined BUSY goto :start

echo  [提示] 端口 %PORT% 已被进程 %BUSY% 占用，正在关闭旧服务...
taskkill /PID %BUSY% /T /F >nul 2>&1
ping -n 3 127.0.0.1 >nul
echo  旧服务已关闭。
echo.

:start
echo  ------------------------------------------
echo   本机访问： http://localhost:%PORT%
echo.
echo   同一局域网的其他电脑 / 手机访问：
for /f "tokens=2 delims=:" %%a in ('ipconfig ^| findstr /c:"IPv4" ^| findstr /v "169.254"') do (
  set "IP=%%a"
  set "IP=!IP: =!"
  if defined IP echo      http://!IP!:%PORT%
)
echo  ------------------------------------------
echo   这是迁移数据的演示库，随便点、随便试
echo   不影响正式库 data\wanlou.db（那是 3000 端口那套）
echo   账号 hnwl，密码见 .env.migrate 里的 MIG_PASSWORD
echo.
echo   请保持本窗口打开，关闭窗口 = 停止服务
echo  ------------------------------------------
echo.

chcp 65001 >nul
"%NODE_EXE%" %WARNFLAG% scripts\start-preview.js
set "EXITCODE=%ERRORLEVEL%"
chcp 936 >nul

set "LEFT="
for /f "tokens=5" %%p in ('netstat -ano ^| findstr /r /c:":%PORT% .*LISTENING"') do if not defined LEFT set "LEFT=%%p"

echo.
echo  ------------------------------------------
if defined LEFT (
  echo   [提示] 端口 %PORT% 仍被进程 !LEFT! 占用
  echo   如果同时提示 readonly database，说明这个库已经被另一个窗口的服务打开，
  echo   先双击 停止预览.bat 关掉它，再重新启动。
) else (
  if not "%EXITCODE%"=="0" (
    echo   [已退出] 退出码 %EXITCODE%
    echo   若提示 readonly database，通常是上次服务还没完全退出，再启动一次即可。
  ) else (
    echo   服务已停止。
  )
)
echo  ------------------------------------------
echo.
pause
exit /b %EXITCODE%

:no_db
echo  [错误] 找不到 %WL_DATA_DIR%\wanlou.db
echo.
echo         迁移库还没生成，请先执行：
echo           node scripts\migrate\04-import.js
echo.
pause
exit /b 1

:no_preview
echo  [错误] 找不到 scripts\start-preview.js，请确认文件完整
echo.
pause
exit /b 1

:no_src
echo  [错误] 找不到 src\server\server.js
echo         请把本文件放到项目根目录（和 src 文件夹同级）
echo.
pause
exit /b 1

:no_node
echo  [错误] 这台电脑没有找到 Node.js
echo         请先安装 Node.js 18 或更高版本：https://nodejs.org
echo.
pause
exit /b 1
