import { redactSecretsFromText } from '../../core/connectors/secrets.js';
import type {
  ConnectorAdapter,
  ConnectorSyncContext,
  ConnectorSyncOutput,
  ConnectorTestResult,
  IngestedDocument
} from '../../core/connectors/types.js';
import { formatImapSinceDate, SimpleImapClient } from './imap-client.js';
import { isNoiseEmail, parseRawMimeEmail } from './mime-parser.js';

export interface EmailImapPreset {
  id: string;
  label: string;
  host: string;
  port: number;
  tls: boolean;
}

export const EMAIL_IMAP_PRESETS: Record<string, EmailImapPreset> = {
  '163': { id: '163', label: '网易 163 邮箱', host: 'imap.163.com', port: 993, tls: true },
  '126': { id: '126', label: '网易 126 邮箱', host: 'imap.126.com', port: 993, tls: true },
  qq: { id: 'qq', label: 'QQ 邮箱', host: 'imap.qq.com', port: 993, tls: true },
  aliyun: { id: 'aliyun', label: '阿里企业邮', host: 'imap.qiye.aliyun.com', port: 993, tls: true },
  exmail: { id: 'exmail', label: '腾讯企业邮', host: 'imap.exmail.qq.com', port: 993, tls: true },
  outlook: { id: 'outlook', label: 'Outlook / Office 365', host: 'outlook.office365.com', port: 993, tls: true },
  gmail: { id: 'gmail', label: 'Gmail', host: 'imap.gmail.com', port: 993, tls: true }
};

export interface EmailImapAccountConfig {
  id: string;
  provider: string;
  email: string;
  secretKey: string;
  host?: string;
  port?: number;
  tls?: boolean;
  rejectUnauthorized?: boolean;
  mailboxes?: string[];
  lookbackDays?: number;
  maxPerSync?: number;
  skipNoise?: boolean;
  enabled?: boolean;
}

export interface ResolvedImapSettings {
  provider: string;
  email: string;
  authCode: string;
  host: string;
  port: number;
  tls: boolean;
  rejectUnauthorized: boolean;
  mailboxes: string[];
  lookbackDays: number;
  maxPerSync: number;
  skipNoise: boolean;
}

export interface ResolvedImapAccount extends ResolvedImapSettings {
  id: string;
  secretKey: string;
  enabled: boolean;
}

function parseStringList(value: unknown, fallback: string[]): string[] {
  if (Array.isArray(value)) {
    const cleaned = value.map((v) => String(v).trim()).filter(Boolean);
    return cleaned.length > 0 ? cleaned : fallback;
  }
  if (typeof value === 'string' && value.trim().length > 0) {
    const cleaned = value
      .split(/[,;\n]/)
      .map((s) => s.trim())
      .filter(Boolean);
    return cleaned.length > 0 ? cleaned : fallback;
  }
  return fallback;
}

export function resolveImapSettings(
  settings: Record<string, unknown>,
  secrets: Record<string, string>,
  secretKey = 'authCode'
): ResolvedImapSettings {
  const provider = typeof settings.provider === 'string' && settings.provider.trim()
    ? settings.provider.trim().toLowerCase()
    : '163';
  const preset = EMAIL_IMAP_PRESETS[provider];

  const host =
    typeof settings.host === 'string' && settings.host.trim().length > 0
      ? settings.host.trim()
      : preset?.host ?? '';
  const portRaw = typeof settings.port === 'number' ? settings.port : Number(settings.port);
  const port = Number.isFinite(portRaw) && portRaw > 0 ? Math.floor(portRaw) : preset?.port ?? 993;
  const tls =
    typeof settings.tls === 'boolean'
      ? settings.tls
      : preset
        ? preset.tls
        : true;
  const rejectUnauthorized =
    typeof settings.rejectUnauthorized === 'boolean' ? settings.rejectUnauthorized : true;

  const email = typeof settings.email === 'string' ? settings.email.trim() : '';
  const authCode =
    secrets[secretKey] ??
    (secretKey === 'authCode' ? secrets.password : undefined) ??
    '';
  const mailboxes = parseStringList(settings.mailboxes, ['INBOX']);
  const lookbackRaw = Number(settings.lookbackDays);
  const lookbackDays = Number.isFinite(lookbackRaw) && lookbackRaw >= 0 ? Math.floor(lookbackRaw) : 30;
  const maxRaw = Number(settings.maxPerSync);
  const maxPerSync = Number.isFinite(maxRaw) && maxRaw > 0 ? Math.min(Math.floor(maxRaw), 200) : 50;
  const skipNoise = typeof settings.skipNoise === 'boolean' ? settings.skipNoise : true;

  return {
    provider,
    email,
    authCode,
    host,
    port,
    tls,
    rejectUnauthorized,
    mailboxes,
    lookbackDays,
    maxPerSync,
    skipNoise
  };
}

