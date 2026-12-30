import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

type ExportSource = 'chat-stream' | 'creator-accounts' | 'calendar-bills';
export interface LocalPaths {
  homeDir?: string;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
}

export function localRoots(options: LocalPaths = {}) {
  const home = options.homeDir ?? os.homedir();
  const platform = options.platform ?? process.platform;
  const env = options.env ?? (options.homeDir && home !== os.homedir() ? {} : process.env);
  const bases = [home];
  if (platform === 'win32') {
    bases.push(path.join(home, 'OneDrive'));
    for (const value of [env.OneDrive, env.OneDriveCommercial, env.OneDriveConsumer]) {
      if (value && path.isAbsolute(value)) bases.push(value);
    }
  } else if (platform === 'darwin') {
    bases.push(path.join(home, 'Library', 'Mobile Documents', 'com~apple~CloudDocs'));
  }
  const folders = (names: string[]) => [...new Set(bases.flatMap((base) =>
    names.map((name) => path.resolve(base, name))))];
  return {
    documents: folders(['Documents', '文档', '文稿']),
    desktops: folders(['Desktop', '桌面']),
    downloads: folders(['Downloads', '下载'])
  };
}

const forbidden = /^(?:\.secrets|\.vault|\.backups|\.ssh|\.gnupg|\.aws|\.git|node_modules|\$recycle\.bin|\.trash|credentials|keychains?|tokens?|auth)$|(?:^|[._-])(?:auth|secrets?|credentials?|passwords?|cookies?|tokens?|env|id_rsa|id_ed25519|(?:vault|bills)[.-](?:enc|plain|plaintext))(?:[._-]|$)/i;

export function isPrivatePath(target: string) {
  return target.split(/[/\\]/).some((part) => forbidden.test(part));
}

export async function isReadableFolder(dir: string) {
  try {
    if (isPrivatePath(dir) || !(await fs.lstat(dir)).isDirectory()) return false;
    return !isPrivatePath(await fs.realpath(dir));
  } catch {
    return false;
  }
}

const formats = {
  'chat-stream': /\.(?:jsonl|ndjson|json|txt|html?|csv|md)$/i,
  'creator-accounts': /\.(?:csv|json|md|txt)$/i,
  'calendar-bills': /\.(?:ics|ical|csv|xlsx)$/i
};
const markers = {
  'chat-stream': /聊天记录|聊天备份|聊天导出|对话归档|chat[-_ ]?(?:history|export|archive)|(?:wechat|telegram|whatsapp)[-_ ]?chat/i,
  'creator-accounts': /作品数据|笔记数据|视频数据|内容数据|创作数据|创作者中心|自媒体报表|(?:小红书|抖音|公众号|B站|bilibili|xiaohongshu|douyin|wechat-oa).*(?:分析|统计|数据|导出|report|export|stats|analytics)/i,
  'calendar-bills': /微信.*(?:账单|交易明细)|支付宝.*(?:账单|交易|流水)|(?:alipay|wechat)[-_ ]?(?:bill|record|trade|statement)|个人账单|交易流水/i
};

export function isPersonalBill(name: string) {
  return /\.(?:csv|xlsx)$/i.test(name) && markers['calendar-bills'].test(name);
}

export interface LocalExportFile {
  name: string;
  fullPath: string;
  realPath: string;
  mtimeMs: number;
  size: number;
  location: string;
}

/** Match exported files, never a client's internal databases or arbitrary download contents. */
export async function listExportFiles(
  id: ExportSource, directory: string, discover: boolean, options: LocalPaths = {}
) {
  const files = new Map<string, LocalExportFile>();
  const visited = new Set<string>();
  let remaining = 600;
  async function visit(dir: string, location: string, depth: number, dedicated: boolean) {
    if (remaining <= 0 || !(await isReadableFolder(dir))) return;
    const real = await fs.realpath(dir).catch(() => '');
    if (!real || visited.has(real)) return;
    visited.add(real);
    remaining--;
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const name = entry.name;
      const fullPath = path.join(dir, name);
      if (name.startsWith('.') || entry.isSymbolicLink() || isPrivatePath(fullPath)) continue;
      const matches = markers[id].test(name) ||
        (id === 'creator-accounts' && /^(小红书|抖音|公众号|B站)$/i.test(path.basename(dir)) &&
          /报表|统计|分析|数据|analytics|report/i.test(name));
      if (entry.isDirectory() && depth > 0 && remaining > 0) {
        if (dedicated || matches || /^(?:exports?|导出|备份|小红书|抖音|公众号|B站|Telegram Desktop|[0-9]{4}-[0-9]{2})$/i.test(name)) {
          await visit(fullPath, location, depth - 1, dedicated || matches);
        }
      }
      if (!entry.isFile() || !formats[id].test(name)) continue;
      if (id !== 'calendar-bills' && isPersonalBill(name)) continue;
      const calendar = id === 'calendar-bills' && /\.(?:ics|ical)$/i.test(name);
      if (!dedicated && !matches && !calendar) continue;
      if (!dedicated && id === 'creator-accounts' && !/\.(csv|json)$/i.test(name)) continue;
      const stat = await fs.lstat(fullPath).catch(() => null);
      if (!stat?.isFile() || !stat.size || stat.size > 50 * 1024 * 1024) continue;
      const realPath = path.join(real, name);
      files.set(realPath, { name, fullPath, realPath, mtimeMs: Math.floor(stat.mtimeMs), size: stat.size, location });
    }
  }
  await visit(directory, '指定文件夹', 0, true);
  if (discover) {
    const roots = localRoots(options);
    for (const dir of roots.downloads) await visit(dir, '下载', 3, false);
    for (const dir of roots.documents) await visit(dir, '文档', 3, false);
    for (const dir of roots.desktops) await visit(dir, '桌面', 2, false);

    // Only inspect the file-transfer folders, never message databases or account settings.
    if (id !== 'creator-accounts') {
      const bases = [...roots.documents];
      if ((options.platform ?? process.platform) === 'darwin') {
        bases.push(path.join(options.homeDir ?? os.homedir(), 'Library', 'Containers',
          'com.tencent.xinWeChat', 'Data', 'Documents'));
      }
      for (const base of bases) {
        for (const [folder, storage] of [['WeChat Files', 'FileStorage'], ['xwechat_files', 'msg']]) {
          const root = path.join(base, folder);
          if (!(await isReadableFolder(root))) continue;
          const accounts = await fs.readdir(root, { withFileTypes: true }).catch(() => []);
          for (const account of accounts.slice(0, 40)) {
            if (!account.isDirectory() || account.name.startsWith('.')) continue;
            const parent = path.join(root, account.name, storage);
            if (!(await isReadableFolder(parent))) continue;
            await visit(path.join(parent, storage === 'msg' ? 'file' : 'File'), '微信文件', 2, false);
          }
        }
      }
    }
  }
  return [...files.values()];
}

export function exportPreview(files: LocalExportFile[], cursor?: Record<string, unknown>) {
  const previous = (cursor?.files ?? {}) as Record<string, { mtimeMs: number }>;
  const bySource: Record<string, number> = {};
  let pendingCount = 0;
  for (const f of files) {
    bySource[f.location] = (bySource[f.location] ?? 0) + 1;
    if (previous[f.fullPath]?.mtimeMs !== f.mtimeMs) pendingCount++;
  }
  return { totalMatched: files.length, pendingCount, bySource };
}
