import { execFile } from 'node:child_process';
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
  timeoutMs?: number;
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