export function resolveEmailImapAccounts(
  settings: Record<string, unknown>,
  secrets: Record<string, string>
): ResolvedImapAccount[] {
  if (Array.isArray(settings.accounts)) {
    const accounts: ResolvedImapAccount[] = [];
    for (let i = 0; i < settings.accounts.length; i += 1) {
      const raw = settings.accounts[i];
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
      const rec = raw as Record<string, unknown>;
      const id =
        typeof rec.id === 'string' && rec.id.trim().length > 0 ? rec.id.trim() : `acc-${i + 1}`;
      const secretKey =
        typeof rec.secretKey === 'string' && rec.secretKey.trim().length > 0
          ? rec.secretKey.trim()
          : 'authCode';
      const merged: Record<string, unknown> = {
        mailboxes: settings.mailboxes,
        lookbackDays: settings.lookbackDays,
        maxPerSync: settings.maxPerSync,
        skipNoise: settings.skipNoise,
        rejectUnauthorized: settings.rejectUnauthorized,
        ...rec
      };
      const resolved = resolveImapSettings(merged, secrets, secretKey);
      accounts.push({
        ...resolved,
        id,
        secretKey,
        enabled: rec.enabled !== false
      });
    }
    return accounts;
  }

  // Legacy single-account configuration
  const legacy = resolveImapSettings(settings, secrets, 'authCode');
  return [
    {
      ...legacy,
      id: 'legacy',
      secretKey: 'authCode',
      enabled: true
    }
  ];
}

function buildChineseImapHint(errorMessage: string, provider: string): string {
  const lower = errorMessage.toLowerCase();
  if (lower.includes('unsafe login')) {
    return '网易邮箱返回 Unsafe Login：请确认已在网页版邮箱「设置 → POP3/SMTP/IMAP」开启 IMAP 服务并使用最新 16 位授权码。';
  }
  if (
    lower.includes('login failed') ||
    lower.includes('authentication') ||
    lower.includes('invalid credentials') ||
    lower.includes('auth')
  ) {
    return provider === '163' || provider === '126' || provider === 'qq'
      ? '认证失败：请确认填写的是邮箱网页版生成的「16 位 IMAP 授权码」，而不是平时登录网页的密码，且不要多复制空格。'
      : '认证失败：请核对邮箱账号与应用专用密码（App Password）是否正确。';
  }
  if (lower.includes('enotfound') || lower.includes('timed out') || lower.includes('econnrefused')) {
    return '无法连接 IMAP 服务器：请检查主机地址、端口（常规 TLS 为 993）及本机网络或代理设置。';
  }
  return '请核对邮箱账号、授权码及 IMAP 服务器配置后重试。';
}

interface MailboxCursorState {
  lastUid: number;
  uidValidity?: number;
}

interface AccountCursorState {
  mailboxes: Record<string, MailboxCursorState>;
  idCommandSent?: boolean;
}

