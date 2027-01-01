---
name: publish-member-plugin
description: 独立打包、混淆、签名并发布 C-Zero 付费/体验会员插件（member-*）的闭源发布流水线。当用户要求「发布会员插件」「更新会员插件」「推送会员插件到私有仓库与知识库后台」时使用本 Skill；与开源主程序发版（publish-workbench-release）彻底解耦，确保会员源码仅进入私有 GitHub 仓库、线上仅分发混淆签名包。
---

# Publish Member Plugin Skill（会员插件闭源独立发布规范）

本 Skill 用于**独立发布或更新不开源的会员插件（`member-*`）**，与开源主程序发版（`publish-workbench-release`）彻底解耦：
- 开源主程序始终通过知识库接口 `https://api.c-zero.site/workbench/v1/check` 实时拉取最新的会员插件目录、版本和访问门槛；
- 会员插件源码独立保存在被 `.gitignore` 忽略的嵌套私有 Git 仓库 `member-plugins/` 中，**绝不进入开源 GitHub / Gitee 仓库，也绝不混入主程序 `.tar.gz` 更新包**。

---

## 一、发布前 5 条安全与隔离红线

1. **ID 命名与分类隔离**：插件 `plugin.json` 的 `id` 必须以 `member-` 开头、`category` 为 `"member"`、`accessTier` 必须为 `"trial_or_paid"`（3 天体验会员 + 正式付费会员可用）或 `"paid_only"`（仅正式付费会员可用）。
2. **源码物理隔离**：核验开源主仓 `git status -s` 与 `git check-ignore member-plugins/`，确保 `member-plugins/` 零文件出现在开源仓暂存区或未追踪列表。
3. **强制构建混淆**：默认开启 JS 混淆与 CSS 压缩，严禁把 `.map`、未混淆的 `src/` 源码或调试密钥打进发行包。
4. **复用本机 Ed25519 私钥**：使用维护者本机 `~/.czero/release-signing-key.pem` 签名，**严禁**覆盖重置私钥。
5. **兼容老用户本地历史数据**：更新既有会员插件时，禁止删除/重命名已有 `bentoCards` 的 `card.id`、`dataFile` 或修改 `mold`，保证老用户本地历史记录（含到期只读查看）100% 保留。

---

## 二、标准 4 步发布流水线

### Step 1：递增会员插件版本并检查清单

编辑 `member-plugins/<plugin-id>/plugin.json`：
- 递增 `version`（SemVer，例如 `1.0.0 -> 1.1.0`）；
- 核对 `accessTier`（`trial_or_paid` 或 `paid_only`）与 `minWorkbenchVersion`。

### Step 2：在 `member-plugins/` 独立私有仓库提交并推送到私有 GitHub 仓

**注意**：务必使用 `git -C member-plugins`，绝不要在开源主仓根目录提交会员源码！

```bash
git -C member-plugins status -s
git -C member-plugins add <改动文件>
git -C member-plugins commit -m "发布 <plugin-id> v<版本号>：<简明中文更新说明>"
# 仅在用户明确要求推送且已配置私有 GitHub 远端时执行：
git -C member-plugins push origin main
```

### Step 3：本地构建混淆包、Ed25519 签名并上传知识库后台（COS + `admin.c-zero.site`）

- **发布单个会员插件**：
  ```bash
  npm run release:member-plugin -- \
    --dir ./member-plugins/<plugin-id> \
    --changelog "<中文更新说明>" \
    --api-url "https://admin.c-zero.site/api/admin/workbench/plugins" \
    --token "$WORKBENCH_RELEASE_API_TOKEN"
  ```
- **批量同步全部会员插件**：
  ```bash
  npm run release:member-plugin -- \
    --all \
    --changelog "<中文批量更新说明>" \
    --api-url "https://admin.c-zero.site/api/admin/workbench/plugins" \
    --token "$WORKBENCH_RELEASE_API_TOKEN"
  ```
- 如需临时覆盖权限等级，可追加 `--tier trial_or_paid` 或 `--tier paid_only`；上架后也可随时在 `https://admin.c-zero.site/?section=workbench` 的「云端与会员插件库」在线切换门槛而无需重新传包。

### Step 4：线上接口实测校验

```bash
# 1. 验证公开检查接口已返回最新 memberPlugins 清单与版本号
curl -fsS https://api.c-zero.site/workbench/v1/check | node -e '
  let s = "";
  process.stdin.on("data", c => s += c);
  process.stdin.on("end", () => {
    const j = JSON.parse(s);
    console.log({
      ok: j.ok,
      memberPlugins: (j.memberPlugins || []).map(p => `${p.id}@${p.version} [${p.accessTier}, obf=${p.isObfuscated}]`)
    });
  });
'

# 2. 验证未登录直接请求下载会员插件会被服务端严格拦截（应返回 HTTP 401 AUTH_REQUIRED）
curl -sS -o /dev/null -w "unauth_download_http=%{http_code}\n" \
  "https://api.c-zero.site/workbench/v1/download?kind=plugin&id=<plugin-id>"
```

最后向用户简洁汇报：私有仓 Commit SHA、会员插件版本号、权限等级、混淆文件列表、SHA-256 哈希，以及线上接口与未登录 401 拦截实测结果。
