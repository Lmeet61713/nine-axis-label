@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

if not exist "runtime-data\pgdata\PG_VERSION" (
  echo [错误] 未找到本地数据库集群 runtime-data\pgdata，请先初始化数据库。
  pause
  exit /b 1
)

echo 启动本地 PostgreSQL（127.0.0.1:5432，数据在 runtime-data\pgdata）
start "nine-axis postgres" /min "%~dp0tools\postgres\bin\postgres.exe" -D "%~dp0runtime-data\pgdata" -p 5432 -c listen_addresses=127.0.0.1
timeout /t 3 >nul

echo 启动 API（3000）
rem 把项目内 ffmpeg/ffprobe 加到本窗口 PATH，未设置 FFPROBE_BIN 时也能扫描视频
set "PATH=%~dp0tools\ffmpeg\bin;%PATH%"
start "nine-axis api" cmd /k "set PATH=%~dp0tools\ffmpeg\bin;%PATH% && pnpm --filter @nine-axis-label/api dev"

echo 启动 Web（5173）
start "nine-axis web" cmd /k "pnpm --filter @nine-axis-label/web dev"

echo 启动 GPU 推理服务（8001，使用项目内 .venv 与 tools\ffmpeg）
start "nine-axis inference" cmd /k ".venv\Scripts\python.exe -m uvicorn main:app --app-dir services\inference --host 127.0.0.1 --port 8001"

timeout /t 6 >nul
echo.
echo 已启动：
echo   Web        http://127.0.0.1:5173/
echo   API 健康   http://127.0.0.1:3000/api/health
echo   推理健康   http://127.0.0.1:8001/health
echo   开发账号   superadmin / admin / annotator，初始密码见 apps\api\.env 的 DEV_INITIAL_PASSWORD
echo.
echo 停止服务请运行 stop-local.cmd
pause