async function testSingleImapAccount(
  cfg: ResolvedImapSettings,
  secrets: Record<string, string>
): Promise<ConnectorTestResult> {
  if (!cfg.email) {
    return { ok: false, summary: '请填写邮箱账号', hint: '例如 yourname@163.com 或 yourname@qq.com' };
  }
  if (!cfg.authCode) {
    return {
      ok: false,
      summary: '缺少 IMAP 授权码',
      hint: '请先在邮箱网页版开启 IMAP 服务并粘贴 16 位授权码。'
    };
  }
  if (!cfg.host) {
    return { ok: false, summary: '缺少 IMAP 服务器地址', hint: '请选择预设邮箱或填写自定义 IMAP 主机地址。' };
  }

  const client = new SimpleImapClient({
    host: cfg.host,
    port: cfg.port,
    tls: cfg.tls,
    rejectUnauthorized: cfg.rejectUnauthorized
  });

  try {
    await client.connect();
    await client.login(cfg.email, cfg.authCode);
    const boxes = await client.listMailboxes();
    const targetBox = cfg.mailboxes[0] ?? 'INBOX';
    const info = await client.examine(targetBox);
    await client.logout();

    return {
      ok: true,
      summary: `连接成功（${cfg.host}:${cfg.port}，只读模式），检测到 ${boxes.length} 个文件夹，${targetBox} 共 ${info.exists} 封邮件。`,
      details: {
        email: cfg.email,
        provider: cfg.provider,
        host: cfg.host,
        port: cfg.port,
        mailboxes: boxes,
        examined: info,
        idCommandSent: client.idCommandSent,
        idCommandAccepted: client.idCommandAccepted
      }
    };
  } catch (err) {
    client.close();
    const rawMsg = err instanceof Error ? err.message : String(err);
    const safeMsg = redactSecretsFromText(rawMsg, secrets);
    return {
      ok: false,
      summary: `连接失败：${safeMsg}`,
      hint: buildChineseImapHint(safeMsg, cfg.provider)
    };
  }
}

async function syncSingleImapAccount(
  cfg: ResolvedImapAccount,
  secrets: Record<string, string>,
  prevMailboxes: Record<string, MailboxCursorState>,
  context: ConnectorSyncContext
): Promise<{
  documents: IngestedDocument[];
  nextMailboxes: Record<string, MailboxCursorState>;
  fetchedCount: number;
  filteredNoise: number;
  idCommandSent: boolean;
}> {
  if (!cfg.email || !cfg.authCode || !cfg.host) {
    throw new Error(`邮箱 ${cfg.email || cfg.id} 配置不完整（缺少邮箱账号、授权码或主机地址）`);
  }

  const nextMailboxes: Record<string, MailboxCursorState> = { ...prevMailboxes };
  const documents: IngestedDocument[] = [];
  let fetchedCount = 0;
  let filteredNoise = 0;

  const client = new SimpleImapClient({
    host: cfg.host,
    port: cfg.port,
    tls: cfg.tls,
    rejectUnauthorized: cfg.rejectUnauthorized
  });

  try {
    await client.connect();
    await client.login(cfg.email, cfg.authCode);

    for (const mailbox of cfg.mailboxes) {
      const examineInfo = await client.examine(mailbox);
      const prevBox = prevMailboxes[mailbox];
      const canUseUidCursor =
        context.mode === 'incremental' &&
        prevBox &&
        typeof prevBox.lastUid === 'number' &&
        prevBox.lastUid > 0 &&
        (prevBox.uidValidity === undefined ||
          examineInfo.uidValidity === undefined ||
          prevBox.uidValidity === examineInfo.uidValidity);

      let candidateUids: number[];
      if (canUseUidCursor) {
        const rawUids = await client.uidSearch(`UID ${prevBox.lastUid + 1}:*`);
        candidateUids = rawUids.filter((u) => u > prevBox.lastUid);
      } else if (cfg.lookbackDays > 0) {
        const sinceDate = new Date(context.now.getTime() - cfg.lookbackDays * 86_400_000);
        candidateUids = await client.uidSearch(`SINCE ${formatImapSinceDate(sinceDate)}`);
      } else {
        candidateUids = await client.uidSearch('ALL');
      }

      if (candidateUids.length === 0) {
        nextMailboxes[mailbox] = {
          lastUid: prevBox?.lastUid ?? 0,
          uidValidity: examineInfo.uidValidity ?? prevBox?.uidValidity
        };
        continue;
      }

      // For initial/full sync take newest maxPerSync; for incremental take earliest maxPerSync so cursor never skips gaps
      const selectedUids = canUseUidCursor
        ? candidateUids.slice(0, cfg.maxPerSync)
        : candidateUids.slice(-cfg.maxPerSync);

      let highestUid = prevBox?.lastUid ?? 0;

      // Fetch in batches of 20
      for (let i = 0; i < selectedUids.length; i += 20) {
        const batch = selectedUids.slice(i, i + 20);
        const fetched = await client.uidFetchRaw(batch);

        for (const msg of fetched) {
          fetchedCount += 1;
          if (msg.uid > highestUid) {
            highestUid = msg.uid;
          }

          const fallbackIso = msg.internalDate
            ? (() => {
                const d = new Date(msg.internalDate);
                return Number.isNaN(d.getTime()) ? context.now.toISOString() : d.toISOString();
              })()
            : context.now.toISOString();

          const parsed = parseRawMimeEmail(msg.raw, fallbackIso);

          if (cfg.skipNoise && isNoiseEmail(parsed)) {
            filteredNoise += 1;
            continue;
          }

          const participants = Array.from(
            new Set([
              ...parsed.from.map((a) => a.formatted),
              ...parsed.to.map((a) => a.formatted),
              ...parsed.cc.map((a) => a.formatted)
            ])
          );

          const contentLines: string[] = [];
          if (parsed.from.length > 0) {
            contentLines.push(`发件人：${parsed.from.map((a) => a.formatted).join(', ')}`);
          }
          if (parsed.to.length > 0) {
            contentLines.push(`收件人：${parsed.to.map((a) => a.formatted).join(', ')}`);
          }
          if (parsed.attachments.length > 0) {
            contentLines.push(`附件：${parsed.attachments.join('、')}`);
          }
          contentLines.push('', parsed.textBody || '(空邮件正文)');

          const externalId = parsed.messageId
            ? `${cfg.email}:${mailbox}:${parsed.messageId}`
            : `${cfg.email}:${mailbox}:uid-${examineInfo.uidValidity ?? 0}-${msg.uid}`;

          documents.push({
            connectorId: 'email-imap',
            sourceType: 'email',
            externalId,
            title: parsed.subject.slice(0, 280),
            content: contentLines.join('\n').trim(),
            author: parsed.from[0]?.formatted,
            participants: participants.length > 0 ? participants : undefined,
            occurredAt: parsed.date,
            tags: ['email', cfg.provider, mailbox.toLowerCase()],
            meta: {
              accountEmail: cfg.email,
              mailbox,
              uid: msg.uid,
              uidValidity: examineInfo.uidValidity,
              messageId: parsed.messageId,
              attachments: parsed.attachments,
              flags: msg.flags
            }
          });
        }
      }

      nextMailboxes[mailbox] = {
        lastUid: highestUid,
        uidValidity: examineInfo.uidValidity
      };
    }

    await client.logout();

    return {
      documents,
      nextMailboxes,
      fetchedCount,
      filteredNoise,
      idCommandSent: client.idCommandSent
    };
  } catch (err) {
    client.close();
    const rawMsg = err instanceof Error ? err.message : String(err);
    throw new Error(redactSecretsFromText(rawMsg, secrets));
  }
}

