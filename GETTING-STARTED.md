# 零基础 3 分钟部署你的个人版贾维斯工作台（C-Zero LifeOS v2.0）

欢迎来到 **C-Zero LifeOS v2.0**！这份手册专为**没有写过代码、第一次部署本地 AI 工作台的新手**编写。跟着下面 6 个步骤，3 分钟即可在自己电脑上跑起来——**零额外大模型 API 费用、100% 本地隐私存储、数据透明可读**。

---

## 一、开始前：你需要准备什么？（1 分钟）

只需要安装一个基础软件：**Node.js（推荐 22.5.0 及以上，优先选 22 LTS 或 24 LTS）**。

> 为什么推荐 Node.js `>= 22.5.0`？
> C-Zero v2.0 使用 Node.js 内置的 `node:sqlite` + FTS5 中文分词知识库引擎——**无需安装 Python、无需下载本地模型、无需 C++ 编译环境**，常驻内存仅 20～40MB。

- **官网下载（全球）**：<https://nodejs.org/zh-cn/download>
- **国内高速镜像（推荐国内用户）**：<https://npmmirror.com/mirrors/node/>（进入最新的 `v22.x` 或 `v24.x` 目录，Windows 下 `.msi`，Mac 下 `.pkg`）
- **macOS Homebrew 用户**：也可以在终端运行 `brew install node@22`

安装时全程点击 **“下一步 / 继续”** 即可。

---

## 二、一键安装与启动：Mac / Windows 双击指南（1 分钟）

下载并解压本项目文件夹后，**无需敲复杂命令**，直接按你的电脑系统双击对应脚本即可：

### 🍎 macOS 用户

1. 在访达（Finder）中打开项目文件夹，直接**双击 `start.command`**。
   - **首次启动**会自动检测 Node 版本、安装依赖（若默认源超时会自动切换国内 `npmmirror` 镜像）、编译构建、安全初始化 `my-space/`。
   - 构建完成后会自动启动服务，并**自动打开默认浏览器访问 `http://127.0.0.1:4310`**。
   - **以后每天使用**：只需双击 `start.command`；如果服务已经在后台跑着，它不会重复启动，而是直接帮你打开网页！
2. **如果 macOS 提示“无法打开，因为无法验证开发者”或“没有权限”**：
   - 方法 A（最简单）：**右键点击 `start.command` → 点击「打开」→ 在弹窗里再点一次「打开」**（以后再双击就不会拦截了）。
   - 方法 B（终端一行解除拦截）：在项目目录打开终端执行：
     ```bash
     chmod +x install.sh start.command
     xattr -dr com.apple.quarantine install.sh start.command
     ```
3. 你也可以在终端直接执行：
   ```bash
   ./install.sh
   npm start
   ```

### 🪟 Windows 用户

1. 打开项目文件夹，首次建议**双击 `install.bat`**（或直接双击 `start.bat`，它会自动调用 `install.bat`）。
   - 脚本已内置 `chcp 65001` UTF-8 编码与 **国内 `npmmirror` 镜像自动兜底**，遇到报错会自动暂停窗口（`pause`）不会一闪而过。
2. 安装完成后，以后每天只需**双击 `start.bat`**。
   - 请保持弹出的黑色服务窗口开着（最小化即可）；服务就绪后会自动在默认浏览器打开 `http://127.0.0.1:4310`。
   - 想要停止服务时，直接关闭黑色窗口或在窗口内按 `Ctrl + C` 即可。

### ⌨️ 习惯使用命令行的用户

```bash
# 一键安装依赖、构建并初始化 v2.0 目录（不会覆盖已有 my-space/ 数据）
npm install
npx tsx scripts/setup.ts --build

# 启动生产服务（默认 http://127.0.0.1:4310）
npm start

# 随时运行环境健康体检
node dist/server/scripts/doctor.js
```

---

## 三、首次打开工作台：60 秒体验引导（Onboarding Tour）

打开 `http://127.0.0.1:4310` 后，无需配任何账号就能立即上手体验四大核心舱位：

1. **工作台（Desk）**：
   - 你的个人 Bento 便当盒总览（包含 `core-jarvis` 今日跨源晨报、今日 Top 3、健身、私厨、阅读、财务、养宠、旅行等板块）。
   - 点击卡片查看详情，勾选待办即可同步。顶部的三个角色可进入已开启的复盘、专注和速记板块。通过右上角头像可以定制爱好看板。
   - 点击头像菜单或页脚的 **「新手引导」**，跟着高亮逐个认识按钮。点「下一步」或按左右方向键切换，按 Esc 退出。直接点高亮按钮会结束引导并打开对应功能。演示数据需要单独点击才会载入。
   - 点击右上角 **「手机扫码看」**，同一 Wi-Fi 下手机扫码即开，买菜/厨房/客厅勾选实时回写电脑。
   - 手机上可用底部导航切换工作台、知识库、连接器和设置。点角色或卡片展开详情，左右滑动内容可切换板块，向下拖动面板顶部的短横条即可收起。
