import {
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  FileUp,
  Plus,
  RefreshCw,
  Rss,
  ShieldCheck,
  Sparkles,
  Tag,
  Trash2,
  X
} from 'lucide-react';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  copyTextToClipboard,
  deleteConnectorConfig,
  saveConnectorConfig,
  syncConnector,
  testConnector
} from '../hooks/useV2Api.js';
import type { ConnectorSummary, ConnectorTestResponse, KbStats } from '../types/v2.js';
import { SourceIcon } from './SourceIcon.js';

export interface IndustryRadarManagerProps {
  connector: ConnectorSummary;
  initialEntryId?: string | null;
  enabled: boolean;
  intervalMinutes: number;
  schedule: React.ReactNode;
  saving: boolean;
  setSaving: (busy: boolean) => void;
  onClose: () => void;
  onSaved?: (connector?: ConnectorSummary, kbStats?: KbStats) => void;
}

interface RadarPreset {
  id: 'cn-tech' | 'global-ai' | 'indie-maker' | 'finance-macro';
  name: string;
  badge?: string;
  hint: string;
  feeds: Array<{ name: string; url: string }>;
  keywords: string[];
}

export const RADAR_PRESETS: readonly RadarPreset[] = [
  {
    id: 'cn-tech',
    name: '中文科技与效率媒体',
    badge: '推荐',
    hint: '阮一峰博客、少数派、爱范儿',
    feeds: [
      { name: '阮一峰的网络日志', url: 'https://www.ruanyifeng.com/blog/atom.xml' },
      { name: '少数派', url: 'https://sspai.com/feed' },
      { name: '爱范儿', url: 'https://www.ifanr.com/feed' }
    ],
    keywords: ['AI Agent', '效率工具', '独立开发']
  },
  {
    id: 'global-ai',
    name: '海外 AI 与开发者动态',
    hint: 'Hacker News、OpenAI News',
    feeds: [
      { name: 'Hacker News 首页', url: 'https://hnrss.org/frontpage' },
      { name: 'OpenAI News', url: 'https://openai.com/news/rss.xml' }
    ],
    keywords: ['AI', 'Agent', 'MCP', 'LLM']
  },
  {
    id: 'indie-maker',
    name: '独立开发与创作者增长',
    hint: '阮一峰博客、少数派、Show HN',
    feeds: [
      { name: '阮一峰的网络日志', url: 'https://www.ruanyifeng.com/blog/atom.xml' },
      { name: '少数派', url: 'https://sspai.com/feed' },
      { name: 'Hacker News · Show HN', url: 'https://hnrss.org/newest?q=Show+HN' }
    ],
    keywords: ['独立开发', 'SaaS', '出海', 'Show HN']
  },
  {
    id: 'finance-macro',
    name: '商业科技与创投洞察',
    hint: '36 氪、虎嗅',
    feeds: [
      { name: '36 氪', url: 'https://36kr.com/feed' },
      { name: '虎嗅网', url: 'https://www.huxiu.com/rss/0.xml' }
    ],
    keywords: ['科技产业', '创投', '商业模式']
  }
];

const KNOWN_FEED_NAMES: Record<string, string> = Object.fromEntries(
  RADAR_PRESETS.flatMap((preset) => preset.feeds.map((f) => [f.url.toLowerCase(), f.name]))
);

const QUICK_KEYWORD_SUGGESTIONS = [
  'AI Agent',
  'MCP',
  '大模型',
  '独立开发',
  'SaaS',
  '出海',
  '开源',
  '个人知识库'
];

const SUPPORTED_FORMATS: ReadonlyArray<{ name: string; detail: string }> = [
  { name: 'RSS 2.0 / 1.0', detail: '.xml · /feed · /rss' },
  { name: 'Atom 1.0', detail: '/atom.xml · 博客与仓库动态' },
  { name: 'JSON Feed 1.1', detail: '/feed.json · 现代站点源' },
  { name: 'OPML 批量导入', detail: 'Follow / Feedly / Inoreader 导出文件' },
  { name: '关键词公开新闻流', detail: '只填关键词自动聚合新闻 RSS' },
  { name: 'RSSHub / 专栏', detail: '任意公开 RSSHub / Substack / GitHub Releases' }
];

type RadarView = 'list' | 'add' | 'preset' | 'custom-rss' | 'keywords';

function decodeXmlAttrEntities(value: string): string {
  return value
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'");
}

export function parseFeedUrlsInput(raw: unknown): string[] {
  const text = Array.isArray(raw)
    ? raw.map((item) => String(item)).join('\n')
    : typeof raw === 'string'
      ? raw
      : '';
  if (!text.trim()) return [];

  const urls: string[] = [];
  const seen = new Set<string>();
  const push = (candidate: string) => {
    const cleaned = decodeXmlAttrEntities(candidate).trim();
    if (!/^https?:\/\/\S+$/i.test(cleaned)) return;
    const key = cleaned.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      urls.push(cleaned);
    }
  };

  if (/<opml\b/i.test(text) || /\bxmlUrl\s*=/i.test(text)) {
    const regex = /\bxmlUrl\s*=\s*(?:"([^"]+)"|'([^']+)')/gi;
    let match: RegExpExecArray | null;
    while ((match = regex.exec(text)) !== null) {
      push(match[1] ?? match[2] ?? '');
    }
  }

  for (const line of text.split(/[\r\n]+/)) {
    const cleaned = line.trim().replace(/^[-*•\d.)\s]+/, '').trim();
    if (/^https?:\/\/\S+$/i.test(cleaned)) {
      push(cleaned);
    }
  }

  return urls;
}

function parseKeywordsList(raw: unknown): string[] {
  const items = Array.isArray(raw)
    ? raw.map((v) => String(v).trim())
    : typeof raw === 'string'
      ? raw.split(/[,，\n]/).map((s) => s.trim())
      : [];
  return Array.from(new Set(items.filter(Boolean)));
}

function getFeedDisplayLabel(url: string): string {
  const known = KNOWN_FEED_NAMES[url.toLowerCase()];
  if (known) return known;
  try {
    const u = new URL(url);
    return u.hostname.replace(/^www\./i, '');
  } catch {
    return url;
  }
}

function guessFeedFormatBadge(url: string): string {
  const lower = url.toLowerCase();
  if (lower.includes('.json') || lower.includes('format=json')) return 'JSON Feed';
  if (lower.includes('atom')) return 'Atom';
  return 'RSS';
}