export const emailImapAdapter: ConnectorAdapter = {
  id: 'email-imap',

  async testConnection(
    settings: Record<string, unknown>,
    secrets: Record<string, string>
  ): Promise<ConnectorTestResult> {
    // 1. Targeted single-account test from add/edit modal
    if (settings.testAccount && typeof settings.testAccount === 'object' && !Array.isArray(settings.testAccount)) {
      const target = settings.testAccount as Record<string, unknown>;
      const secretKey =
        typeof target.secretKey === 'string' && target.secretKey.trim().length > 0
          ? target.secretKey.trim()
          : 'authCode';
      const cfg = resolveImapSettings(target, secrets, secretKey);
      return testSingleImapAccount(cfg, secrets);
    }

    // 2. Legacy single-account test
    if (!Array.isArray(settings.accounts)) {
      const cfg = resolveImapSettings(settings, secrets, 'authCode');
      return testSingleImapAccount(cfg, secrets);
    }

    // 3. Multi-account test across all enabled accounts
    const accounts = resolveEmailImapAccounts(settings, secrets).filter((acc) => acc.enabled);
    if (accounts.length === 0) {
      return { ok: false, summary: '请至少添加一个已启用的邮箱账号' };
    }
    if (accounts.length === 1) {
      return testSingleImapAccount(accounts[0], secrets);
    }

    const accountResults: Array<{ email: string; provider: string; ok: boolean; summary: string; hint?: string }> = [];
    for (const acc of accounts) {
      const res = await testSingleImapAccount(acc, secrets);
      accountResults.push({
        email: acc.email,
        provider: acc.provider,
        ok: res.ok,
        summary: res.summary,
        hint: res.hint
      });
    }

    const okList = accountResults.filter((r) => r.ok);
    const failedList = accountResults.filter((r) => !r.ok);
    if (failedList.length === 0) {
      return {
        ok: true,
        summary: `全部 ${okList.length} 个邮箱连接成功（${okList.map((r) => r.email).join('、')}）。`,
        details: { accounts: accountResults }
      };
    }

    const firstFail = failedList[0];
    return {
      ok: false,
      summary: `${okList.length}/${accountResults.length} 个邮箱连接成功；${firstFail.email || '未命名邮箱'} ${firstFail.summary}`,
      hint: firstFail.hint,
      details: { accounts: accountResults }
    };
  },

  async sync(
    settings: Record<string, unknown>,
    secrets: Record<string, string>,
    cursor: Record<string, unknown>,
    context: ConnectorSyncContext
  ): Promise<ConnectorSyncOutput> {
    const accounts = resolveEmailImapAccounts(settings, secrets).filter((acc) => acc.enabled);
    if (accounts.length === 0) {
      throw new Error('邮箱 IMAP 配置不完整（请至少配置一个邮箱账号）');
    }

    const prevAccountsCursor: Record<string, AccountCursorState> =
      context.mode === 'full' || !cursor.accounts || typeof cursor.accounts !== 'object'
        ? {}
        : (cursor.accounts as Record<string, AccountCursorState>);
    const legacyMailboxesCursor: Record<string, MailboxCursorState> =
      context.mode === 'full' || !cursor.mailboxes || typeof cursor.mailboxes !== 'object'
        ? {}
        : (cursor.mailboxes as Record<string, MailboxCursorState>);

    // Single-account path (keeps identical cursor & error semantics as v2.0)
    if (accounts.length === 1) {
      const acc = accounts[0];
      const cursorKey = acc.email.toLowerCase();
      const prevBoxes =
        prevAccountsCursor[cursorKey]?.mailboxes ??
        (acc.id === 'legacy' || acc.secretKey === 'authCode' ? legacyMailboxesCursor : {});
      const out = await syncSingleImapAccount(acc, secrets, prevBoxes, context);
      return {
        documents: out.documents,
        nextCursor: {
          mailboxes: out.nextMailboxes,
          idCommandSent: out.idCommandSent,
          accounts: {
            ...prevAccountsCursor,
            [cursorKey]: {
              mailboxes: out.nextMailboxes,
              idCommandSent: out.idCommandSent
            }
          }
        },
        fetchedCount: out.fetchedCount,
        filteredNoise: out.filteredNoise,
        summary: `已拉取 ${out.fetchedCount} 封邮件（入库 ${out.documents.length} 封，过滤噪声 ${out.filteredNoise} 封）`
      };
    }

    // Multi-account sync: isolate failures per mailbox while keeping per-account UID cursors
    const nextAccountsCursor: Record<string, AccountCursorState> = { ...prevAccountsCursor };
    const allDocuments: IngestedDocument[] = [];
    let totalFetched = 0;
    let totalFilteredNoise = 0;
    let syncedCount = 0;
    const errors: string[] = [];

    for (const acc of accounts) {
      const cursorKey = acc.email.toLowerCase();
      const prevBoxes =
        prevAccountsCursor[cursorKey]?.mailboxes ??
        (acc.id === 'legacy' || acc.secretKey === 'authCode' ? legacyMailboxesCursor : {});
      try {
        const out = await syncSingleImapAccount(acc, secrets, prevBoxes, context);
        allDocuments.push(...out.documents);
        totalFetched += out.fetchedCount;
        totalFilteredNoise += out.filteredNoise;
        syncedCount += 1;
        nextAccountsCursor[cursorKey] = {
          mailboxes: out.nextMailboxes,
          idCommandSent: out.idCommandSent
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        errors.push(`${acc.email || acc.id}：${msg}`);
      }
    }

    if (syncedCount === 0 && errors.length > 0) {
      throw new Error(errors.join('；'));
    }

    const partialNote = errors.length > 0 ? `（另有 ${errors.length} 个邮箱异常：${errors.join('；')}）` : '';
    return {
      documents: allDocuments,
      nextCursor: {
        accounts: nextAccountsCursor
      },
      fetchedCount: totalFetched,
      filteredNoise: totalFilteredNoise,
      summary: `已同步 ${syncedCount}/${accounts.length} 个邮箱，拉取 ${totalFetched} 封邮件（入库 ${allDocuments.length} 封，过滤噪声 ${totalFilteredNoise} 封）${partialNote}`
    };
  }
};

export * from './imap-client.js';
export * from './mime-parser.js';