2. **连接器中心（Connectors）**：
   - 7 大数据源入口卡片（邮箱、本地文档、行业资讯雷达、自媒体账号、办公协同、本地对话流、日历与账单），点击任意卡片即弹出分步中文保姆引导向导。
   - **想先体验完整搜索与跨源问答？** 直接点「一键加载演示数据（Demo Sandbox）」，系统会灌入约 15 篇脱敏中文示例邮件/笔记/行业快讯/账单，零账号即可体验全套功能！
3. **知识库检索（Knowledge）**：
   - 毫秒级中文关键词检索（支持按数据源、作者、时间范围、标签筛选），点击任意高亮片段可看原文溯源，或点 **「带入对话深问」** 将原文片段附到贾维斯的输入框。
4. **设置**
   - 在「工作台设置」中检查运行环境、查看可用的本机 AI 引擎，或复制 MCP 客户端配置。
   - 如需定时生成晨报，在「每日晨报」中开启自动巡航，选择生成时间和每日上限，再点「保存晨报设置」。自动巡航默认关闭。
5. **打开贾维斯全屏对话**
   - 在任意舱位按 **`Cmd + K`（Mac）** / **`Ctrl + K`（Windows）**，或点击「问问贾维斯」，即可进入全屏对话。
   - 用鼠标或手指拖动粒子球可以旋转它。长按聚拢粒子，松开会激起一圈波纹。
   - 轻点球体或「看今日简报」可以浏览工作台的实时数据。简报可以暂停、逐条切换，查看时不调用 AI。
   - 点击周围的节点或「继续问」可以预填问题，确认后按 Enter 发送。发送后网络会缩到顶部，随工具调用和回复进度变化。
   - 右上角可打开历史对话或新建对话。按 Esc 逐层收起历史记录、简报和对话舱。
