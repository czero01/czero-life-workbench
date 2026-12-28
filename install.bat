@echo off
setlocal EnableExtensions EnableDelayedExpansion
chcp 65001 >nul
cd /d "%~dp0"

set "NO_PAUSE=0"
if /i "%~1"=="--no-pause" set "NO_PAUSE=1"

echo.
echo ================================================================
echo   C-Zero LifeOS v2.0 · 个人版贾维斯工作台 一键安装程序 (Windows)
echo ================================================================
echo.

echo [1/4] 正在检查 Node.js 环境...
where node >nul 2>&1
if errorlevel 1 (
  echo.
  echo [错误] 未检测到 Node.js！
  echo.
  echo 请先安装 Node.js 22.5+（推荐 22 LTS 或 24 LTS，安装时一路点击“下一步”即可）：
  echo   * 官网下载：https://nodejs.org/zh-cn/download
  echo   * 国内镜像：https://npmmirror.com/mirrors/node/
  echo.
  echo 安装完成后，重新双击 install.bat 或 start.bat 即可。
  goto :fail
)

where npm >nul 2>&1
if errorlevel 1 (
  echo [错误] 未检测到 npm，请重新安装官方 Node.js 安装包。
  goto :fail
)

for /f "delims=" %%v in ('node -v') do set "NODE_VER=%%v"
node -e "const [maj,min]=process.versions.node.split('.').map(Number); if(maj<20) process.exit(2); if(maj<22||(maj===22&&min<5)) process.exit(3);"
set "NODE_CHECK=%errorlevel%"

if "%NODE_CHECK%"=="2" (
  echo.
  echo [错误] 当前 Node.js 版本过低（%NODE_VER%），最低要求 ^>= 20.0.0，v2.0 推荐 ^>= 22.5.0！
  echo   * 官网下载：https://nodejs.org/zh-cn/download
  echo   * 国内镜像：https://npmmirror.com/mirrors/node/
  goto :fail
)

if "%NODE_CHECK%"=="3" (
  echo.
  echo [提醒] 当前 Node.js 版本为 %NODE_VER%（低于 v2.0 推荐的 22.5.0）。
  echo        基础生活桌台可运行，但本地知识库内置 node:sqlite FTS5 检索需要 Node.js ^>= 22.5.0。
  echo        建议升级到 22 LTS / 24 LTS：https://npmmirror.com/mirrors/node/
  echo.
) else (
  echo   [OK] 检测到 Node.js %NODE_VER%（原生支持内置 node:sqlite FTS5 知识库）
)

echo.
echo [2/4] 正在安装项目依赖（首次可能需要 20～60 秒）...
call npm install --fetch-timeout=20000 --fetch-retries=1
if errorlevel 1 (
  echo.
  echo [提醒] 默认 npm 源连接失败或超时，正在自动切换国内镜像源（https://registry.npmmirror.com）重试...
  call npm install --registry=https://registry.npmmirror.com --fetch-timeout=30000
  if errorlevel 1 (
    echo.
    echo [错误] 依赖安装失败！请检查网络连接或代理设置后重试。
    echo        也可在命令行手动执行：npm install --registry=https://registry.npmmirror.com
    goto :fail
  )
)
echo   [OK] 依赖安装完成

echo.
echo [3/4] 正在构建服务端、MCP 协议入口与前端界面...
call npm run build
if errorlevel 1 (
  echo.
  echo [错误] 项目构建失败，请截图上方错误信息或运行 node dist\server\scripts\doctor.js 排查。
  goto :fail
)
echo   [OK] 构建完成

echo.
echo [4/4] 正在安全初始化个人空间（my-space\，绝不覆盖已有数据）...
node "%~dp0dist\server\scripts\setup.js"
if errorlevel 1 (
  echo.
  echo [错误] 初始化配置步骤失败，请查看上方提示。
  goto :fail
)

echo ================================================================
echo   安装成功！你的个人版贾维斯工作台已准备就绪
echo ================================================================
echo.
echo   * Windows 双击启动 ：直接双击本目录中的 start.bat
echo   * 命令行启动       ：npm start
echo   * 浏览器访问地址   ：http://127.0.0.1:4310
echo   * 环境健康体检     ：node dist\server\scripts\doctor.js
echo   * 新手 3 分钟教程  ：查看本目录下的 GETTING-STARTED.md
echo.
echo ================================================================
echo.

if "%NO_PAUSE%"=="0" pause
exit /b 0

:fail
echo.
echo 安装未完成。按任意键关闭此窗口...
pause >nul
exit /b 1
