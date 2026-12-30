import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { SecurityError } from '../../core/schema/paths.js';
import type {
  ConnectorAdapter,
  ConnectorSyncContext,
  ConnectorSyncOutput,
  ConnectorTestResult,
  IngestedDocument
} from '../../core/connectors/types.js';
import { decodeBufferSmart } from '../local-docs/parsers.js';

const execFileAsync = promisify(execFile);

export interface CreatorPostRecord {
  id: string;
  platform: string;
  title: string;
  publishedAt: string;
  views: number;
  likes: number;
  favorites: number;
  comments: number;
  shares: number;
  engagementRate: number;
  topComments?: string;
  summary?: string;
  url?: string;
}

export interface CreatorOpenCliStatus {
  available: boolean;
  version?: string;
}

export async function detectCreatorOpenCli(): Promise<CreatorOpenCliStatus> {
  try {
    const { stdout } = await execFileAsync('opencli', ['--version'], {
      timeout: 3000,
      windowsHide: true
    });
    return { available: true, version: stdout.trim() || 'installed' };
  } catch {
    return { available: false };
  }
}

export function parseCsvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field.trim());
      field = '';
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i += 1;
      row.push(field.trim());
      if (row.some((cell) => cell.length > 0)) rows.push(row);
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field.trim());
      if (row.some((cell) => cell.length > 0)) rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  row.push(field.trim());
  if (row.some((cell) => cell.length > 0)) rows.push(row);
  return rows;
}

function parseMetricNumber(raw: unknown): number {
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  if (typeof raw !== 'string') return 0;
  const cleaned = raw.trim().replace(/[,，\s]/g, '');
  if (!cleaned) return 0;
  const wanMatch = /^([\d.]+)\s*万$/i.exec(cleaned);
  if (wanMatch) return Math.round(Number.parseFloat(wanMatch[1]) * 10000);
  const kMatch = /^([\d.]+)\s*k$/i.exec(cleaned);
  if (kMatch) return Math.round(Number.parseFloat(kMatch[1]) * 1000);
  const parsed = Number.parseFloat(cleaned.replace(/[^\d.-]/g, ''));
  return Number.isFinite(parsed) ? parsed : 0;
}

function inferPlatform(rawPlatform: string | undefined, filename: string): string {
  const probe = `${rawPlatform ?? ''} ${filename}`.toLowerCase();
  if (/小红书|xhs|xiaohongshu|rednote/.test(probe)) return 'xiaohongshu';
  if (/抖音|douyin|tiktok/.test(probe)) return 'douyin';
  if (/b站|bilibili|哔哩/.test(probe)) return 'bilibili';
  if (/公众号|微信|wechat|mp/.test(probe)) return 'wechat-oa';
  if (/youtube|ytb/.test(probe)) return 'youtube';
  if (/知乎|zhihu/.test(probe)) return 'zhihu';
  return rawPlatform?.trim() || 'creator';
}

function platformDisplayName(platform: string): string {
  const map: Record<string, string> = {
    xiaohongshu: '小红书',
    douyin: '抖音',
    bilibili: 'B站',
    'wechat-oa': '微信公众号',
    youtube: 'YouTube',
    zhihu: '知乎'
  };
  return map[platform] ?? platform;
}

function normalizeIsoDate(raw: unknown, fallbackIso: string): string {
  if (typeof raw === 'string' && raw.trim().length > 0) {
    const normalized = raw.trim().replace(/[年/.]/g, '-').replace(/月/g, '-').replace(/日/g, '');
    const d = new Date(normalized);
    if (!Number.isNaN(d.getTime())) return d.toISOString();
  }
  return fallbackIso;
}

function findColumnIndex(headers: string[], patterns: RegExp[]): number {
  for (let i = 0; i < headers.length; i++) {
    const h = headers[i].trim().toLowerCase();
    if (patterns.some((p) => p.test(h))) return i;
  }
  return -1;
}

