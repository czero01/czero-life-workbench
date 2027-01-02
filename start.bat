@echo off
setlocal EnableExtensions EnableDelayedExpansion
chcp 65001 >nul
cd /d "%~dp0"

if not defined PORT set "PORT=4310"
set "URL=http://127.0.0.1:%PORT%"
set "HEALTH_URL=%URL%/api/health"

echo.
echo ================================================================
echo   C-Zero LifeOS v2.0 · 个人版贾维斯工作台 启动器 (Windows)
echo ================================================================
echo.

set "NEED_INSTALL=0"
if not exist "%~dp0node_modules" set "NEED_INSTALL=1"
if not exist "%~dp0dist\server\core\server\index.js" set "NEED_INSTALL=1"
if not exist "%~dp0dist\web\index.html" set "NEED_INSTALL=1"

if "%NEED_INSTALL%"=="1" (
  echo 检测到首次启动或尚未构建，正在自动运行一键安装程序（install.bat）...
  echo.
  call "%~dp0install.bat" --no-pause
  if errorlevel 1 (
    echo.
    echo [错误] 自动安装未完成，请根据上方提示处理后重新双击 start.bat。
    pause
    exit /b 1
  )
)

where node >nul 2>&1
if errorlevel 1 (
  echo [错误] 未检测到 Node.js，请先安装 Node.js ^>= 22.5.0：
  echo   * 官网下载：https://nodejs.org/zh-cn/download
  echo   * 国内镜像：https://npmmirror.com/mirrors/node/
  pause
  exit /b 1
)

REM 检查端口是否已经在运行本工作台，如已运行则直接打开浏览器
node -e "fetch(process.argv[1]).then(r=>r.json()).then(d=>process.exit(d&&d.ok?0:1)).catch(()=>process.exit(1))" "%HEALTH_URL%" >nul 2>&1
if not errorlevel 1 (
  echo [OK] 检测到 C-Zero 工作台已经在运行中（%URL%）
  echo      正在为你直接打开浏览器...
  start "" "%URL%"
  exit /b 0
)

echo 正在启动工作台服务（%URL%）...
echo 提示：请保持此窗口开启；关闭此窗口或按 Ctrl+C 将安全停止工作台服务。
echo.

REM 后台等待 /api/health 响应后自动拉起系统默认浏览器（预留启动自动拉取更新耗时）
start /b "" node -e "const {exec}=require('node:child_process');const h=process.argv[1],u=process.argv[2];(async()=>{for(let i=0;i<180;i++){try{const r=await fetch(h);if(r.ok){console.log('\n[OK] 工作台已就绪，正在自动打开浏览器：'+u);exec('cmd /c start \"\" \"'+u+'\"');return;}}catch{}await new Promise(r=>setTimeout(r,500));}})();" "%HEALTH_URL%" "%URL%"

node "%~dp0scripts\start-supervised.mjs"
set "SERVER_EXIT=%errorlevel%"

if not "%SERVER_EXIT%"=="0" (
  echo.
  echo [错误] 工作台服务异常退出（退出码：%SERVER_EXIT%）。
  echo        常见原因：端口 %PORT% 已被其他程序占用，或 Node 版本过低。
  echo        排查命令：node dist\server\scripts\doctor.js
  echo.
  pause
  exit /b %SERVER_EXIT%
)

exit /b 0