6. **实时语音对话**
   - 在本机浏览器打开 [贾维斯](http://127.0.0.1:4310/#jarvis)，选好可用的对话引擎，点击输入框右下方的「语音对话」并允许使用麦克风。手机上显示声波图标。远程浏览器需要 HTTPS 才能使用麦克风。
   - 青蓝色表示正在听。用普通话说话，停顿后会自动发送转写文字。紫色表示正在思考，金橙色表示正在朗读。此时麦克风静音，回答结束后自动继续听。轻点球体或「打断」就可以接着说。
   - 「转文字」会关闭麦克风并保留正在生成的文字回复。「结束」、Esc、关闭对话舱或切到后台会结束语音。也可以在聆听时说「结束语音对话」。
   - 识别模型随应用安装，开启语音时才在浏览器中加载。麦克风音频留在当前页面，只有转写后的问题与已附加的资料会进入原有对话引擎及文字记录。本机 macOS 使用系统中文语音按句合成并清理临时音频，其他环境需要浏览器提供本地普通话语音。

---

## 四、60 秒接入你的真实数据源

> 🔒 **隐私与安全红线**：
> 1. 所有邮箱授权码与凭据都只保存在本机 `my-space/.secrets/`（macOS/Linux 强制 `0700`/`0600` 权限），**永不进入知识库索引、永不发给 AI Prompt、永不上传云端**。
> 2. V1 所有连接器均为 **纯只读采集**，绝不会误发邮件或擅自外发消息。

### 1. 60 秒接入 网易 163 / QQ 邮箱（IMAP）

打开工作台 → 切到 **「连接器中心」** → 点击 **「邮箱收件箱 (email-imap)」**，按弹窗步骤操作：

- **网易 163 邮箱**：
  1. 浏览器登录 [163 邮箱网页版](https://mail.163.com/) → 顶部点 **「设置」→「POP3/SMTP/IMAP」**。
  2. 开启 **「IMAP/SMTP 服务」**，按提示短信验证后，系统会生成一串 **16 位授权码**（**务必立刻复制保存，它不是你的邮箱登录密码！**）。
  3. 回到 C-Zero 向导，预设选择 **「网易 163 邮箱」**（自动填好 `imap.163.com` 端口 `993`），填你的完整邮箱地址 + 刚才复制的 **16 位授权码**。
  4. 点击 **「测试连接」**（软件已内置 RFC 2971 客户端 ID 声明，不会触发 163 的 `Unsafe Login` 拦截）→ 显示成功后点 **「点亮接入」**，默认回溯最近 30 天并自动过滤验证码噪声。
- **QQ 邮箱**：
  1. 浏览器登录 [QQ 邮箱网页版](https://mail.qq.com/) → 顶部点 **「设置」→「账号」** → 向下滚动找到 **「POP3/IMAP/SMTP/Exchange 服务」**。
  2. 点击开启 **「IMAP/SMTP 服务」**，手机验证后复制 **16 位授权码**。
  3. 回到 C-Zero 向导，预设选择 **「QQ 邮箱」**（自动填好 `imap.qq.com` 端口 `993`），填入 QQ 邮箱与 16 位授权码 → 测试连接 → 点亮接入！
- 同样内置了阿里企业邮、腾讯企业邮、Outlook、Gmail 与自定义 IMAP 服务器预设。

### 2. 接入本地文档与笔记文件夹（零门槛、知识密度最高）

1. 在 **「连接器中心」** 点击 **「本地文档与笔记 (local-docs)」**。
2. 填入 1 个或多个本机文件夹路径（例如你的 Obsidian 知识库、微信读书导出目录、Flomo 导出目录、桌面工作资料夹）。
3. 支持 `.md`、`.txt`、`.pdf`、`.docx`、`.html`、`.csv`、`.json`，按文件修改时间与 SHA-256 哈希增量同步，修改文件自动更新、未变文件秒级跳过。

### 3. 配置行业资讯雷达（0 额度自动盯热点）

1. 在 **「连接器中心」** 点击 **「行业资讯雷达 (industry-radar)」**。
2. 填入你最关心的行业关键词（例如 `AI Agent, 具身智能, 跨境电商`）以及想订阅的 RSS / Atom 源地址。
3. 设置同步周期（例如每 2 小时），后台自动静默抓取去重并打上关键词标签，不消耗一分钱 AI 额度。

> 💡 你还可以按需开启另外 4 大数据源：**自媒体账号中心（OpenCLI / 创作者后台 CSV）**、**办公协同（飞书 / 钉钉 / 企业微信）**、**本地对话流（剪贴板 / 导出包 / `my-space/inbox/chat-stream/` 拖入 / 本机 Webhook）**、**日历与微信支付宝账单 CSV**。

---

## 五、用你的本机 AI 驱动工作台（零 API Key）

C-Zero LifeOS v2.0 不内置、不兜售任何大模型 API Key，直接复用你电脑上已经登录好的 AI 工具：

### 方式 A：网页内直接对话（本机 CLI 驱动）

如果你的电脑已经安装并登录了以下任意一款命令行 AI，打开工作台按 **`Cmd/Ctrl + K`** 即可直接流式对话，并自动调用 9 个本地 MCP 工具检索你的知识库与更新桌台卡片：

- **Codex CLI**（`codex`）
- **Claude Code CLI**（`claude`）
- **OpenCode CLI**（`opencode`）
- **Gemini CLI**（`gemini`）

### 方式 B：挂载到你常用的桌面端 / IDE AI 客户端（MCP 一键配置）

即使电脑上没有装任何命令行 CLI，或者你更习惯在 **WorkBuddy、DeepSeek Harness、Cursor、Claude Code、Codex、OpenCode** 里聊天，只需生成一次 MCP 配置即可跨项目随时读写你的个人工作台！

打开 **「设置」→「MCP 客户端配置」**，选择客户端后点「一键复制配置」。也可以在项目目录运行以下命令。

```bash
npm run mcp:config
```

也可按客户端单独生成：

```bash
npm run mcp:config -- --client workbuddy
npm run mcp:config -- --client deepseek-harness
npm run mcp:config -- --client codex
npm run mcp:config -- --client claude
npm run mcp:config -- --client opencode
npm run mcp:config -- --client cursor
```

各客户端粘贴位置一览：

| 客户端 | 配置位置 / 一行命令 |
|---|---|
| **WorkBuddy** | 设置 → MCP 服务 → 导入 JSON，粘贴生成的 `mcpServers` JSON |
| **DeepSeek Harness** | MCP 工具配置 → 粘贴生成的 `mcpServers` JSON 并启用 |
| **Codex** | 追加粘贴 TOML 片段到 `~/.codex/config.toml` 后重启 Codex |
| **Claude Code** | 直接执行输出中的 `claude mcp add --scope user ...` 命令，或写入 `.mcp.json` |
| **OpenCode** | 直接执行输出中的 `opencode mcp add --global ...` 命令，或合并到 `opencode.json` |
| **Cursor** | 粘贴 JSON 至项目 `.cursor/mcp.json` 或 Cursor 全局 MCP 设置 |

**挂好后，试试对你的 AI 说这几句话：**
- “帮我用 `kb_search` 查一下最近关于报价或合同的邮件和笔记，按时间线总结给我。”
- “结合我今天新同步的邮件、行业雷达和日程，生成今天的跨源晨报，并把最重要的 3 件事写进今日 Top 3。”
- “帮我看看冰箱库存和减脂热量目标，安排今晚的快手高蛋白晚餐。”
- “帮我新建一个「手冲咖啡豆单与冲煮记录」小众爱好包放到工作台首页。”

---

## 六、新手 Top 8 常见问题与一键排查（`doctor`）

遇到任何问题，第一步先运行内置健康体检工具，它会逐项检查并给出**一行中文修复命令**：

```bash
# 方式 1（已构建推荐）
node dist/server/scripts/doctor.js

# 方式 2（开发模式）
npx tsx scripts/doctor.ts

# 如 package.json 已注册脚本，也可直接运行：
npm run doctor
```

### 1. 提示 `node 不是内部或外部命令` 或 `command not found: node`
- **原因**：电脑还没安装 Node.js，或刚安装完尚未重新打开终端窗口。
- **解决**：从 <https://npmmirror.com/mirrors/node/> 安装 Node.js 22 LTS / 24 LTS，安装完成后**关闭旧终端窗口再重新双击启动**。

### 2. 体检提示 Node 版本低于 `22.5.0`，知识库 `node:sqlite` 不可用
- **原因**：内置零依赖 `node:sqlite` FTS5 引擎从 Node.js `22.5.0` 起提供。
- **解决**：覆盖安装最新的 Node.js 22 LTS 或 24 LTS（<https://npmmirror.com/mirrors/node/>），重新运行 `node dist/server/scripts/doctor.js` 确认 `node:sqlite + FTS5 实测通过`。

### 3. `npm install` 卡住不动或报 `ETIMEDOUT` / `ECONNRESET`
- **原因**：国内网络访问海外默认 npm 官方源不稳定。
- **解决**：`install.sh` 与 `install.bat` 已内置自动切源；手动安装时直接运行：
  ```bash
  npm install --registry=https://registry.npmmirror.com
  ```

### 4. macOS 双击 `start.command` 弹窗提示“无法验证开发者”或打不开
- **原因**：macOS Gatekeeper 对从网络下载的脚本默认添加隔离属性。
- **解决**：右键 `start.command` 选「打开」；或在终端运行：
  ```bash
  chmod +x install.sh start.command && xattr -dr com.apple.quarantine install.sh start.command
  ```

### 5. 启动失败，提示端口 `4310` 被占用（`EADDRINUSE`）
- **原因**：已有另一个服务占用了 `4310` 端口。
- **解决**：换一个端口启动即可（例如 `4311`）：
  - **macOS / Linux**：`PORT=4311 npm start`（或用 `lsof -i :4310` 查看占用进程）
  - **Windows CMD**：`set PORT=4311 && npm start`（或用 `netstat -ano | findstr :4310` 查看占用进程）

### 6. 163 / QQ 邮箱测试连接失败（认证失败 / `LOGIN failed`）
- **原因**：90% 是把「邮箱登录密码」填到了「授权码」框里，或者网页版还没开启 IMAP 服务。
- **解决**：重新登录网页版邮箱开启 **IMAP/SMTP 服务**，填入系统新生成的 **16 位授权码**（注意前后不要多复制空格），主机选预设 `imap.163.com:993` 或 `imap.qq.com:993`。

### 7. 电脑里没装 `codex` / `claude` / `opencode`，还能用贾维斯工作台吗？
- **当然可以！** 网页桌台、7 大连接器采集、中文知识库秒搜、手机扫码联动全部**完全不依赖本机 CLI**。
- 如果你用的是 **WorkBuddy、DeepSeek Harness 或 Cursor** 等桌面 AI 软件，运行 `npm run mcp:config` 复制配置贴进去，就能在桌面软件里拥有完全相同的贾维斯大脑；也可以在知识库搜索页点「一键复制片段 + 问题」直接发给任意 AI。

### 8. 知识库搜不到刚放进去的文件，或体检报 `.secrets` 权限警告 / 手机扫码连不上
- **重建知识库索引**（无损，基于透明源文件 `my-space/kb/sources/`）：
  ```bash
  npx tsx core/kb/reindex-cli.ts
  ```
- **修复 `.secrets` 权限告警（macOS / Linux）**：
  ```bash
  chmod 700 my-space/.secrets && chmod 600 my-space/.secrets/*
  ```
- **手机扫码打不开**：确认电脑和手机连接在**同一个 Wi-Fi**（非公司访客隔离网络），且系统防火墙允许 Node 接受局域网连接；若在隔离网络，直接使用电脑浏览器访问 `http://127.0.0.1:4310` 即可。

---

祝你用得顺手！记住：**所有数据都安稳躺在你的 `my-space/` 文件夹里**，升级前随时可跑 `npm run migrate` 自动生成快照备份到 `my-space/.backups/`，永不丢失。
