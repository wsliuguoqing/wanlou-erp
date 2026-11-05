@echo off
chcp 936 >nul
setlocal enabledelayedexpansion
cd /d "%~dp0"

set "PORT=3100"

echo.
echo  ==========================================
echo      迁移数据预览服务  -  停止
echo  ==========================================
echo.

set "FOUND="
for /f "tokens=5" %%p in ('netstat -ano ^| findstr /r /c:":%PORT% .*LISTENING"') do if not defined FOUND set "FOUND=%%p"

if not defined FOUND goto :none

echo  发现占用端口 %PORT% 的进程 PID = %FOUND%
for /f "tokens=1 delims=," %%n in ('tasklist /FI "PID eq %FOUND%" /FO CSV /NH 2^>nul') do echo  进程名 = %%~n
echo.
choice /c YN /n /m "  确定结束这个进程吗？[Y=结束 / N=取消] "
if errorlevel 2 goto :cancel

echo.
echo  正在结束进程 %FOUND% ...
taskkill /PID %FOUND% /T /F >nul 2>&1
ping -n 3 127.0.0.1 >nul

set "LEFT="
for /f "tokens=5" %%p in ('netstat -ano ^| findstr /r /c:":%PORT% .*LISTENING"') do set "LEFT=%%p"

if defined LEFT goto :still
echo  已停止。现在可以双击 启动预览（迁移数据）.bat 重新启动。
echo.
pause
exit /b 0

:still
echo  [警告] 端口 %PORT% 仍被占用（PID %LEFT%），可能是有权限的运行。
echo         可以尝试用管理员身份运行本文件。
echo.
pause
exit /b 1

:none
echo  端口 %PORT% 当前没有服务在运行。
echo.
pause
exit /b 0

:cancel
echo.
echo  已取消。
echo.
pause
exit /b 0