function buildPostDocument(
  post: CreatorPostRecord,
  accountHandle: string | undefined,
  sourceFile: string
): IngestedDocument {
  const pLabel = platformDisplayName(post.platform);
  const pct = `${(post.engagementRate * 100).toFixed(2)}%`;

  const lines = [
    `平台：${pLabel}${accountHandle ? `（账号：${accountHandle}）` : ''}`,
    `发布时间：${post.publishedAt.slice(0, 10)}`,
    `核心数据：阅读/播放 ${post.views} | 点赞 ${post.likes} | 收藏 ${post.favorites} | 评论 ${post.comments} | 转发 ${post.shares} | 互动率 ${pct}`
  ];
  if (post.url) lines.push(`作品链接：${post.url}`);
  if (post.summary) lines.push('', '【内容摘要】', post.summary);
  if (post.topComments) lines.push('', '【粉丝评论与互动反馈】', post.topComments);

  return {
    connectorId: 'creator-accounts',
    sourceType: 'creator-post',
    externalId: `creator:${post.platform}:${post.id}`,
    title: `【${pLabel}】${post.title}`.slice(0, 280),
    content: lines.join('\n').trim(),
    author: accountHandle || pLabel,
    occurredAt: post.publishedAt,
    tags: ['creator', post.platform, pLabel],
    sourceUrl: post.url,
    meta: {
      platform: post.platform,
      views: post.views,
      likes: post.likes,
      favorites: post.favorites,
      comments: post.comments,
      shares: post.shares,
      engagementRate: post.engagementRate,
      sourceFile
    }
  };
}

function buildBatchSummaryDocument(
  posts: CreatorPostRecord[],
  accountHandle: string | undefined,
  sourceFile: string,
  nowIso: string
): IngestedDocument | null {
  if (posts.length === 0) return null;

  const totalViews = posts.reduce((acc, p) => acc + p.views, 0);
  const totalLikes = posts.reduce((acc, p) => acc + p.likes, 0);
  const totalFavorites = posts.reduce((acc, p) => acc + p.favorites, 0);
  const totalComments = posts.reduce((acc, p) => acc + p.comments, 0);
  const totalShares = posts.reduce((acc, p) => acc + p.shares, 0);
  const avgEngagement =
    posts.reduce((acc, p) => acc + p.engagementRate, 0) / Math.max(posts.length, 1);

  const byPlatform = new Map<string, { count: number; views: number; interactions: number }>();
  for (const p of posts) {
    const cur = byPlatform.get(p.platform) ?? { count: 0, views: 0, interactions: 0 };
    cur.count += 1;
    cur.views += p.views;
    cur.interactions += p.likes + p.favorites + p.comments + p.shares;
    byPlatform.set(p.platform, cur);
  }

  const topPosts = [...posts].sort((a, b) => b.views - a.views).slice(0, 5);
  const hash = crypto.createHash('sha1').update(`${sourceFile}:${posts.length}`).digest('hex').slice(0, 12);

  const lines = [
    `数据文件：${sourceFile}${accountHandle ? `（创作者：${accountHandle}）` : ''}`,
    `统计作品数：${posts.length} 篇`,
    `总浏览/播放：${totalViews} | 总点赞：${totalLikes} | 总收藏：${totalFavorites} | 总评论：${totalComments} | 总分享：${totalShares}`,
    `平均互动率：${(avgEngagement * 100).toFixed(2)}%`,
    '',
    '【分平台表现】',
    ...Array.from(byPlatform.entries()).map(
      ([plat, st]) => `- ${platformDisplayName(plat)}：${st.count} 篇，累计浏览 ${st.views}，总互动 ${st.interactions}`
    ),
    '',
    '【头部表现作品 Top 5】',
    ...topPosts.map(
      (p, i) =>
        `${i + 1}. 《${p.title}》（${platformDisplayName(p.platform)}）— 浏览 ${p.views} / 点赞 ${p.likes} / 收藏 ${p.favorites} / 评论 ${p.comments}`
    )
  ];

  return {
    connectorId: 'creator-accounts',
    sourceType: 'creator-summary',
    externalId: `creator-summary:${hash}`,
    title: `自媒体内容复盘汇总（${path.basename(sourceFile)} · ${posts.length} 篇作品）`,
    content: lines.join('\n'),
    author: accountHandle || '自媒体数据汇总',
    occurredAt: nowIso,
    tags: ['creator', 'summary', ...Array.from(byPlatform.keys())],
    meta: {
      sourceFile,
      postCount: posts.length,
      totalViews,
      totalLikes,
      totalFavorites,
      totalComments,
      totalShares,
      avgEngagementRate: Number(avgEngagement.toFixed(4))
    }
  };
}

