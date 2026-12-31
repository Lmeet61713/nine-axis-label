@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

echo 停止 Node / Python 服务窗口
taskkill /f /fi "WINDOWTITLE eq nine-axis api*" >nul 2>&1
taskkill /f /fi "WINDOWTITLE eq nine-axis web*" >nul 2>&1
taskkill /f /fi "WINDOWTITLE eq nine-axis inference*" >nul 2>&1

echo 停止本地 PostgreSQL
if exist "runtime-data\pgdata\postmaster.pid" (
  "%~dp0tools\postgres\bin\pg_ctl.exe" -D "%~dp0runtime-data\pgdata" -m fast -w stop
)

echo 已尝试停止全部本地服务。
pause
