@echo off
chcp 65001 >nul
cd /d "%~dp0"
title 万楼进销存 - 迁移数据预览（演示库）

echo.
echo  ==========================================
echo     迁移数据预览服务（不影响正式库）
echo  ==========================================
echo   本机访问： http://localhost:3100
echo   账号 hnwl，密码见 .env.migrate 里的 MIG_PASSWORD
echo   这是迁移数据的演示库，随便点；关掉窗口 = 停止服务
echo  ==========================================
echo.

set "PORT=3100"
set "WL_DATA_DIR=data\migrate\build"

node --disable-warning=ExperimentalWarning scripts\start-preview.js

echo.
echo  服务已停止。若上面报 readonly database，说明预览服务已在另一个窗口跑着。
echo.
pause