export function parseCreatorExportBuffer(
  filename: string,
  buffer: Buffer,
  options?: { accountHandle?: string; nowIso?: string }
): { posts: CreatorPostRecord[]; documents: IngestedDocument[] } {
  const ext = path.extname(filename).toLowerCase();
  const nowIso = options?.nowIso ?? new Date().toISOString();
  const text = decodeBufferSmart(buffer).trim();
  const posts: CreatorPostRecord[] = [];

  if (ext === '.csv') {
    const rows = parseCsvRows(text);
    if (rows.length >= 2) {
      // Find first header row containing a recognizable title column
      let headerIdx = 0;
      for (let r = 0; r < Math.min(rows.length, 10); r++) {
        const idx = findColumnIndex(rows[r], [/标题|title|作品名|笔记名|文章名/i]);
        if (idx !== -1) {
          headerIdx = r;
          break;
        }
      }

      const headers = rows[headerIdx];
      const colTitle = findColumnIndex(headers, [/笔记标题|作品标题|视频标题|文章标题|标题|title/i]);
      const colPlatform = findColumnIndex(headers, [/平台|渠道|platform/i]);
      const colDate = findColumnIndex(headers, [/发布时间|发表时间|发布日期|日期|published|date|time/i]);
      const colViews = findColumnIndex(headers, [/阅读|播放|观看|浏览|曝光|views|reads|impressions/i]);
      const colLikes = findColumnIndex(headers, [/点赞|喜欢|likes/i]);
      const colFavs = findColumnIndex(headers, [/收藏|collects|favorites|saves/i]);
      const colComments = findColumnIndex(headers, [/评论数|评论量|评论$|comments_count|^comments$/i]);
      const colShares = findColumnIndex(headers, [/分享|转发|shares/i]);
      const colTopComments = findColumnIndex(headers, [/精选评论|热门评论|粉丝评论|评论内容|top_comments|comment_text/i]);
      const colSummary = findColumnIndex(headers, [/正文|摘要|简介|内容|summary|content/i]);
      const colUrl = findColumnIndex(headers, [/链接|地址|url|link/i]);
      const colId = findColumnIndex(headers, [/^id$|作品id|笔记id|note_id|post_id/i]);

      for (let r = headerIdx + 1; r < rows.length; r++) {
        const row = rows[r];
        const title = (colTitle >= 0 ? row[colTitle] : row[0] ?? '').trim();
        if (!title) continue;

        const platform = inferPlatform(colPlatform >= 0 ? row[colPlatform] : undefined, filename);
        const views = colViews >= 0 ? parseMetricNumber(row[colViews]) : 0;
        const likes = colLikes >= 0 ? parseMetricNumber(row[colLikes]) : 0;
        const favorites = colFavs >= 0 ? parseMetricNumber(row[colFavs]) : 0;
        const comments = colComments >= 0 ? parseMetricNumber(row[colComments]) : 0;
        const shares = colShares >= 0 ? parseMetricNumber(row[colShares]) : 0;
        const interactions = likes + favorites + comments + shares;
        const engagementRate = views > 0 ? Number((interactions / views).toFixed(4)) : 0;

        const rawId = colId >= 0 ? row[colId] : '';
        const id =
          rawId ||
          crypto
            .createHash('sha1')
            .update(`${platform}:${title}:${colDate >= 0 ? row[colDate] : r}`)
            .digest('hex')
            .slice(0, 16);

        posts.push({
          id,
          platform,
          title,
          publishedAt: normalizeIsoDate(colDate >= 0 ? row[colDate] : undefined, nowIso),
          views,
          likes,
          favorites,
          comments,
          shares,
          engagementRate,
          topComments: colTopComments >= 0 && row[colTopComments] ? row[colTopComments] : undefined,
          summary: colSummary >= 0 && row[colSummary] ? row[colSummary] : undefined,
          url: colUrl >= 0 && /^https?:\/\//i.test(row[colUrl] ?? '') ? row[colUrl] : undefined
        });
      }
    }
  } else if (ext === '.json') {
    try {
      const parsed = JSON.parse(text) as unknown;
      const list = Array.isArray(parsed)
        ? parsed
        : parsed && typeof parsed === 'object' && Array.isArray((parsed as { items?: unknown[] }).items)
          ? (parsed as { items: unknown[] }).items
          : parsed && typeof parsed === 'object' && Array.isArray((parsed as { posts?: unknown[] }).posts)
            ? (parsed as { posts: unknown[] }).posts
            : [];

      for (let i = 0; i < list.length; i++) {
        const item = list[i] as Record<string, unknown>;
        if (!item || typeof item !== 'object') continue;
        const title = String(item.title ?? item.name ?? item['标题'] ?? '').trim();
        if (!title) continue;
        const platform = inferPlatform(
          typeof item.platform === 'string' ? item.platform : undefined,
          filename
        );
        const views = parseMetricNumber(item.views ?? item.reads ?? item.playCount ?? item['阅读量']);
        const likes = parseMetricNumber(item.likes ?? item.likeCount ?? item['点赞数']);
        const favorites = parseMetricNumber(item.favorites ?? item.collects ?? item['收藏数']);
        const comments = parseMetricNumber(item.comments ?? item.commentCount ?? item['评论数']);
        const shares = parseMetricNumber(item.shares ?? item.shareCount ?? item['分享数']);
        const engagementRate =
          views > 0 ? Number(((likes + favorites + comments + shares) / views).toFixed(4)) : 0;

        const id =
          typeof item.id === 'string' && item.id
            ? item.id
            : crypto.createHash('sha1').update(`${platform}:${title}:${i}`).digest('hex').slice(0, 16);

        const commentsField = item.topComments ?? item.fanComments ?? item['精选评论'];
        const topComments = Array.isArray(commentsField)
          ? commentsField.map((c) => String(c)).join('\n')
          : typeof commentsField === 'string'
            ? commentsField
            : undefined;

        posts.push({
          id,
          platform,
          title,
          publishedAt: normalizeIsoDate(item.publishedAt ?? item.date ?? item['发布时间'], nowIso),
          views,
          likes,
          favorites,
          comments,
          shares,
          engagementRate,
          topComments,
          summary: typeof item.summary === 'string' ? item.summary : typeof item.content === 'string' ? item.content : undefined,
          url: typeof item.url === 'string' && /^https?:\/\//i.test(item.url) ? item.url : undefined
        });
      }
    } catch {
      // Ignore malformed json
    }
  } else if (ext === '.md' || ext === '.txt') {
    const platform = inferPlatform(undefined, filename);
    const id = crypto.createHash('sha1').update(`${filename}:${text.slice(0, 200)}`).digest('hex').slice(0, 16);
    const doc: IngestedDocument = {
      connectorId: 'creator-accounts',
      sourceType: 'creator-note',
      externalId: `creator-md:${id}`,
      title: `【${platformDisplayName(platform)}】${path.basename(filename, ext)}`,
      content: text || '(空内容)',
      author: options?.accountHandle || platformDisplayName(platform),
      occurredAt: nowIso,
      tags: ['creator', platform],
      meta: { platform, sourceFile: filename }
    };
    return { posts: [], documents: [doc] };
  }

  const documents: IngestedDocument[] = posts.map((p) =>
    buildPostDocument(p, options?.accountHandle, filename)
  );
  const summaryDoc = buildBatchSummaryDocument(posts, options?.accountHandle, filename, nowIso);
  if (summaryDoc) documents.push(summaryDoc);

  return { posts, documents };
}