export function buildRadarAgentImportPrompt(params: {
  feeds: string[];
  keywords: string[];
  enablePublicSearchFeeds: boolean;
  matchMode: 'all' | 'keywords-only';
}): string {
  const { feeds, keywords, enablePublicSearchFeeds, matchMode } = params;
  const existingFeedsBlock =
    feeds.length > 0
      ? feeds.map((u) => `- ${u}`).join('\n')
      : '（当前暂无已订阅的 RSS / Atom / JSON Feed 链接）';
  const existingKwBlock = keywords.length > 0 ? keywords.join('、') : '（暂无）';

  return [
    '请帮我为 C-Zero LifeOS 工作台的「资讯订阅（industry-radar）」查找并批量添加高质量的公开订阅源。',
    '',
    '【我的当前配置（新增时请保留并合并，不要覆盖原有订阅）】',
    `已有订阅源（${feeds.length} 个）：`,
    existingFeedsBlock,
    `已有关键词：${existingKwBlock}`,
    `关键词公开新闻流：${enablePublicSearchFeeds ? '已开启' : '未开启'}；过滤策略：${matchMode === 'keywords-only' ? '仅入库命中关键词' : '全部入库并打标'}`,
    '',
    '【我想追踪的方向 / 网站（你可以先直接按我接下来的补充来找，若未补充请先问我 1 句想看哪些领域或网站）】',
    '- 在这里补充你想看的行业、博客、公众号（RSSHub）、YouTube 频道、Substack 或 GitHub 仓库：',
    '',
    '【执行要求】',
    '1. 仅推荐真实可达、免登录的公开订阅链接，支持格式：RSS 2.0/1.0（.xml / /feed / /rss）、Atom 1.0（/atom.xml）、JSON Feed 1.1（/feed.json）或公开 RSSHub 链接。',
    '2. 如果已连接 `czero-workbench` MCP，请将新找到的链接与上述已有订阅源去重合并后，直接调用：',
    '   - `connector_configure({ connectorId: "industry-radar", enabled: true, settings: { rssUrls: "<合并后的每行一条链接>", keywords: [...], matchMode: "' +
      matchMode +
      '", enablePublicSearchFeeds: ' +
      String(enablePublicSearchFeeds) +
      ' }, testAfterSave: true })`',
    '   - 验证通过后再调用 `connector_sync({ connectorId: "industry-radar", mode: "incremental" })` 完成入库。',
    '3. 如果当前环境未挂载 MCP，请直接输出“每行一条可用 URL”的清单，方便我一键粘贴到工作台的「手动添加订阅源」输入框。'
  ].join('\n');
}

function getIntervalSummaryLabel(intervalMinutes: number, enabled: boolean): string {
  if (!enabled || intervalMinutes === 0) return '仅手动同步';
  if (intervalMinutes < 60) return `每 ${intervalMinutes} 分钟`;
  if (intervalMinutes === 1440) return '每天一次';
  const hours = Math.round(intervalMinutes / 60);
  return `每 ${hours} 小时`;
}

