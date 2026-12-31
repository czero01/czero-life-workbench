/**
 * Shared Offline Plugin Jarvis Trigger SDK (`/api/plugin-sdk/czero-jarvis.js` & `.umd.js`).
 *
 * Zero-dependency browser helper for `local-bundle` and `remote-url` plugins so every
 * plugin triggers Jarvis and copies AI write prompts through the exact same substrate:
 * - Embedded inside the workbench iframe -> sends `czero-plugin-bridge-v1` `jarvis.trigger`
 * - Opened in a standalone browser window -> navigates to `#jarvis?prompt=...` deep link
 */

export const VERSION = '1.0.0' as const;
export const BRIDGE_PROTOCOL = 'czero-plugin-bridge-v1' as const;
export const BRIDGE_ACTION = 'jarvis.trigger' as const;
export const DEEP_LINK_HASH = '#jarvis' as const;
export const MAX_PROMPT_LENGTH = 4000;

export interface PluginJarvisTriggerOptions {
  prompt: string;
  label?: string;
  promptId?: string;
  packId?: string;
  packName?: string;
  /** Optional workbench origin (e.g. `http://127.0.0.1:4310`) when opened outside an iframe. */
  workbenchBaseUrl?: string;
  /** Milliseconds to wait for host bridge acknowledgment before falling back to deep link. */
  timeoutMs?: number;
}

export interface PluginJarvisTriggerResult {
  ok: boolean;
  transport: 'bridge' | 'deep-link' | 'none';
  deepLink?: string;
  error?: string;
}

function cleanParam(raw: unknown, maxLen: number): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const cleaned = raw.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim();
  if (!cleaned) return undefined;
  return cleaned.length > maxLen ? cleaned.slice(0, maxLen) : cleaned;
}

