#!/usr/bin/env bash
set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

# 兼容 Finder 双击启动时 PATH 缺少 Homebrew / nvm / local bin 的情况
append_path_if_dir() {
  if [[ -d "$1" ]] && [[ ":$PATH:" != *":$1:"* ]]; then
    export PATH="$1:$PATH"
  fi
}

append_path_if_dir "/opt/homebrew/bin"
append_path_if_dir "/usr/local/bin"
append_path_if_dir "$HOME/.local/bin"
append_path_if_dir "$HOME/.opencode/bin"
append_path_if_dir "$HOME/.volta/bin"
append_path_if_dir "$HOME/.fnm/current/bin"
if [[ -d "$HOME/.nvm/versions/node" ]]; then
  NVM_LATEST="$(ls -1 "$HOME/.nvm/versions/node" 2>/dev/null | sort -V | tail -n 1 || true)"
  if [[ -n "$NVM_LATEST" ]]; then
    append_path_if_dir "$HOME/.nvm/versions/node/$NVM_LATEST/bin"
  fi
fi

PORT="${PORT:-4310}"
URL="http://127.0.0.1:${PORT}"
HEALTH_URL="${URL}/api/health"
AGENTS_STATUS_URL="${URL}/api/agents/status"

pause_if_interactive() {
  if [[ -t 0 ]]; then
    echo ""
    read -r -p "按回车键（Enter）关闭此窗口..." _
  fi
}

open_browser() {
  local target_url="$1"
  if command -v open >/dev/null 2>&1; then
    open "$target_url" >/dev/null 2>&1 || true
  elif command -v xdg-open >/dev/null 2>&1; then
    xdg-open "$target_url" >/dev/null 2>&1 || true
  else
    echo "  请手动在浏览器打开：$target_url"
  fi
}

probe_health() {
  if command -v curl >/dev/null 2>&1; then
    curl -fsS --max-time 2 "$HEALTH_URL" >/dev/null 2>&1
    return $?
  fi
  if command -v node >/dev/null 2>&1; then
    node -e "fetch(process.argv[1]).then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" "$HEALTH_URL" >/dev/null 2>&1
    return $?
  fi
  return 1
}

probe_http_status() {
  local target_url="$1"
  if command -v curl >/dev/null 2>&1; then
    curl -sS -o /dev/null -w "%{http_code}" --max-time 2 "$target_url" 2>/dev/null || echo "000"
    return 0
  fi
  if command -v node >/dev/null 2>&1; then
    node -e "fetch(process.argv[1]).then(r=>{console.log(r.status)}).catch(()=>{console.log('000')})" "$target_url" 2>/dev/null || echo "000"
    return 0
  fi
  echo "000"
}

echo ""
echo "================================================================"
echo "  C-Zero LifeOS v2.0 · 个人版贾维斯工作台 启动器"
echo "================================================================"
echo ""

# 1. 如尚未安装依赖或构建产物，自动调用 install.sh
if [[ ! -d "$SCRIPT_DIR/node_modules" ]] \
  || [[ ! -f "$SCRIPT_DIR/dist/server/core/server/index.js" ]] \
  || [[ ! -f "$SCRIPT_DIR/dist/web/index.html" ]]; then
  echo "检测到首次启动或尚未构建，正在自动运行一键安装程序（install.sh）..."
  echo ""
  if ! bash "$SCRIPT_DIR/install.sh"; then
    echo ""
    echo "❌ 自动安装未完成，请根据上方提示处理后再次双击 start.command。"
    pause_if_interactive
    exit 1
  fi
fi

if ! command -v node >/dev/null 2>&1; then
  echo "❌ 未检测到 Node.js，请先安装 Node.js >= 22.5.0："
  echo "  • 官网下载：https://nodejs.org/zh-cn/download"
  echo "  • 国内镜像：https://npmmirror.com/mirrors/node/"
  pause_if_interactive
  exit 1
fi

# 2. 若端口 4310 已在运行本工作台，直接唤起浏览器不重复启动
if probe_health; then
  AGENTS_STATUS_CODE="$(probe_http_status "$AGENTS_STATUS_URL")"
  if [[ "$AGENTS_STATUS_CODE" == "404" ]]; then
    echo "⚠️  检测到端口 ${PORT} 上正在运行旧版本工作台服务（/api/health 返回 200，但 /api/agents/status 返回 404）。"
    echo "   旧服务缺少新版 AI 零门槛开箱与智能体关联接口，建议先停止旧进程后再重新启动："
    echo "   • 查看占用进程：lsof -i :${PORT}"
    echo "   • 停止旧进程并重启：kill <PID> && ./start.command"
    echo ""
    echo "   仍将为你打开当前地址（${URL}），如需启用新功能请按上方步骤重启服务。"
    open_browser "$URL"
    pause_if_interactive
    exit 0
  fi
  echo "✅ 检测到 C-Zero 工作台已经在运行中（${URL}）"
  echo "   正在为你直接打开浏览器..."
  open_browser "$URL"
  exit 0
fi

# 3. 启动生产服务，等待 /api/health 就绪后自动打开浏览器
echo "🚀 正在启动工作台服务（${URL}）..."
echo "   提示：请保持本窗口开启；关闭窗口或按 Ctrl+C 将安全停止工作台。"
echo ""

PORT="$PORT" node "$SCRIPT_DIR/dist/server/core/server/index.js" &
SERVER_PID=$!

cleanup() {
  if kill -0 "$SERVER_PID" >/dev/null 2>&1; then
    kill "$SERVER_PID" >/dev/null 2>&1 || true
    wait "$SERVER_PID" 2>/dev/null || true
  fi
}
trap 'cleanup; exit 0' INT TERM

OPENED=0
for _ in $(seq 1 60); do
  if ! kill -0 "$SERVER_PID" >/dev/null 2>&1; then
    break
  fi
  if probe_health; then
    echo ""
    echo "✅ 工作台已启动！正在自动打开浏览器：${URL}"
    open_browser "$URL"
    OPENED=1
    break
  fi
  sleep 0.5
done

if [[ "$OPENED" -eq 0 ]] && kill -0 "$SERVER_PID" >/dev/null 2>&1; then
  echo "⚠️  服务启动耗时较长，请稍后手动访问：${URL}"
fi

wait "$SERVER_PID"
EXIT_CODE=$?

if [[ "$EXIT_CODE" -ne 0 && "$EXIT_CODE" -ne 130 && "$EXIT_CODE" -ne 143 ]]; then
  echo ""
  echo "❌ 工作台异常退出（退出码：${EXIT_CODE}）。"
  echo "   常见原因：端口 ${PORT} 已被其他程序占用，或 Node 版本过低。"
  echo "   排查命令：node dist/server/scripts/doctor.js"
  pause_if_interactive
fi

exit "$EXIT_CODE"
