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
  secrets: Record<string, string>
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
  const authCode = secrets.authCode ?? secrets.password ?? '';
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

export const emailImapAdapter: ConnectorAdapter = {
  id: 'email-imap',

  async testConnection(
    settings: Record<string, unknown>,
    secrets: Record<string, string>
  ): Promise<ConnectorTestResult> {
    const cfg = resolveImapSettings(settings, secrets);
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
  },

  async sync(
    settings: Record<string, unknown>,
    secrets: Record<string, string>,
    cursor: Record<string, unknown>,
    context: ConnectorSyncContext
  ): Promise<ConnectorSyncOutput> {
    const cfg = resolveImapSettings(settings, secrets);
    if (!cfg.email || !cfg.authCode || !cfg.host) {
      throw new Error('邮箱 IMAP 配置不完整（缺少邮箱账号、授权码或主机地址）');
    }

    const prevMailboxes =
      context.mode === 'full' || !cursor.mailboxes || typeof cursor.mailboxes !== 'object'
        ? {}
        : (cursor.mailboxes as Record<string, MailboxCursorState>);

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
        nextCursor: {
          mailboxes: nextMailboxes,
          idCommandSent: client.idCommandSent
        },
        fetchedCount,
        filteredNoise,
        summary: `已拉取 ${fetchedCount} 封邮件（入库 ${documents.length} 封，过滤噪声 ${filteredNoise} 封）`
      };
    } catch (err) {
      client.close();
      const rawMsg = err instanceof Error ? err.message : String(err);
      throw new Error(redactSecretsFromText(rawMsg, secrets));
    }
  }
};

export * from './imap-client.js';
export * from './mime-parser.js';