export const IndustryRadarManager: React.FC<IndustryRadarManagerProps> = ({
  connector,
  initialEntryId,
  enabled,
  intervalMinutes,
  schedule,
  saving,
  setSaving,
  onClose,
  onSaved
}) => {
  const [feeds, setFeeds] = useState<string[]>([]);
  const [keywords, setKeywords] = useState<string[]>([]);
  const [enablePublicSearchFeeds, setEnablePublicSearchFeeds] = useState(false);
  const [matchMode, setMatchMode] = useState<'all' | 'keywords-only'>('all');
  const [enableOpenCli, setEnableOpenCli] = useState(false);
  const [maxItemsPerFeed, setMaxItemsPerFeed] = useState(20);

  const [view, setView] = useState<RadarView>('list');
  const [selectedPresetId, setSelectedPresetId] = useState<RadarPreset['id']>('cn-tech');
  const [presetCheckedUrls, setPresetCheckedUrls] = useState<string[]>([]);
  const [presetCheckedKeywords, setPresetCheckedKeywords] = useState<string[]>([]);

  const [customUrlText, setCustomUrlText] = useState('');
  const [customKwDraft, setCustomKwDraft] = useState('');
  const [customNewKeywords, setCustomNewKeywords] = useState<string[]>([]);
  const [opmlImportInfo, setOpmlImportInfo] = useState<string | null>(null);

  const [kwEditList, setKwEditList] = useState<string[]>([]);
  const [kwEditDraft, setKwEditDraft] = useState('');
  const [kwEditPublicNews, setKwEditPublicNews] = useState(true);
  const [kwEditMatchMode, setKwEditMatchMode] = useState<'all' | 'keywords-only'>('all');

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<ConnectorTestResponse | null>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const [savedOptionsSnapshot, setSavedOptionsSnapshot] = useState('');

  const opmlInputRef = useRef<HTMLInputElement | null>(null);
  const initSessionRef = useRef<string | null>(null);

  useEffect(() => {
    const key = `${connector.id}::${initialEntryId ?? ''}`;
    if (initSessionRef.current === key) return;
    initSessionRef.current = key;

    const s = connector.settings ?? {};
    const parsedFeeds = connector.configured ? parseFeedUrlsInput(s.rssUrls) : [];
    const parsedKeywords = connector.configured ? parseKeywordsList(s.keywords) : [];
    const parsedPublicNews = connector.configured ? s.enablePublicSearchFeeds === true : false;
    const parsedMatchMode: 'all' | 'keywords-only' =
      s.matchMode === 'keywords-only' ? 'keywords-only' : 'all';
    const parsedOpenCli = s.enableOpenCli === true;
    const parsedMax =
      Number.isFinite(Number(s.maxItemsPerFeed)) && Number(s.maxItemsPerFeed) > 0
        ? Math.floor(Number(s.maxItemsPerFeed))
        : 20;

    setFeeds(parsedFeeds);
    setKeywords(parsedKeywords);
    setEnablePublicSearchFeeds(parsedPublicNews);
    setMatchMode(parsedMatchMode);
    setEnableOpenCli(parsedOpenCli);
    setMaxItemsPerFeed(parsedMax);
    setSavedOptionsSnapshot(
      JSON.stringify({
        enabled: connector.configured ? connector.enabled : true,
        intervalMinutes: connector.configured
          ? connector.intervalMinutes
          : connector.manifest.defaultIntervalMinutes,
        matchMode: parsedMatchMode,
        enableOpenCli: parsedOpenCli,
        maxItemsPerFeed: parsedMax
      })
    );
    setNotice(null);
    setErrorMsg(null);
    setTestResult(null);
    setSettingsOpen(false);
    setCopyState('idle');

    // Deep-link from "更多" sub-entry chips
    const presetMatch = RADAR_PRESETS.find((p) => p.id === initialEntryId);
    if (presetMatch) {
      const existingLower = new Set(parsedFeeds.map((u) => u.toLowerCase()));
      const newUrls = presetMatch.feeds
        .map((f) => f.url)
        .filter((u) => !existingLower.has(u.toLowerCase()));
      setSelectedPresetId(presetMatch.id);
      setPresetCheckedUrls(
        newUrls.length > 0 ? newUrls : presetMatch.feeds.map((f) => f.url)
      );
      setPresetCheckedKeywords([...presetMatch.keywords]);
      setView('preset');
    } else if (initialEntryId === 'custom-rss') {
      setCustomUrlText('');
      setCustomKwDraft('');
      setCustomNewKeywords([]);
      setOpmlImportInfo(null);
      setView('custom-rss');
    } else if (initialEntryId === 'keyword-news') {
      setKwEditList(parsedKeywords);
      setKwEditDraft('');
      setKwEditPublicNews(true);
      setKwEditMatchMode(parsedMatchMode);
      setView('keywords');
    } else {
      setView('list');
    }
  }, [connector, initialEntryId]);

  useEffect(() => {
    if (copyState === 'idle') return;
    const timer = window.setTimeout(() => setCopyState('idle'), 2600);
    return () => window.clearTimeout(timer);
  }, [copyState]);

  const feedLowerSet = useMemo(() => new Set(feeds.map((u) => u.toLowerCase())), [feeds]);
  const hasAnySubscription =
    feeds.length > 0 || (enablePublicSearchFeeds && keywords.length > 0);

  const currentOptionsSnapshot = JSON.stringify({
    enabled,
    intervalMinutes,
    matchMode,
    enableOpenCli,
    maxItemsPerFeed
  });
  const optionsDirty =
    hasAnySubscription && savedOptionsSnapshot !== '' && currentOptionsSnapshot !== savedOptionsSnapshot;

  const activePreset = useMemo(
    () => RADAR_PRESETS.find((p) => p.id === selectedPresetId) ?? RADAR_PRESETS[0],
    [selectedPresetId]
  );

  const parsedCustomUrls = useMemo(() => parseFeedUrlsInput(customUrlText), [customUrlText]);
  const newCustomUrls = useMemo(
    () => parsedCustomUrls.filter((u) => !feedLowerSet.has(u.toLowerCase())),
    [parsedCustomUrls, feedLowerSet]
  );

  const agentPrompt = useMemo(
    () =>
      buildRadarAgentImportPrompt({
        feeds,
        keywords,
        enablePublicSearchFeeds,
        matchMode
      }),
    [feeds, keywords, enablePublicSearchFeeds, matchMode]
  );

  const buildSettingsPayload = (override?: {
    feeds?: string[];
    keywords?: string[];
    enablePublicSearchFeeds?: boolean;
    matchMode?: 'all' | 'keywords-only';
    enableOpenCli?: boolean;
    maxItemsPerFeed?: number;
  }): Record<string, unknown> => {
    const nextFeeds = override?.feeds ?? feeds;
    const nextKeywords = override?.keywords ?? keywords;
    return {
      rssUrls: nextFeeds.join('\n'),
      keywords: nextKeywords,
      enablePublicSearchFeeds: override?.enablePublicSearchFeeds ?? enablePublicSearchFeeds,
      matchMode: override?.matchMode ?? matchMode,
      enableOpenCli: override?.enableOpenCli ?? enableOpenCli,
      maxItemsPerFeed: override?.maxItemsPerFeed ?? maxItemsPerFeed
    };
  };

  const handleCopyAgentPrompt = async () => {
    const ok = await copyTextToClipboard(agentPrompt);
    setCopyState(ok ? 'copied' : 'failed');
  };

  const openAddChooser = () => {
    setErrorMsg(null);
    setTestResult(null);
    setNotice(null);
    setView('add');
  };

  const openPresetConfirm = (preset: RadarPreset) => {
    const newUrls = preset.feeds
      .map((f) => f.url)
      .filter((u) => !feedLowerSet.has(u.toLowerCase()));
    setSelectedPresetId(preset.id);
    setPresetCheckedUrls(newUrls.length > 0 ? newUrls : preset.feeds.map((f) => f.url));
    setPresetCheckedKeywords([...preset.keywords]);
    setErrorMsg(null);
    setTestResult(null);
    setView('preset');
  };

  const openCustomRssForm = () => {
    setCustomUrlText('');
    setCustomKwDraft('');
    setCustomNewKeywords([]);
    setOpmlImportInfo(null);
    setErrorMsg(null);
    setTestResult(null);
    setView('custom-rss');
  };

  const openKeywordsForm = (defaultEnablePublicNews?: boolean) => {
    setKwEditList([...keywords]);
    setKwEditDraft('');
    setKwEditPublicNews(
      defaultEnablePublicNews !== undefined
        ? defaultEnablePublicNews
        : enablePublicSearchFeeds || feeds.length === 0
    );
    setKwEditMatchMode(matchMode);
    setErrorMsg(null);
    setTestResult(null);
    setView('keywords');
  };

  const persistRadarState = async (
    nextState: {
      feeds: string[];
      keywords: string[];
      enablePublicSearchFeeds: boolean;
      matchMode: 'all' | 'keywords-only';
      enableOpenCli?: boolean;
      maxItemsPerFeed?: number;
    },
    opts: {
      runSync?: boolean;
      testUrls?: string[];
      successText: string;
      returnToList?: boolean;
    }
  ) => {
    setSaving(true);
    setErrorMsg(null);
    setTestResult(null);
    try {
      const nextOpenCli = nextState.enableOpenCli ?? enableOpenCli;
      const nextMax = nextState.maxItemsPerFeed ?? maxItemsPerFeed;
      const payloadSettings = buildSettingsPayload({
        feeds: nextState.feeds,
        keywords: nextState.keywords,
        enablePublicSearchFeeds: nextState.enablePublicSearchFeeds,
        matchMode: nextState.matchMode,
        enableOpenCli: nextOpenCli,
        maxItemsPerFeed: nextMax
      });

      if (opts.runSync) {
        const testPayloadSettings =
          opts.testUrls && opts.testUrls.length > 0
            ? { ...payloadSettings, testUrls: opts.testUrls }
            : payloadSettings;
        const checked = await testConnector(connector.id, { settings: testPayloadSettings });
        setTestResult(checked);
        if (!checked.ok) return;
      }

      const emptyAfter =
        nextState.feeds.length === 0 &&
        (!nextState.enablePublicSearchFeeds || nextState.keywords.length === 0);

      if (emptyAfter) {
        await deleteConnectorConfig(connector.id);
        setFeeds([]);
        setKeywords(nextState.keywords);
        setEnablePublicSearchFeeds(false);
        setMatchMode(nextState.matchMode);
        setNotice({ ok: true, text: opts.successText });
        onSaved?.();
        if (opts.returnToList) setView('list');
        return;
      }

      const saved = await saveConnectorConfig(connector.id, {
        settings: payloadSettings,
        enabled,
        intervalMinutes
      });

      setFeeds(nextState.feeds);
      setKeywords(nextState.keywords);
      setEnablePublicSearchFeeds(nextState.enablePublicSearchFeeds);
      setMatchMode(nextState.matchMode);
      setEnableOpenCli(nextOpenCli);
      setMaxItemsPerFeed(nextMax);
      setSavedOptionsSnapshot(
        JSON.stringify({
          enabled,
          intervalMinutes,
          matchMode: nextState.matchMode,
          enableOpenCli: nextOpenCli,
          maxItemsPerFeed: nextMax
        })
      );

      if (opts.runSync) {
        const synced = await syncConnector(connector.id, 'incremental');
        onSaved?.(synced.connector ?? saved.connector, synced.kbStats);
        setNotice({
          ok: synced.ok,
          text: synced.ok
            ? `${opts.successText}（新增 ${synced.stats.added} 篇，更新 ${synced.stats.updated} 篇）`
            : synced.summary
        });
      } else {
        onSaved?.(saved.connector);
        setNotice({ ok: true, text: opts.successText });
      }

      if (opts.returnToList) {
        setView('list');
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleRemoveFeed = async (urlToRemove: string) => {
    const remaining = feeds.filter((u) => u !== urlToRemove);
    await persistRadarState(
      {
        feeds: remaining,
        keywords,
        enablePublicSearchFeeds,
        matchMode
      },
      {
        runSync: false,
        successText: `已移除订阅源：${getFeedDisplayLabel(urlToRemove)}`
      }
    );
  };

  const handleRemoveKeyword = async (kwToRemove: string) => {
    const remainingKw = keywords.filter((k) => k !== kwToRemove);
    const nextPublicNews = remainingKw.length === 0 ? false : enablePublicSearchFeeds;
    await persistRadarState(
      {
        feeds,
        keywords: remainingKw,
        enablePublicSearchFeeds: nextPublicNews,
        matchMode
      },
      {
        runSync: false,
        successText: `已移除关键词「${kwToRemove}」`
      }
    );
  };

  const handleSaveListOptions = async () => {
    await persistRadarState(
      {
        feeds,
        keywords,
        enablePublicSearchFeeds,
        matchMode
      },
      {
        runSync: false,
        successText: '订阅同步与过滤设置已保存'
      }
    );
  };

  const handleSyncNow = async () => {
    if (!hasAnySubscription) return;
    setSaving(true);
    setErrorMsg(null);
    setNotice(null);
    try {
      let savedConnector: ConnectorSummary | undefined;
      if (optionsDirty) {
        const saved = await saveConnectorConfig(connector.id, {
          settings: buildSettingsPayload(),
          enabled,
          intervalMinutes
        });
        savedConnector = saved.connector;
        setSavedOptionsSnapshot(currentOptionsSnapshot);
      }
      const synced = await syncConnector(connector.id, 'incremental');
      setNotice({
        ok: synced.ok,
        text: synced.ok
          ? `同步完成，新增 ${synced.stats.added} 篇，更新 ${synced.stats.updated} 篇`
          : synced.summary
      });
      onSaved?.(synced.connector ?? savedConnector, synced.kbStats);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleApplyPreset = async (runSync: boolean) => {
    const mergedFeeds = Array.from(
      new Set([
        ...feeds,
        ...presetCheckedUrls.filter((u) => !feedLowerSet.has(u.toLowerCase()))
      ])
    );
    const addedCount = mergedFeeds.length - feeds.length;
    const mergedKeywords = Array.from(new Set([...keywords, ...presetCheckedKeywords]));
    if (mergedFeeds.length === 0) {
      setErrorMsg('请至少勾选一个订阅源');
      return;
    }
    const newlyAddedUrls = presetCheckedUrls.filter((u) => !feedLowerSet.has(u.toLowerCase()));
    await persistRadarState(
      {
        feeds: mergedFeeds,
        keywords: mergedKeywords,
        enablePublicSearchFeeds,
        matchMode
      },
      {
        runSync,
        testUrls: newlyAddedUrls.length > 0 ? newlyAddedUrls : presetCheckedUrls,
        successText:
          addedCount > 0
            ? `已添加「${activePreset.name}」的 ${addedCount} 个新订阅源`
            : `已更新「${activePreset.name}」预设配置`,
        returnToList: true
      }
    );
  };

  const handleImportOpmlFile = async (file: File) => {
    try {
      const text = await file.text();
      const extracted = parseFeedUrlsInput(text);
      if (extracted.length === 0) {
        setErrorMsg(`未在「${file.name}」中识别到有效的 RSS / Atom / OPML 订阅链接`);
        return;
      }
      setErrorMsg(null);
      const existingInBox = parseFeedUrlsInput(customUrlText);
      const merged = Array.from(new Set([...existingInBox, ...extracted]));
      setCustomUrlText(merged.join('\n'));
      setOpmlImportInfo(`已从 ${file.name} 提取 ${extracted.length} 条订阅链接`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : `读取文件失败：${file.name}`);
    }
  };

  const commitCustomKwDraft = (): string[] => {
    const additions = parseKeywordsList(customKwDraft);
    if (additions.length === 0) return customNewKeywords;
    const next = Array.from(new Set([...customNewKeywords, ...additions]));
    setCustomNewKeywords(next);
    setCustomKwDraft('');
    return next;
  };

  const handleTestCustomUrls = async () => {
    if (parsedCustomUrls.length === 0) {
      setErrorMsg('请先粘贴至少一条以 http:// 或 https:// 开头的订阅链接，或导入 OPML 文件');
      return;
    }
    setTesting(true);
    setErrorMsg(null);
    setTestResult(null);
    try {
      const result = await testConnector(connector.id, {
        settings: {
          ...buildSettingsPayload(),
          testUrls: parsedCustomUrls
        }
      });
      setTestResult(result);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setTesting(false);
    }
  };

  const handleSaveCustomRss = async (runSync: boolean) => {
    const pendingKeywords = commitCustomKwDraft();
    if (parsedCustomUrls.length === 0) {
      setErrorMsg('请先粘贴至少一条有效的 RSS / Atom / JSON Feed 链接，或导入 OPML 文件');
      return;
    }
    const mergedFeeds = Array.from(
      new Set([...feeds, ...newCustomUrls])
    );
    const mergedKeywords = Array.from(new Set([...keywords, ...pendingKeywords]));
    await persistRadarState(
      {
        feeds: mergedFeeds,
        keywords: mergedKeywords,
        enablePublicSearchFeeds,
        matchMode
      },
      {
        runSync,
        testUrls: newCustomUrls.length > 0 ? newCustomUrls : parsedCustomUrls,
        successText:
          newCustomUrls.length > 0
            ? `已手动添加 ${newCustomUrls.length} 个订阅源`
            : '已更新自定义订阅源配置',
        returnToList: true
      }
    );
  };

  const commitKwEditDraft = (): string[] => {
    const additions = parseKeywordsList(kwEditDraft);
    if (additions.length === 0) return kwEditList;
    const next = Array.from(new Set([...kwEditList, ...additions]));
    setKwEditList(next);
    setKwEditDraft('');
    return next;
  };

  const handleSaveKeywords = async (runSync: boolean) => {
    const nextKeywords = commitKwEditDraft();
    if (kwEditPublicNews && nextKeywords.length === 0) {
      setErrorMsg('开启关键词公开新闻流时，请至少添加 1 个关键词');
      return;
    }
    await persistRadarState(
      {
        feeds,
        keywords: nextKeywords,
        enablePublicSearchFeeds: kwEditPublicNews,
        matchMode: kwEditMatchMode
      },
      {
        runSync: runSync && (feeds.length > 0 || (kwEditPublicNews && nextKeywords.length > 0)),
        successText:
          nextKeywords.length > 0
            ? `已保存 ${nextKeywords.length} 个追踪关键词`
            : '已清空追踪关键词',
        returnToList: true
      }
    );
  };

  const renderAgentPromptBox = (compact = false) => (
    <div className={`cz-radar-agent-box${compact ? ' is-compact' : ''}`}>
      <div className="cz-radar-agent-head">
        <div className="cz-radar-agent-copy">
          <strong>
            <Sparkles size={13} aria-hidden="true" /> 让本地 AI Agent 帮你找源并导入
          </strong>
          <p>
            复制提示词粘贴到 Antigravity / Codex / Claude Code / Cursor，自动查可用订阅链接并通过 MCP 一键写入。
          </p>
        </div>
        <button
          type="button"
          className="cz-btn cz-btn-compact"
          disabled={saving || testing}
          onClick={() => void handleCopyAgentPrompt()}
        >
          {copyState === 'copied' ? (
            <>
              <Check size={13} aria-hidden="true" />
              <span>已复制提示词</span>
            </>
          ) : (
            <>
              <Copy size={13} aria-hidden="true" />
              <span>复制 Agent 帮添提示词</span>
            </>
          )}
        </button>
      </div>
      {copyState === 'failed' && (
        <p className="cz-radar-copy-warn" role="alert">
          自动复制受限，请展开下方提示词手动复制。
        </p>
      )}
      {!compact && (
        <details className="cz-radar-prompt-details">
          <summary>预览提示词内容</summary>
          <pre className="cz-radar-prompt-pre">{agentPrompt}</pre>
        </details>
      )}
    </div>
  );

  return (
    <>
      {/* Header */}
      <div className="cz-wizard-head cz-wizard-head-clean">
        <div className="cz-wizard-head-left">
          <SourceIcon id={connector.manifest.id} />
          <div className="cz-wizard-head-text">
            {view === 'list' && (
              <>
                <div className="cz-wizard-kicker-row">
                  <span className="cz-wizard-kicker">资讯订阅</span>
                </div>
                <h2 className="cz-wizard-title">已订阅资讯</h2>
              </>
            )}
            {view === 'add' && (
              <>
                <div className="cz-wizard-kicker-row">
                  <button
                    type="button"
                    className="cz-wizard-switch-link"
                    disabled={saving || testing}
                    onClick={() => {
                      setErrorMsg(null);
                      setView('list');
                    }}
                  >
                    ← 返回已订阅列表
                  </button>
                </div>
                <h2 className="cz-wizard-title">新增资讯订阅</h2>
                <p className="cz-wizard-intro">
                  选择一键预设叠加订阅，或手动添加自定义 RSS / OPML 与关键词追踪。
                </p>
              </>
            )}
            {view === 'preset' && (
              <>
                <div className="cz-wizard-kicker-row">
                  <span className="cz-wizard-kicker">一键预设</span>
                  <button
                    type="button"
                    className="cz-wizard-switch-link"
                    disabled={saving || testing}
                    onClick={openAddChooser}
                  >
                    切换
                  </button>
                  <button
                    type="button"
                    className="cz-wizard-switch-link"
                    disabled={saving || testing}
                    onClick={() => setView('list')}
                  >
                    返回列表
                  </button>
                </div>
                <h2 className="cz-wizard-title">{activePreset.name}</h2>
              </>
            )}
            {view === 'custom-rss' && (
              <>
                <div className="cz-wizard-kicker-row">
                  <span className="cz-wizard-kicker">自定义订阅</span>
                  <button
                    type="button"
                    className="cz-wizard-switch-link"
                    disabled={saving || testing}
                    onClick={openAddChooser}
                  >
                    切换
                  </button>
                  <button
                    type="button"
                    className="cz-wizard-switch-link"
                    disabled={saving || testing}
                    onClick={() => setView('list')}
                  >
                    返回列表
                  </button>
                </div>
                <h2 className="cz-wizard-title">手动添加订阅源</h2>
              </>
            )}
            {view === 'keywords' && (
              <>
                <div className="cz-wizard-kicker-row">
                  <span className="cz-wizard-kicker">自定义订阅</span>
                  <button
                    type="button"
                    className="cz-wizard-switch-link"
                    disabled={saving || testing}
                    onClick={openAddChooser}
                  >
                    切换
                  </button>
                  <button
                    type="button"
                    className="cz-wizard-switch-link"
                    disabled={saving || testing}
                    onClick={() => setView('list')}
                  >
                    返回列表
                  </button>
                </div>
                <h2 className="cz-wizard-title">关键词公开新闻追踪</h2>
              </>
            )}
          </div>
        </div>

        <div className="cz-wizard-head-right">
          <button
            type="button"
            className="cz-wizard-close-btn"
            aria-label="关闭"
            disabled={saving || testing}
            onClick={onClose}
          >
            <X size={16} aria-hidden="true" />
            <span>关闭</span>
          </button>
        </div>
      </div>

      {/* Body */}
      <div className="cz-wizard-body">
        {errorMsg && (
          <div className="cz-card-error" role="alert">
            {errorMsg}
          </div>
        )}

        {/* View 1: Existing Subscriptions Manager */}
        {view === 'list' && (
          <div className="cz-radar-list-view">
            {notice && (
              <div
                role="status"
                className={`cz-wizard-result-banner ${notice.ok ? 'is-ok' : 'is-error'}`}
              >
                <strong>{notice.text}</strong>
              </div>
            )}

            <section className="cz-radar-panel" aria-label="已有资讯订阅">
              <div className="cz-radar-panel-head">
                <div className="cz-radar-panel-title-wrap">
                  <span className="cz-radar-panel-title">
                    {feeds.length > 0
                      ? `已订阅 ${feeds.length} 个资讯源`
                      : enablePublicSearchFeeds && keywords.length > 0
                        ? `已开启关键词追踪（${keywords.length} 个）`
                        : '当前暂无订阅'}
                  </span>
                  {feeds.length > 0 && keywords.length > 0 && (
                    <span className="cz-local-folders-multi">
                      {keywords.length} 个关键词
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  className="cz-btn cz-btn-compact is-primary"
                  disabled={saving || testing}
                  onClick={openAddChooser}
                >
                  <Plus size={14} aria-hidden="true" />
                  <span>新增订阅</span>
                </button>
              </div>

              {feeds.length > 0 ? (
                <div className="cz-radar-feed-list">
                  {feeds.map((url) => {
                    const label = getFeedDisplayLabel(url);
                    const fmt = guessFeedFormatBadge(url);
                    return (
                      <div key={url} className="cz-radar-feed-row">
                        <div className="cz-radar-feed-main">
                          <div className="cz-radar-feed-top">
                            <span className="cz-radar-fmt-tag">{fmt}</span>
                            <strong className="cz-radar-feed-name">{label}</strong>
                          </div>
                          <span className="cz-radar-feed-url cz-mono-num" title={url}>
                            {url}
                          </span>
                        </div>
                        <button
                          type="button"
                          className="cz-btn cz-btn-compact cz-btn-ghost cz-email-remove-btn"
                          aria-label={`移除 ${url}`}
                          disabled={saving}
                          onClick={() => void handleRemoveFeed(url)}
                        >
                          <Trash2 size={13} aria-hidden="true" />
                          <span>移除</span>
                        </button>
                      </div>
                    );
                  })}
                </div>
              ) : !enablePublicSearchFeeds || keywords.length === 0 ? (
                <div className="cz-radar-empty">
                  <p className="cz-radar-empty-title">暂未添加任何资讯订阅</p>
                  <p className="cz-radar-empty-desc">
                    点击右上角「新增订阅」选择一键预设、粘贴 RSS / Atom / JSON Feed / OPML，或复制下方提示词让本地 AI Agent 帮你批量找源并导入。
                  </p>
                </div>
              ) : null}

              {(keywords.length > 0 || enablePublicSearchFeeds) && (
                <div className="cz-radar-kw-section">
                  <div className="cz-radar-kw-head">
                    <span className="cz-radar-kw-label">
                      <Tag size={12} aria-hidden="true" /> 追踪关键词
                    </span>
                    <span className="cz-radar-kw-mode">
                      {enablePublicSearchFeeds ? '已开启公开新闻流' : '用于文章打标与过滤'}
                      {matchMode === 'keywords-only' ? ' · 仅留命中' : ''}
                    </span>
                    <button
                      type="button"
                      className="cz-wizard-switch-link"
                      disabled={saving}
                      onClick={() => openKeywordsForm(enablePublicSearchFeeds)}
                    >
                      编辑
                    </button>
                  </div>
                  <div className="cz-radar-kw-chips">
                    {keywords.map((kw) => (
                      <span key={kw} className="cz-wiz-tag-chip">
                        <span>{kw}</span>
                        <button
                          type="button"
                          aria-label={`移除关键词 ${kw}`}
                          disabled={saving}
                          onClick={() => void handleRemoveKeyword(kw)}
                        >
                          ×
                        </button>
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </section>

            {/* Supported Formats & Agent Quick-Import Panel */}
            <section className="cz-radar-guide-panel" aria-label="支持的订阅格式与 Agent 辅助导入">
              <div className="cz-radar-guide-head">
                <span className="cz-radar-guide-title">
                  <Rss size={13} aria-hidden="true" /> 支持的订阅格式与手动添加范围
                </span>
              </div>
              <div className="cz-radar-formats-grid">
                {SUPPORTED_FORMATS.map((fmt) => (
                  <div key={fmt.name} className="cz-radar-format-item">
                    <strong>{fmt.name}</strong>
                    <span>{fmt.detail}</span>
                  </div>
                ))}
              </div>
              {renderAgentPromptBox(false)}
            </section>

            {/* Collapsible Sync & Filter Settings */}
            {hasAnySubscription && (
              <div className="cz-wiz-advanced">
                <button
                  type="button"
                  className="cz-wiz-advanced-toggle"
                  aria-expanded={settingsOpen}
                  onClick={() => setSettingsOpen((prev) => !prev)}
                >
                  <span>
                    同步与过滤设置（{getIntervalSummaryLabel(intervalMinutes, enabled)} ·{' '}
                    {matchMode === 'keywords-only' ? '仅保留命中关键词' : '全部入库并打标'}）
                  </span>
                  <ChevronDown size={15} className={settingsOpen ? 'is-open' : undefined} />
                </button>
                {settingsOpen && (
                  <div className="cz-wiz-advanced-body">
                    <div className="cz-wiz-field">
                      <label className="cz-wiz-label" htmlFor="cz-radar-list-matchmode">
                        关键词过滤策略
                      </label>
                      <select
                        id="cz-radar-list-matchmode"
                        className="cz-select cz-wiz-select"
                        value={matchMode}
                        onChange={(e) =>
                          setMatchMode(e.target.value === 'keywords-only' ? 'keywords-only' : 'all')
                        }
                      >
                        <option value="all">全部入库，并为命中关键词的文章打标（推荐）</option>
                        <option value="keywords-only">仅入库命中至少一个关键词的文章（高信噪比）</option>
                      </select>
                    </div>
                    <div className="cz-wiz-field">
                      <label className="cz-wiz-label" htmlFor="cz-radar-list-maxitems">
                        单个订阅源每次最多拉取条数
                      </label>
                      <input
                        id="cz-radar-list-maxitems"
                        type="number"
                        min={1}
                        max={100}
                        className="cz-input"
                        value={maxItemsPerFeed}
                        onChange={(e) => {
                          const n = Number(e.target.value);
                          setMaxItemsPerFeed(Number.isFinite(n) && n > 0 ? Math.min(100, Math.floor(n)) : 20);
                        }}
                      />
                    </div>
                    <label className="cz-wiz-checkbox-row">
                      <input
                        type="checkbox"
                        checked={enableOpenCli}
                        onChange={(e) => setEnableOpenCli(e.target.checked)}
                      />
                      <span className="cz-wiz-checkbox-label">探测本机 OpenCLI 扩展支持（可选）</span>
                    </label>
                    {schedule}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* View 2: Add Subscription Chooser */}
        {view === 'add' && (
          <div className="cz-entry-picker">
            <section className="cz-entry-group">
              <div className="cz-entry-group-label">一键预设（支持叠加，不覆盖已有订阅）</div>
              <div className="cz-entry-grid">
                {RADAR_PRESETS.map((preset) => {
                  const newCount = preset.feeds.filter(
                    (f) => !feedLowerSet.has(f.url.toLowerCase())
                  ).length;
                  const allSubscribed = newCount === 0;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      className={`cz-entry-option${allSubscribed ? ' is-configured' : ''}`}
                      onClick={() => openPresetConfirm(preset)}
                    >
                      <div className="cz-entry-option-main">
                        <div className="cz-entry-option-title-row">
                          <span className="cz-entry-option-name">{preset.name}</span>
                          {allSubscribed ? (
                            <span className="cz-entry-badge is-active">已全部订阅</span>
                          ) : preset.badge ? (
                            <span className="cz-entry-badge">{preset.badge}</span>
                          ) : newCount < preset.feeds.length ? (
                            <span className="cz-entry-badge">含 {newCount} 个新源</span>
                          ) : null}
                        </div>
                        <span className="cz-entry-option-hint">{preset.hint}</span>
                      </div>
                      <ChevronRight size={16} className="cz-entry-option-arrow" aria-hidden="true" />
                    </button>
                  );
                })}
              </div>
            </section>

            <section className="cz-entry-group">
              <div className="cz-entry-group-label">自定义订阅</div>
              <div className="cz-entry-grid">
                <button
                  type="button"
                  className="cz-entry-option"
                  onClick={openCustomRssForm}
                >
                  <div className="cz-entry-option-main">
                    <div className="cz-entry-option-title-row">
                      <span className="cz-entry-option-name">手动添加 RSS / OPML</span>
                      <span className="cz-entry-badge">支持多条</span>
                    </div>
                    <span className="cz-entry-option-hint">
                      粘贴 RSS / Atom / JSON Feed 链接或导入 .opml 文件
                    </span>
                  </div>
                  <ChevronRight size={16} className="cz-entry-option-arrow" aria-hidden="true" />
                </button>

                <button
                  type="button"
                  className={`cz-entry-option${enablePublicSearchFeeds ? ' is-configured' : ''}`}
                  onClick={() => openKeywordsForm(true)}
                >
                  <div className="cz-entry-option-main">
                    <div className="cz-entry-option-title-row">
                      <span className="cz-entry-option-name">关键词公开新闻追踪</span>
                      {enablePublicSearchFeeds && (
                        <span className="cz-entry-badge is-active">已开启</span>
                      )}
                    </div>
                    <span className="cz-entry-option-hint">
                      只填行业关键词，自动聚合公开新闻流并打标过滤
                    </span>
                  </div>
                  <ChevronRight size={16} className="cz-entry-option-arrow" aria-hidden="true" />
                </button>
              </div>
            </section>

            <section className="cz-entry-group">
              <div className="cz-entry-group-label">AI Agent 辅助批量添加</div>
              {renderAgentPromptBox(true)}
            </section>
          </div>
        )}

        {/* View 3A: Preset Detail & Merge Confirm */}
        {view === 'preset' && (
          <div className="cz-wizard-step-panel">
            <p className="cz-wizard-step-desc">
              勾选要添加的订阅源（会自动合并到现有列表，不会覆盖已有订阅）：
            </p>
            <div className="cz-radar-preset-checks">
              {activePreset.feeds.map((feed) => {
                const already = feedLowerSet.has(feed.url.toLowerCase());
                const checked = presetCheckedUrls.includes(feed.url);
                return (
                  <label
                    key={feed.url}
                    className={`cz-folder-row ${already ? 'is-linked is-checked' : checked ? 'is-pending' : 'is-available'}`}
                  >
                    <input
                      type="checkbox"
                      checked={already || checked}
                      disabled={already}
                      onChange={() => {
                        setPresetCheckedUrls((prev) =>
                          prev.includes(feed.url)
                            ? prev.filter((u) => u !== feed.url)
                            : [...prev, feed.url]
                        );
                      }}
                    />
                    <span className="cz-folder-name">{feed.name}</span>
                    {already && <em className="cz-folder-badge is-linked">已订阅</em>}
                    <span className="cz-folder-hint cz-mono-num" title={feed.url}>
                      {feed.url}
                    </span>
                  </label>
                );
              })}
            </div>

            <div className="cz-wiz-field">
              <span className="cz-wiz-label">同时附加推荐关键词（点击开关）</span>
              <div className="cz-radar-kw-chips">
                {activePreset.keywords.map((kw) => {
                  const selected = presetCheckedKeywords.includes(kw);
                  return (
                    <button
                      key={kw}
                      type="button"
                      className={`cz-common-dir-chip${selected ? ' is-added' : ''}`}
                      onClick={() =>
                        setPresetCheckedKeywords((prev) =>
                          prev.includes(kw) ? prev.filter((item) => item !== kw) : [...prev, kw]
                        )
                      }
                    >
                      {selected && <Check size={12} aria-hidden="true" />}
                      <span>{kw}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {testResult && (
              <div
                role="status"
                className={`cz-wizard-result-banner ${testResult.ok ? 'is-ok' : 'is-error'}`}
              >
                <strong>{testResult.summary}</strong>
                {testResult.hint && <p>{testResult.hint}</p>}
              </div>
            )}
          </div>
        )}

        {/* View 3B: Custom RSS / Atom / JSON Feed / OPML */}
        {view === 'custom-rss' && (
          <div className="cz-wizard-step-panel">
            <div className="cz-radar-howto">
              <strong>如何手动获取与添加订阅链接？</strong>
              <ul>
                <li><strong>独立博客 / 媒体</strong>：常见后缀 <code>/feed</code>、<code>/rss.xml</code>、<code>/atom.xml</code>、<code>/feed.json</code></li>
                <li><strong>Substack / Medium / GitHub</strong>：专栏后加 <code>/feed</code>，GitHub 仓库后加 <code>/releases.atom</code></li>
                <li><strong>RSSHub / 批量迁移</strong>：粘贴任意 RSSHub 链接，或直接导入 Follow / Feedly / Inoreader 导出的 <code>.opml</code></li>
              </ul>
            </div>

            <div className="cz-wiz-field">
              <div className="cz-wiz-label-row">
                <label className="cz-wiz-label" htmlFor="cz-radar-custom-urls">
                  <span>订阅链接（每行一条，或直接粘贴 OPML）</span>
                  <span className="cz-wiz-req">*</span>
                </label>
                <input
                  ref={opmlInputRef}
                  type="file"
                  accept=".opml,.xml,text/xml,application/xml"
                  className="cz-sr-only"
                  aria-label="导入 OPML 文件"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.target.value = '';
                    if (file) void handleImportOpmlFile(file);
                  }}
                />
                <button
                  type="button"
                  className="cz-btn cz-btn-compact"
                  disabled={saving || testing}
                  onClick={() => opmlInputRef.current?.click()}
                >
                  <FileUp size={13} aria-hidden="true" />
                  <span>导入 .opml</span>
                </button>
              </div>
              <textarea
                id="cz-radar-custom-urls"
                className="cz-textarea"
                rows={4}
                placeholder={'https://www.ruanyifeng.com/blog/atom.xml\nhttps://sspai.com/feed\nhttps://example.com/feed.json'}
                value={customUrlText}
                onChange={(e) => {
                  setCustomUrlText(e.target.value);
                  setErrorMsg(null);
                }}
              />
              {opmlImportInfo && (
                <p className="cz-path-hint is-ok" role="status">
                  ✓ {opmlImportInfo}
                </p>
              )}
              {parsedCustomUrls.length > 0 && (
                <p className="cz-wiz-help">
                  已识别 {parsedCustomUrls.length} 条有效链接
                  {newCustomUrls.length < parsedCustomUrls.length
                    ? `（其中 ${newCustomUrls.length} 条为新源，其余已在订阅列表中）`
                    : '，将自动合并到现有订阅中。'}
                </p>
              )}
            </div>

            <div className="cz-wiz-field">
              <label className="cz-wiz-label" htmlFor="cz-radar-custom-kw">
                附带追踪关键词（可选）
              </label>
              <div className="cz-wiz-tags-input-row">
                <input
                  id="cz-radar-custom-kw"
                  type="text"
                  className="cz-input"
                  placeholder="输入关键词回车添加，例如 AI Agent、出海"
                  value={customKwDraft}
                  onChange={(e) => setCustomKwDraft(e.target.value)}
                  onBlur={() => {
                    commitCustomKwDraft();
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      commitCustomKwDraft();
                    }
                  }}
                />
                <button
                  type="button"
                  className="cz-btn cz-btn-compact"
                  onClick={() => {
                    commitCustomKwDraft();
                  }}
                >
                  添加
                </button>
              </div>
              {customNewKeywords.length > 0 && (
                <div className="cz-wiz-tags-list">
                  {customNewKeywords.map((kw) => (
                    <span key={kw} className="cz-wiz-tag-chip">
                      <span>{kw}</span>
                      <button
                        type="button"
                        aria-label={`移除 ${kw}`}
                        onClick={() =>
                          setCustomNewKeywords((prev) => prev.filter((item) => item !== kw))
                        }
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </div>
              )}
            </div>

            {testResult && (
              <div
                role="status"
                className={`cz-wizard-result-banner ${testResult.ok ? 'is-ok' : 'is-error'}`}
              >
                <strong>{testResult.summary}</strong>
                {testResult.hint && <p>{testResult.hint}</p>}
              </div>
            )}

            {renderAgentPromptBox(true)}
          </div>
        )}

        {/* View 3C: Keywords & Public News Stream */}
        {view === 'keywords' && (
          <div className="cz-wizard-step-panel">
            <p className="cz-wizard-step-desc">
              填写你持续关注的行业、技术或竞品关键词；命中文章会自动打上 <code>kw:关键词</code> 标签。
            </p>

            <div className="cz-wiz-field">
              <label className="cz-wiz-label" htmlFor="cz-radar-kw-input">
                追踪关键词
              </label>
              <div className="cz-wiz-tags-input-row">
                <input
                  id="cz-radar-kw-input"
                  type="text"
                  className="cz-input"
                  placeholder="输入关键词后按回车添加，例如 AI Agent、MCP、独立开发"
                  value={kwEditDraft}
                  onChange={(e) => {
                    setKwEditDraft(e.target.value);
                    setErrorMsg(null);
                  }}
                  onBlur={() => {
                    commitKwEditDraft();
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      commitKwEditDraft();
                    }
                  }}
                />
                <button
                  type="button"
                  className="cz-btn cz-btn-compact"
                  onClick={() => {
                    commitKwEditDraft();
                  }}
                >
                  添加
                </button>
              </div>

              <div className="cz-common-dirs-list">
                {QUICK_KEYWORD_SUGGESTIONS.map((kw) => {
                  const added = kwEditList.includes(kw);
                  return (
                    <button
                      key={kw}
                      type="button"
                      className={`cz-common-dir-chip${added ? ' is-added' : ''}`}
                      onClick={() =>
                        setKwEditList((prev) =>
                          prev.includes(kw) ? prev.filter((item) => item !== kw) : [...prev, kw]
                        )
                      }
                    >
                      {added && <Check size={12} aria-hidden="true" />}
                      <span>{kw}</span>
                    </button>
                  );
                })}
              </div>

              {kwEditList.length > 0 && (
                <div className="cz-wiz-tags-list">
                  {kwEditList.map((kw) => (
                    <span key={kw} className="cz-wiz-tag-chip">
                      <span>{kw}</span>
                      <button
                        type="button"
                        aria-label={`移除 ${kw}`}
                        onClick={() =>
                          setKwEditList((prev) => prev.filter((item) => item !== kw))
                        }
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </div>
              )}
            </div>

            <div className="cz-wiz-field cz-wiz-field-checkbox">
              <label className="cz-wiz-checkbox-row" htmlFor="cz-radar-kw-public-toggle">
                <input
                  id="cz-radar-kw-public-toggle"
                  type="checkbox"
                  checked={kwEditPublicNews}
                  onChange={(e) => setKwEditPublicNews(e.target.checked)}
                />
                <span className="cz-wiz-checkbox-label">
                  开启关键词公开新闻流（基于关键词自动聚合公开新闻 RSS，需本机网络可达）
                </span>
              </label>
            </div>

            <div className="cz-wiz-field">
              <label className="cz-wiz-label" htmlFor="cz-radar-kw-matchmode">
                文章过滤策略
              </label>
              <select
                id="cz-radar-kw-matchmode"
                className="cz-select cz-wiz-select"
                value={kwEditMatchMode}
                onChange={(e) =>
                  setKwEditMatchMode(e.target.value === 'keywords-only' ? 'keywords-only' : 'all')
                }
              >
                <option value="all">全部入库，并为命中关键词的文章打标（推荐）</option>
                <option value="keywords-only">仅入库命中至少一个关键词的文章（高信噪比）</option>
              </select>
            </div>

            {testResult && (
              <div
                role="status"
                className={`cz-wizard-result-banner ${testResult.ok ? 'is-ok' : 'is-error'}`}
              >
                <strong>{testResult.summary}</strong>
                {testResult.hint && <p>{testResult.hint}</p>}
              </div>
            )}
          </div>
        )}

        {view !== 'add' && (
          <div className="cz-wiz-footnote">
            <ShieldCheck size={14} aria-hidden="true" />
            <span>仅读取公开订阅源，自动去重入库，不绕过付费墙或登录限制。</span>
          </div>
        )}
      </div>

      {/* Footer */}
      {view === 'list' && (
        <div className="cz-wizard-foot cz-session-foot">
          {optionsDirty && (
            <button
              type="button"
              className="cz-btn"
              disabled={saving || testing}
              onClick={() => void handleSaveListOptions()}
            >
              保存设置
            </button>
          )}
          {hasAnySubscription ? (
            <button
              type="button"
              className="cz-btn is-primary"
              disabled={saving || testing}
              onClick={() => void handleSyncNow()}
            >
              <RefreshCw size={14} aria-hidden="true" />
              <span>{saving ? '正在同步…' : '立即同步'}</span>
            </button>
          ) : (
            <button type="button" className="cz-btn" onClick={onClose}>
              关闭
            </button>
          )}
        </div>
      )}

      {view === 'preset' && (
        <div className="cz-wizard-foot cz-session-foot">
          <button
            type="button"
            className="cz-btn"
            disabled={saving || testing}
            onClick={() => void handleApplyPreset(false)}
          >
            仅保存
          </button>
          <button
            type="button"
            className="cz-btn is-primary"
            disabled={saving || testing}
            onClick={() => void handleApplyPreset(true)}
          >
            {saving ? '正在添加并同步…' : '添加并同步'}
          </button>
        </div>
      )}

      {view === 'custom-rss' && (
        <div className="cz-wizard-foot cz-session-foot">
          <button
            type="button"
            className="cz-btn"
            disabled={saving || testing}
            onClick={() => void handleTestCustomUrls()}
          >
            {testing ? '正在检测…' : '测试新链接'}
          </button>
          <button
            type="button"
            className="cz-btn"
            disabled={saving || testing}
            onClick={() => void handleSaveCustomRss(false)}
          >
            仅保存
          </button>
          <button
            type="button"
            className="cz-btn is-primary"
            disabled={saving || testing}
            onClick={() => void handleSaveCustomRss(true)}
          >
            {saving ? '正在添加并同步…' : '添加并同步'}
          </button>
        </div>
      )}

      {view === 'keywords' && (
        <div className="cz-wizard-foot cz-session-foot">
          <button
            type="button"
            className="cz-btn"
            disabled={saving || testing}
            onClick={() => void handleSaveKeywords(false)}
          >
            仅保存
          </button>
          <button
            type="button"
            className="cz-btn is-primary"
            disabled={saving || testing}
            onClick={() => void handleSaveKeywords(true)}
          >
            {saving ? '正在保存并同步…' : '保存并同步'}
          </button>
        </div>
      )}
    </>
  );
};