export function buildJarvisDeepLink(
  options: Pick<
    PluginJarvisTriggerOptions,
    'prompt' | 'label' | 'promptId' | 'packId' | 'packName'
  >,
  workbenchBaseUrl?: string
): string {
  const params = new URLSearchParams();
  const prompt = cleanParam(options?.prompt, MAX_PROMPT_LENGTH);
  if (prompt) params.set('prompt', prompt);
  const packId = cleanParam(options?.packId, 64);
  if (packId) params.set('packId', packId);
  const packName = cleanParam(options?.packName, 60);
  if (packName) params.set('packName', packName);
  const label = cleanParam(options?.label, 80);
  if (label) params.set('label', label);
  const promptId = cleanParam(options?.promptId, 64);
  if (promptId) params.set('promptId', promptId);

  const qs = params.toString();
  const hash = qs ? `${DEEP_LINK_HASH}?${qs}` : DEEP_LINK_HASH;
  if (!workbenchBaseUrl) return hash;
  const trimmed = workbenchBaseUrl.trim().replace(/#.*$/, '').replace(/\/+$/, '');
  return trimmed ? `${trimmed}/${hash}` : hash;
}

let reqSeq = 0;

/**
 * Triggers the workbench Jarvis assistant through the canonical substrate.
 * Inside a workbench iframe it uses `czero-plugin-bridge-v1` (`jarvis.trigger`);
 * outside an iframe it navigates to the canonical `#jarvis?prompt=...` deep link.
 */
export async function triggerJarvis(
  options: PluginJarvisTriggerOptions
): Promise<PluginJarvisTriggerResult> {
  const prompt = cleanParam(options?.prompt, MAX_PROMPT_LENGTH);
  if (!prompt) {
    return { ok: false, transport: 'none', error: 'Missing prompt text.' };
  }

  const label = cleanParam(options.label, 80);
  const promptId = cleanParam(options.promptId, 64);
  const packId = cleanParam(options.packId, 64);
  const packName = cleanParam(options.packName, 60);
  const deepLink = buildJarvisDeepLink(
    { prompt, label, promptId, packId, packName },
    options.workbenchBaseUrl
  );

  if (typeof window === 'undefined') {
    return { ok: false, transport: 'none', deepLink, error: 'Window is unavailable.' };
  }

  const inIframe = Boolean(window.parent && window.parent !== window);
  if (inIframe) {
    const requestId = `cz-jarvis-${Date.now()}-${++reqSeq}`;
    const timeoutMs =
      typeof options.timeoutMs === 'number' && options.timeoutMs > 0
        ? Math.min(options.timeoutMs, 10_000)
        : 2500;

    const bridgeOutcome = await new Promise<{ ok: boolean; error?: string }>((resolve) => {
      let settled = false;
      const finish = (outcome: { ok: boolean; error?: string }) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        window.removeEventListener('message', onMessage);
        resolve(outcome);
      };

      const onMessage = (event: MessageEvent) => {
        const msg = event.data as Record<string, unknown> | null;
        if (
          !msg ||
          typeof msg !== 'object' ||
          msg.protocol !== BRIDGE_PROTOCOL ||
          msg.type !== 'bridge:response' ||
          msg.requestId !== requestId
        ) {
          return;
        }
        if (msg.ok === true) {
          finish({ ok: true });
        } else {
          const errObj = msg.error as { message?: string } | undefined;
          finish({ ok: false, error: errObj?.message || 'Host rejected jarvis.trigger.' });
        }
      };

      const timer = window.setTimeout(() => {
        finish({ ok: false, error: 'Timed out waiting for workbench host bridge.' });
      }, timeoutMs);

      window.addEventListener('message', onMessage);
      try {
        window.parent.postMessage(
          {
            protocol: BRIDGE_PROTOCOL,
            type: 'bridge:request',
            requestId,
            action: BRIDGE_ACTION,
            params: {
              prompt,
              ...(label ? { label } : {}),
              ...(promptId ? { promptId } : {})
            }
          },
          '*'
        );
      } catch (err) {
        finish({
          ok: false,
          error: err instanceof Error ? err.message : 'postMessage failed.'
        });
      }
    });

    if (bridgeOutcome.ok) {
      return { ok: true, transport: 'bridge', deepLink };
    }
    if (!options.workbenchBaseUrl) {
      return {
        ok: false,
        transport: 'bridge',
        deepLink,
        error: bridgeOutcome.error
      };
    }
  }

  try {
    if (options.workbenchBaseUrl) {
      const opened = window.open(deepLink, '_blank', 'noopener,noreferrer');
      if (!opened) {
        window.location.assign(deepLink);
      }
    } else {
      window.location.hash = deepLink;
    }
    return { ok: true, transport: 'deep-link', deepLink };
  } catch (err) {
    return {
      ok: false,
      transport: 'deep-link',
      deepLink,
      error: err instanceof Error ? err.message : 'Deep-link navigation failed.'
    };
  }
}

/**
 * Copies an AI write prompt to the user's clipboard with graceful fallback inside
 * sandboxed iframes where `navigator.clipboard` may be restricted.
 */
export async function copyAiWritePrompt(text: string): Promise<boolean> {
  if (typeof text !== 'string' || !text.trim()) return false;
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback to execCommand below
  }
  if (typeof document === 'undefined') return false;
  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', 'true');
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    textarea.style.pointerEvents = 'none';
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

export function createPluginJarvisHelper(defaults?: {
  packId?: string;
  packName?: string;
  workbenchBaseUrl?: string;
}) {
  return {
    triggerJarvis(
      options: Omit<PluginJarvisTriggerOptions, 'packId' | 'packName' | 'workbenchBaseUrl'> & {
        packId?: string;
        packName?: string;
        workbenchBaseUrl?: string;
      }
    ) {
      return triggerJarvis({
        ...defaults,
        ...options
      });
    },
    buildJarvisDeepLink(
      options: Pick<PluginJarvisTriggerOptions, 'prompt' | 'label' | 'promptId'>
    ) {
      return buildJarvisDeepLink(
        {
          ...defaults,
          ...options
        },
        defaults?.workbenchBaseUrl
      );
    },
    copyAiWritePrompt
  };
}

export default {
  VERSION,
  BRIDGE_PROTOCOL,
  BRIDGE_ACTION,
  DEEP_LINK_HASH,
  triggerJarvis,
  copyAiWritePrompt,
  buildJarvisDeepLink,
  createPluginJarvisHelper
};
