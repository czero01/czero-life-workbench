import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import { promisify } from 'node:util';
import type {
  ConnectorAdapter,
  ConnectorSyncContext,
  ConnectorSyncOutput,
  ConnectorTestResult,
  IngestedDocument
} from '../../core/connectors/types.js';
import { extractFeedUrlsFromTextOrOpml, parseXmlFeed, type ParsedFeed } from './xml-feed.js';

const execFileAsync = promisify(execFile);

export interface OpenCliDetection {
  available: boolean;
  version?: string;
}

export async function detectOpenCliBinary(): Promise<OpenCliDetection> {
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

function parseList(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.map((v) => String(v).trim()).filter(Boolean);
  }
  if (typeof value === 'string') {
    return value
      .split(/[\n,]/)
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return [];
}

function parseUrls(value: unknown): string[] {
  if (Array.isArray(value)) {
    const merged: string[] = [];
    const seen = new Set<string>();
    for (const item of value) {
      for (const u of extractFeedUrlsFromTextOrOpml(String(item))) {
        if (!seen.has(u)) {
          seen.add(u);
          merged.push(u);
        }
      }
    }
    return merged;
  }
  if (typeof value === 'string') {
    return extractFeedUrlsFromTextOrOpml(value);
  }
  return [];
}

export function buildPublicSearchFeedUrl(keyword: string): string {
  const q = encodeURIComponent(keyword.trim());
  return `https://news.google.com/rss/search?q=${q}&hl=zh-CN&gl=CN&ceid=CN:zh-Hans`;
}

export function computeRadarItemHash(link: string | undefined, title: string): string {
  const canonical = (link && link.trim().length > 0 ? link.trim() : title.trim())
    .toLowerCase()
    .replace(/#.*$/, '')
    .replace(/\/+$/, '');
  return crypto.createHash('sha256').update(canonical).digest('hex').slice(0, 24);
}

export function matchKeywords(
  keywords: string[],
  title: string,
  content: string,
  categories: string[]
): string[] {
  if (keywords.length === 0) return [];
  const haystack = `${title}\n${content}\n${categories.join(' ')}`.toLowerCase();
  const matched: string[] = [];
  for (const kw of keywords) {
    if (kw.trim().length > 0 && haystack.includes(kw.trim().toLowerCase())) {
      matched.push(kw.trim());
    }
  }
  return Array.from(new Set(matched));
}

async function fetchFeedXml(
  url: string,
  fetchFn: typeof fetch = globalThis.fetch
): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12_000);
  try {
    const res = await fetchFn(url, {
      method: 'GET',
      headers: {
        'User-Agent': 'C-Zero-LifeOS-Radar/2.0 (+local-readonly)',
        Accept: 'application/rss+xml, application/atom+xml, application/feed+json, application/xml, text/xml, application/json;q=0.8, */*;q=0.1'
      },
      signal: controller.signal
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} ${res.statusText}`);
    }
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

export async function syncIndustryRadar(
  settings: Record<string, unknown>,
  cursor: Record<string, unknown>,
  context: ConnectorSyncContext,
  fetchFn: typeof fetch = globalThis.fetch
): Promise<ConnectorSyncOutput> {
  const keywords = parseList(settings.keywords);
  const configuredUrls = parseUrls(settings.rssUrls);
  const enablePublicSearchFeeds = settings.enablePublicSearchFeeds === true;
  const matchMode = settings.matchMode === 'keywords-only' ? 'keywords-only' : 'all';
  const maxItemsPerFeed =
    Number.isFinite(Number(settings.maxItemsPerFeed)) && Number(settings.maxItemsPerFeed) > 0
      ? Math.min(Math.floor(Number(settings.maxItemsPerFeed)), 100)
      : 20;

  const feedUrls = [...configuredUrls];
  if (enablePublicSearchFeeds) {
    for (const kw of keywords.slice(0, 5)) {
      feedUrls.push(buildPublicSearchFeedUrl(kw));
    }
  }

  const prevSeen: Record<string, string> =
    context.mode === 'full' || !cursor.seenHashes || typeof cursor.seenHashes !== 'object'
      ? {}
      : { ...(cursor.seenHashes as Record<string, string>) };

  const nextSeen: Record<string, string> = { ...prevSeen };
  const documents: IngestedDocument[] = [];
  let fetchedCount = 0;
  let skippedDup = 0;
  let filteredNonMatch = 0;
  const failedFeeds: Array<{ url: string; error: string }> = [];

  for (const url of Array.from(new Set(feedUrls))) {
    let parsedFeed: ParsedFeed;
    try {
      const xml = await fetchFeedXml(url, fetchFn);
      parsedFeed = parseXmlFeed(xml, context.now.toISOString());
    } catch (err) {
      failedFeeds.push({
        url,
        error: err instanceof Error ? err.message : String(err)
      });
      continue;
    }

    const slice = parsedFeed.items.slice(0, maxItemsPerFeed);
    for (const item of slice) {
      fetchedCount += 1;
      const hash = computeRadarItemHash(item.link, item.title);
      if (nextSeen[hash]) {
        skippedDup += 1;
        continue;
      }

      const matched = matchKeywords(keywords, item.title, item.content, item.categories);
      if (matchMode === 'keywords-only' && keywords.length > 0 && matched.length === 0) {
        filteredNonMatch += 1;
        nextSeen[hash] = context.now.toISOString();
        continue;
      }

      const tags = new Set<string>(['radar', parsedFeed.format]);
      for (const kw of matched) tags.add(`kw:${kw}`);
      for (const cat of item.categories.slice(0, 6)) tags.add(cat);

      const contentBlocks = [
        `来源：${parsedFeed.feedTitle}`,
        item.link ? `原文链接：${item.link}` : '',
        matched.length > 0 ? `命中关键词：${matched.join('、')}` : '',
        '',
        item.content
      ].filter((line, idx) => idx === 3 || line.length > 0);

      documents.push({
        connectorId: 'industry-radar',
        sourceType: 'radar-article',
        externalId: `radar:${hash}`,
        title: item.title.slice(0, 280),
        content: contentBlocks.join('\n').trim(),
        author: item.author ?? parsedFeed.feedTitle,
        occurredAt: item.publishedAt,
        tags: Array.from(tags).slice(0, 24),
        sourceUrl: item.link,
        meta: {
          feedUrl: url,
          feedTitle: parsedFeed.feedTitle,
          feedFormat: parsedFeed.format,
          matchedKeywords: matched,
          categories: item.categories
        }
      });

      nextSeen[hash] = context.now.toISOString();
    }
  }

  // Cap cursor size to latest 2000 hashes
  const seenEntries = Object.entries(nextSeen);
  const prunedSeen =
    seenEntries.length > 2000
      ? Object.fromEntries(seenEntries.slice(-2000))
      : nextSeen;

  const failNotice = failedFeeds.length > 0 ? `，${failedFeeds.length} 个源访问失败` : '';
  return {
    documents,
    nextCursor: { seenHashes: prunedSeen, failedFeeds },
    fetchedCount,
    filteredNoise: filteredNonMatch,
    summary: `扫描 ${fetchedCount} 条资讯：新增 ${documents.length} 篇，去重跳过 ${skippedDup} 篇${failNotice}`
  };
}

export const industryRadarAdapter: ConnectorAdapter = {
  id: 'industry-radar',

  async testConnection(settings: Record<string, unknown>): Promise<ConnectorTestResult> {
    const keywords = parseList(settings.keywords);
    const targetedUrls = parseUrls(settings.testUrls);
    const rssUrls = targetedUrls.length > 0 ? targetedUrls : parseUrls(settings.rssUrls);
    const enablePublicSearchFeeds = settings.enablePublicSearchFeeds === true;
    const enableOpenCli = settings.enableOpenCli === true;

    const testUrls = [...rssUrls];
    if (targetedUrls.length === 0 && enablePublicSearchFeeds && keywords.length > 0) {
      testUrls.push(buildPublicSearchFeedUrl(keywords[0]));
    }

    const openCli = enableOpenCli ? await detectOpenCliBinary() : { available: false };

    if (testUrls.length === 0) {
      return {
        ok: false,
        summary: '请至少填写一个 RSS / Atom / JSON Feed 订阅链接，或添加关键词并开启公开新闻流',
        hint: '例如 https://www.ruanyifeng.com/blog/atom.xml 或 https://sspai.com/feed'
      };
    }

    const okFeeds: Array<{ url: string; title: string; items: number; format: string }> = [];
    const errors: Array<{ url: string; error: string }> = [];

    for (const url of testUrls.slice(0, 5)) {
      try {
        const xml = await fetchFeedXml(url);
        const parsed = parseXmlFeed(xml);
        okFeeds.push({
          url,
          title: parsed.feedTitle,
          items: parsed.items.length,
          format: parsed.format
        });
      } catch (err) {
        errors.push({
          url,
          error: err instanceof Error ? err.message : String(err)
        });
      }
    }

    if (okFeeds.length === 0) {
      return {
        ok: false,
        summary: `所有订阅源均无法解析（${errors[0]?.error ?? '网络错误'}）`,
        hint: '请检查 RSS/Atom 地址是否可访问，或先改用国内可直连的 RSS 源测试。',
        details: { errors, openCli }
      };
    }

    const totalItems = okFeeds.reduce((acc, f) => acc + f.items, 0);
    return {
      ok: true,
      summary: `雷达联通成功！已验证 ${okFeeds.length}/${Math.min(testUrls.length, 5)} 个订阅源，共预览到 ${totalItems} 条最新资讯${openCli.available ? '（本机 OpenCLI 可用）' : ''}。`,
      details: { okFeeds, errors, keywords, openCli }
    };
  },

  async sync(
    settings: Record<string, unknown>,
    _secrets: Record<string, string>,
    cursor: Record<string, unknown>,
    context: ConnectorSyncContext
  ): Promise<ConnectorSyncOutput> {
    return syncIndustryRadar(settings, cursor, context);
  }
};

export * from './xml-feed.js';
