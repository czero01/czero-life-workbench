#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

# 兼容 macOS Finder 双击 / 非登录 Shell 的常见 Node 安装路径
append_path_if_dir() {
  if [[ -d "$1" ]] && [[ ":$PATH:" != *":$1:"* ]]; then
    export PATH="$1:$PATH"
  fi
}

append_path_if_dir "/opt/homebrew/bin"
append_path_if_dir "/usr/local/bin"
append_path_if_dir "$HOME/.local/bin"
append_path_if_dir "$HOME/.volta/bin"
append_path_if_dir "$HOME/.fnm/current/bin"
if [[ -d "$HOME/.nvm/versions/node" ]]; then
  NVM_LATEST="$(ls -1 "$HOME/.nvm/versions/node" 2>/dev/null | sort -V | tail -n 1 || true)"
  if [[ -n "$NVM_LATEST" ]]; then
    append_path_if_dir "$HOME/.nvm/versions/node/$NVM_LATEST/bin"
  fi
fi

echo ""
echo "================================================================"
echo "  C-Zero LifeOS v2.0 · 个人版贾维斯工作台 一键安装程序"
echo "================================================================"
echo ""

# 1. 检查 Node.js 环境（推荐 >= 22.5.0）
echo "[1/4] 正在检查 Node.js 环境..."
if ! command -v node >/dev/null 2>&1 || ! command -v npm >/dev/null 2>&1; then
  echo ""
  echo "❌ 未检测到 Node.js 或 npm！"
  echo ""
  echo "请先安装 Node.js 22.5+（推荐 22 LTS 或 24 LTS，安装时一路点“下一步”即可）："
  echo "  • 官网下载：https://nodejs.org/zh-cn/download"
  echo "  • 国内镜像：https://npmmirror.com/mirrors/node/"
  if [[ "$(uname -s)" == "Darwin" ]]; then
    echo "  • Homebrew：brew install node@22"
  fi
  echo ""
  echo "安装完成后，重新双击 start.command 或再次运行 ./install.sh 即可。"
  exit 1
fi

NODE_RAW="$(node -v)"
NODE_CLEAN="${NODE_RAW#v}"
IFS='.' read -r NODE_MAJOR NODE_MINOR NODE_PATCH <<< "$NODE_CLEAN"
NODE_MAJOR="${NODE_MAJOR:-0}"
NODE_MINOR="${NODE_MINOR:-0}"
NODE_PATCH="${NODE_PATCH:-0}"

if (( NODE_MAJOR < 20 )); then
  echo ""
  echo "❌ 当前 Node.js 版本过低（${NODE_RAW}），最低需要 >= 20.0.0，v2.0 推荐 >= 22.5.0！"
  echo "  • 官网下载：https://nodejs.org/zh-cn/download"
  echo "  • 国内镜像：https://npmmirror.com/mirrors/node/"
  exit 1
elif (( NODE_MAJOR < 22 || (NODE_MAJOR == 22 && NODE_MINOR < 5) )); then
  echo ""
  echo "⚠️  当前 Node.js 版本为 ${NODE_RAW}（低于 v2.0 推荐的 22.5.0）"
  echo "   基础生活桌台可运行，但本地知识库内置 node:sqlite FTS5 检索需要 Node.js >= 22.5.0。"
  echo "   强烈建议稍后升级到 Node.js 22 LTS 或 24 LTS："
  echo "   • 官网下载：https://nodejs.org/zh-cn/download"
  echo "   • 国内镜像：https://npmmirror.com/mirrors/node/"
  echo ""
else
  echo "  ✓ 检测到 Node.js ${NODE_RAW}（原生支持内置 node:sqlite FTS5 知识库）"
fi

# 2. 安装依赖（默认源失败时自动切换国内 npmmirror 镜像）
echo ""
echo "[2/4] 正在安装项目依赖（首次可能需要 20～60 秒）..."
if [[ -n "${CZERO_NPM_REGISTRY:-}" ]]; then
  echo "  → 使用自定义 npm 镜像源：${CZERO_NPM_REGISTRY}"
  npm install --registry="$CZERO_NPM_REGISTRY" --fetch-timeout=30000
else
  if ! npm install --fetch-timeout=20000 --fetch-retries=1; then
    echo ""
    echo "⚠️  默认 npm 源连接失败或超时，正在自动切换国内高速镜像源（registry.npmmirror.com）重试..."
    if ! npm install --registry=https://registry.npmmirror.com --fetch-timeout=30000; then
      echo ""
      echo "❌ 依赖安装仍然失败，请检查网络连接或关闭冲突代理后重试。"
      echo "   你也可以手动执行：npm install --registry=https://registry.npmmirror.com"
      exit 1
    fi
  fi
fi
echo "  ✓ 依赖安装完成"

# 3. 构建服务端、MCP 与前端页面
echo ""
echo "[3/4] 正在构建服务端、MCP 协议入口与前端界面..."
npm run build
echo "  ✓ 构建完成"

# 4. 运行安全初始化与环境配置
echo ""
echo "[4/4] 正在初始化个人空间（my-space/，绝不覆盖已有数据）..."
node "$SCRIPT_DIR/dist/server/scripts/setup.js"

echo "================================================================"
echo "  🎉 安装成功！你的个人版贾维斯工作台已准备就绪"
echo "================================================================"
echo ""
echo "  ▶ macOS 启动方式 ：直接双击本目录中的 start.command"
echo "  ▶ 命令行启动方式 ：npm start"
echo "  ▶ 浏览器访问地址 ：http://127.0.0.1:4310"
echo "  ▶ 环境健康体检   ：node dist/server/scripts/doctor.js"
echo "  ▶ 新手 3 分钟教程：查看本目录下的 GETTING-STARTED.md"
echo ""
echo "================================================================"
echo ""
