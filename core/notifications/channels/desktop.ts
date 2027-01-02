import { execFile } from 'node:child_process';
import http from 'node:http';
import { promisify } from 'node:util';
import type { NotificationChannelDelivery, NotificationLevel } from '../types.js';

const execFileAsync = promisify(execFile);

export interface DesktopDeliveryPayload {
  title: string;
  body: string;
  level: NotificationLevel;
  category: string;
  url?: string;
}

export type ExecFileFn = (
  file: string,
  args: string[],
  options?: { timeout?: number; env?: NodeJS.ProcessEnv }
) => Promise<{ stdout: string; stderr: string }>;

export interface DesktopSendOptions {
  payload: DesktopDeliveryPayload;
  sound?: boolean;
  platform?: NodeJS.Platform;
  execFileFn?: ExecFileFn;
  fetchFn?: typeof fetch;
  desktopBridgeUrl?: string;
  desktopBridgeToken?: string;
  timeoutMs?: number;
}

interface DesktopBridgeResponsePayload {
  ok?: boolean;
  mode?: string;
  summary?: string;
  error?: string;
  errorHint?: string;
}

async function postDesktopBridgeNotification(params: {
  bridgeUrl: string;
  bridgeToken: string;
  payload: {
    title: string;
    subtitle: string;
    body: string;
    level: NotificationLevel;
    category: string;
    sound: boolean;
    url?: string;
  };
  timeoutMs: number;
  fetchFn?: typeof fetch;
}): Promise<{ statusCode: number; data: DesktopBridgeResponsePayload }> {
  const endpoint = `${params.bridgeUrl.replace(/\/+$/, '')}/notify`;
  const bodyJson = JSON.stringify(params.payload);

  if (params.fetchFn) {
    const res = await params.fetchFn(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${params.bridgeToken}`
      },
      body: bodyJson,
      signal: AbortSignal.timeout(params.timeoutMs)
    });
    const text = await res.text();
    let parsed: DesktopBridgeResponsePayload = {};
    try {
      parsed = JSON.parse(text) as DesktopBridgeResponsePayload;
    } catch {
      parsed = { ok: false, error: text || `HTTP ${res.status}` };
    }
    return { statusCode: res.status, data: parsed };
  }

  // Direct loopback node:http request bypasses any system/env HTTP_PROXY (VPN/Clash) interference.
  const target = new URL(endpoint);
  return await new Promise((resolve, reject) => {
    const req = http.request(
      {
        protocol: target.protocol,
        hostname: target.hostname,
        port: target.port,
        path: `${target.pathname}${target.search}`,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Length': Buffer.byteLength(bodyJson, 'utf-8'),
          Authorization: `Bearer ${params.bridgeToken}`,
          Connection: 'close'
        },
        timeout: params.timeoutMs
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf-8');
          let parsed: DesktopBridgeResponsePayload = {};
          try {
            parsed = JSON.parse(text) as DesktopBridgeResponsePayload;
          } catch {
            parsed = { ok: false, error: text || `HTTP ${res.statusCode ?? 0}` };
          }
          resolve({ statusCode: res.statusCode ?? 0, data: parsed });
        });
      }
    );

    req.on('timeout', () => {
      req.destroy(new Error('桌面客户端通知桥接响应超时'));
    });
    req.on('error', reject);
    req.write(bodyJson, 'utf-8');
    req.end();
  });
}

function defaultExecFile(
  file: string,
  args: string[],
  options?: { timeout?: number; env?: NodeJS.ProcessEnv }
): Promise<{ stdout: string; stderr: string }> {
  return execFileAsync(file, args, {
    timeout: options?.timeout ?? 8000,
    env: options?.env
  }).then((res) => ({
    stdout: String(res.stdout ?? ''),
    stderr: String(res.stderr ?? '')
  }));
}

function compactDesktopText(text: string, maxLen = 220): string {
  const singleLine = text.replace(/\r\n/g, '\n').replace(/\n+/g, ' · ').trim();
  return singleLine.length > maxLen ? `${singleLine.slice(0, maxLen - 1)}…` : singleLine;
}

function resolveSubtitle(level: NotificationLevel, category: string): string {
  const badge =
    level === 'urgent'
      ? '紧急提醒'
      : level === 'warning'
        ? '重要提醒'
        : level === 'success'
          ? '已完成'
          : '工作台通知';
  return category && category !== 'general' ? `C-Zero LifeOS · ${badge}` : badge;
}

function resolveLinuxUrgency(level: NotificationLevel): 'low' | 'normal' | 'critical' {
  if (level === 'urgent') return 'critical';
  if (level === 'info') return 'normal';
  return 'normal';
}

const WINDOWS_TOAST_PS_SCRIPT = [
  '$ErrorActionPreference = "Stop"',
  '[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] > $null',
  '[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] > $null',
  '$title = [System.Security.SecurityElement]::Escape($env:CZERO_NTF_TITLE)',
  '$body = [System.Security.SecurityElement]::Escape($env:CZERO_NTF_BODY)',
  '$xml = New-Object Windows.Data.Xml.Dom.XmlDocument',
  '$xml.LoadXml("<toast><visual><binding template=`"ToastText02`"><text id=`"1`">$title</text><text id=`"2`">$body</text></binding></visual></toast>")',
  '$toast = New-Object Windows.UI.Notifications.ToastNotification $xml',
  '$notifier = [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier("C-Zero LifeOS")',
  '$notifier.Show($toast)'
].join('; ');

export async function sendDesktopNotification(
  options: DesktopSendOptions
): Promise<NotificationChannelDelivery> {
  const startedAt = Date.now();
  const platform = options.platform ?? process.platform;
  const execFn = options.execFileFn ?? defaultExecFile;
  const timeoutMs = options.timeoutMs ?? 8000;
  const sound = options.sound ?? true;

  const title = compactDesktopText(options.payload.title, 80);
  const body = compactDesktopText(options.payload.body, 220);
  const subtitle = resolveSubtitle(options.payload.level, options.payload.category);

  // When running inside the native C-Zero LifeOS Tauri desktop app, route notifications
  // through the authenticated loopback bridge so OS notifications carry C-Zero LifeOS's
  // own app identity & icon (never Script Editor) and bring the app to front on click.
  const bridgeUrl = (
    options.desktopBridgeUrl ?? process.env.CZERO_DESKTOP_BRIDGE_URL ?? ''
  ).trim();
  const bridgeToken = (
    options.desktopBridgeToken ?? process.env.CZERO_DESKTOP_BRIDGE_TOKEN ?? ''
  ).trim();

  if (bridgeUrl) {
    try {
      const bridgeTimeoutMs = Math.max(timeoutMs, 20_000);
      const { statusCode, data } = await postDesktopBridgeNotification({
        bridgeUrl,
        bridgeToken,
        payload: {
          title,
          subtitle,
          body,
          level: options.payload.level,
          category: options.payload.category,
          sound,
          ...(options.payload.url ? { url: options.payload.url } : {})
        },
        timeoutMs: bridgeTimeoutMs,
        fetchFn: options.fetchFn
      });
      const durationMs = Math.max(0, Date.now() - startedAt);
      const mode = data.mode || `desktop-shell-${platform}`;
      if (statusCode >= 200 && statusCode < 300 && data.ok) {
        return {
          channelId: 'desktop',
          mode,
          ok: true,
          durationMs,
          summary: data.summary || '已发送 C-Zero LifeOS 桌面原生通知'
        };
      }
      return {
        channelId: 'desktop',
        mode,
        ok: false,
        durationMs,
        error: data.error || `桌面客户端发送原生通知失败（HTTP ${statusCode}）`,
        errorHint:
          data.errorHint ||
          (platform === 'darwin'
            ? '请前往「系统设置 → 通知 → C-Zero LifeOS」开启允许通知，并确认未开启勿扰模式。'
            : '请确认系统通知权限已开启且未处于勿扰模式。')
      };
    } catch (err) {
      return {
        channelId: 'desktop',
        mode: `desktop-shell-${platform}`,
        ok: false,
        durationMs: Math.max(0, Date.now() - startedAt),
        error: `连接 C-Zero LifeOS 桌面通知服务失败：${err instanceof Error ? err.message : String(err)}`,
        errorHint: '请重新打开 C-Zero LifeOS 桌面客户端后再试。'
      };
    }
  }

  try {
    if (platform === 'darwin') {
      // Prefer terminal-notifier when installed (supports click-to-open URL), fallback to built-in osascript
      const tnArgs = [
        '-title',
        title,
        '-subtitle',
        subtitle,
        '-message',
        body,
        '-group',
        `czero-${options.payload.category || 'general'}`
      ];
      if (sound) {
        tnArgs.push('-sound', 'default');
      }
      if (options.payload.url) {
        tnArgs.push('-open', options.payload.url);
      }

      try {
        await execFn('terminal-notifier', tnArgs, { timeout: timeoutMs });
        return {
          channelId: 'desktop',
          mode: 'macos-terminal-notifier',
          ok: true,
          durationMs: Math.max(0, Date.now() - startedAt),
          summary: '已发送 macOS 系统桌面通知（terminal-notifier）'
        };
      } catch (tnErr) {
        const code = (tnErr as NodeJS.ErrnoException).code;
        if (code !== 'ENOENT') {
          // If terminal-notifier exists but failed, still fall back to built-in osascript
        }
      }

      // Pass title/body/subtitle strictly via argv to avoid any AppleScript string injection
      const scriptLines = [
        'on run argv',
        sound
          ? 'display notification (item 1 of argv) with title (item 2 of argv) subtitle (item 3 of argv) sound name "default"'
          : 'display notification (item 1 of argv) with title (item 2 of argv) subtitle (item 3 of argv)',
        'end run'
      ];
      const osaArgs = [
        ...scriptLines.flatMap((line) => ['-e', line]),
        '--',
        body,
        title,
        subtitle
      ];
      await execFn('osascript', osaArgs, { timeout: timeoutMs });
      return {
        channelId: 'desktop',
        mode: 'macos-osascript',
        ok: true,
        durationMs: Math.max(0, Date.now() - startedAt),
        summary: '已发送 macOS 系统桌面通知'
      };
    }

    if (platform === 'win32') {
      await execFn(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_TOAST_PS_SCRIPT],
        {
          timeout: timeoutMs,
          env: {
            ...process.env,
            CZERO_NTF_TITLE: title,
            CZERO_NTF_BODY: body
          }
        }
      );
      return {
        channelId: 'desktop',
        mode: 'windows-toast',
        ok: true,
        durationMs: Math.max(0, Date.now() - startedAt),
        summary: '已发送 Windows 桌面通知'
      };
    }

    if (platform === 'linux') {
      const args = [
        '--app-name=C-Zero LifeOS',
        `--urgency=${resolveLinuxUrgency(options.payload.level)}`,
        title,
        body
      ];
      await execFn('notify-send', args, { timeout: timeoutMs });
      return {
        channelId: 'desktop',
        mode: 'linux-notify-send',
        ok: true,
        durationMs: Math.max(0, Date.now() - startedAt),
        summary: '已发送 Linux 桌面通知（notify-send）'
      };
    }

    return {
      channelId: 'desktop',
      mode: platform,
      ok: false,
      durationMs: Math.max(0, Date.now() - startedAt),
      error: `当前操作系统（${platform}）暂不支持本机桌面原生通知。`
    };
  } catch (err) {
    const durationMs = Math.max(0, Date.now() - startedAt);
    const code = (err as NodeJS.ErrnoException).code;
    let errorHint: string | undefined;
    if (platform === 'darwin') {
      errorHint =
        '若未看到 macOS 横幅弹窗，请前往「系统设置 → 通知」开启「脚本编辑器」或终端应用的通知权限（可选安装 brew install terminal-notifier 获得点击直达效果）。';
    } else if (platform === 'linux' && code === 'ENOENT') {
      errorHint = '未找到 notify-send 命令，可安装 libnotify-bin（如 sudo apt install libnotify-bin）。';
    } else if (platform === 'win32') {
      errorHint = '请确认 Windows「系统 → 通知」未开启免打扰或禁用应用通知。';
    }
    return {
      channelId: 'desktop',
      mode: platform,
      ok: false,
      durationMs,
      error: `发送桌面原生通知失败：${err instanceof Error ? err.message : String(err)}`,
      errorHint
    };
  }
}