const PROTECTED_CREATOR_SEGMENTS = new Set(['.vault', '.secrets', '.ssh', '.gnupg', '.aws']);

function resolveExportDir(settings: Record<string, unknown>, spaceDir: string): string {
  const custom = typeof settings.exportDir === 'string' ? settings.exportDir.trim() : '';
  if (!custom) {
    return path.join(spaceDir, 'inbox', 'creator-accounts');
  }
  const resolved =
    custom === '~'
      ? path.resolve(os.homedir())
      : custom.startsWith('~/') || custom.startsWith('~\\')
        ? path.resolve(os.homedir(), custom.slice(2))
        : path.resolve(custom);
  const segments = resolved.split(/[/\\]/).map((s) => s.toLowerCase());
  if (segments.some((s) => PROTECTED_CREATOR_SEGMENTS.has(s))) {
    throw new SecurityError('自媒体导出目录不可指向受保护的密钥目录（.vault / .secrets / .ssh）。');
  }
  return resolved;
}

export const creatorAccountsAdapter: ConnectorAdapter = {
  id: 'creator-accounts',

  async testConnection(
    settings: Record<string, unknown>,
    _secrets: Record<string, string>,
    context: { spaceDir: string }
  ): Promise<ConnectorTestResult> {
    const exportDir = resolveExportDir(settings, context.spaceDir);
    const useOpenCli = settings.useOpenCli === true;

    await fs.mkdir(exportDir, { recursive: true });
    const entries = await fs.readdir(exportDir, { withFileTypes: true });
    const exportFiles = entries.filter(
      (e) => e.isFile() && /\.(csv|json|md|txt)$/i.test(e.name) && !e.name.startsWith('.')
    );

    const openCli = useOpenCli ? await detectCreatorOpenCli() : { available: false };

    const cliText = useOpenCli
      ? openCli.available
        ? `本机 OpenCLI 已就绪（${openCli.version}）`
        : '本机未检测到 opencli，将自动使用导出目录兜底模式'
      : '导出目录模式已就绪';

    return {
      ok: true,
      summary: `${cliText}；监控目录 ${exportDir} 当前包含 ${exportFiles.length} 个可解析导出文件。`,
      details: {
        exportDir,
        exportFileCount: exportFiles.length,
        openCli
      }
    };
  },

  async sync(
    settings: Record<string, unknown>,
    _secrets: Record<string, string>,
    cursor: Record<string, unknown>,
    context: ConnectorSyncContext
  ): Promise<ConnectorSyncOutput> {
    const exportDir = resolveExportDir(settings, context.spaceDir);
    const accountHandle =
      typeof settings.accountHandle === 'string' && settings.accountHandle.trim()
        ? settings.accountHandle.trim()
        : undefined;
    const useOpenCli = settings.useOpenCli === true;

    await fs.mkdir(exportDir, { recursive: true });

    const prevFiles =
      context.mode === 'full' || !cursor.files || typeof cursor.files !== 'object'
        ? {}
        : { ...(cursor.files as Record<string, { mtimeMs: number; sha256: string }>) };
    const nextFiles: Record<string, { mtimeMs: number; sha256: string }> = { ...prevFiles };

    const documents: IngestedDocument[] = [];
    let fetchedCount = 0;

    // Track 1: Optional local OpenCLI runner (read-only, no shell interpolation)
    let openCliUsed = false;
    if (useOpenCli) {
      const cli = await detectCreatorOpenCli();
      if (cli.available && typeof settings.openCliArgs === 'string' && settings.openCliArgs.trim()) {
        const rawArgs = settings.openCliArgs.trim().split(/\s+/).filter(Boolean);
        // Guard against shell metacharacters
        const safeArgs = rawArgs.filter((a) => !/[;&|`$<>]/.test(a));
        if (safeArgs.length > 0) {
          try {
            const { stdout } = await execFileAsync('opencli', safeArgs, {
              timeout: 20_000,
              maxBuffer: 4 * 1024 * 1024,
              windowsHide: true
            });
            if (stdout.trim().startsWith('[') || stdout.trim().startsWith('{')) {
              const parsed = parseCreatorExportBuffer(
                'opencli-export.json',
                Buffer.from(stdout, 'utf-8'),
                { accountHandle, nowIso: context.now.toISOString() }
              );
              documents.push(...parsed.documents);
              fetchedCount += parsed.posts.length;
              openCliUsed = true;
            }
          } catch {
            // Graceful fallback to export folder
          }
        }
      }
    }

    // Track 2: Built-in Creator Studio CSV / JSON / MD export folder scanner
    const entries = await fs.readdir(exportDir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isSymbolicLink() || !entry.isFile() || entry.name.startsWith('.')) continue;
      if (entry.name.toLowerCase().endsWith('.vault.enc.json') || entry.name.toLowerCase() === 'vault.enc.json') continue;
      if (!/\.(csv|json|md|txt)$/i.test(entry.name)) continue;

      const fullPath = path.join(exportDir, entry.name);
      const stat = await fs.stat(fullPath);
      const mtimeMs = Math.floor(stat.mtimeMs);
      const prev = prevFiles[fullPath];
      if (context.mode === 'incremental' && prev && prev.mtimeMs === mtimeMs) {
        continue;
      }

      const buf = await fs.readFile(fullPath);
      const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
      if (context.mode === 'incremental' && prev && prev.sha256 === sha256) {
        nextFiles[fullPath] = { mtimeMs, sha256 };
        continue;
      }

      const parsed = parseCreatorExportBuffer(entry.name, buf, {
        accountHandle,
        nowIso: context.now.toISOString()
      });
      documents.push(...parsed.documents);
      fetchedCount += parsed.posts.length || parsed.documents.length;
      nextFiles[fullPath] = { mtimeMs, sha256 };
    }

    return {
      documents,
      nextCursor: { files: nextFiles, openCliUsed },
      fetchedCount,
      summary: `自媒体同步完成：解析 ${fetchedCount} 条作品/数据，生成 ${documents.length} 篇知识文档${openCliUsed ? '（含 OpenCLI）' : ''}`
    };
  }
};
