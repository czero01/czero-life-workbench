import type { AttachedKbSnippet } from '../types/v2.js';

/**
 * Canonical Jarvis Trigger Foundation (`czero-jarvis-trigger-v1`).
 *
 * Single unified substrate for triggering and navigating to Jarvis from:
 * - Built-in core plugins & molds cabins (`PluginAiActionBar`)
 * - Sandboxed `local-bundle` & embedded `remote-url` iframes (`czero-plugin-bridge-v1` -> `jarvis.trigger`)
 * - Direct deep links & external windows (`#jarvis?prompt=...&packId=...&label=...`)
 */

export const JARVIS_TRIGGER_EVENT = 'czero:jarvis:trigger' as const;
export const JARVIS_BRIDGE_ACTION = 'jarvis.trigger' as const;
export const JARVIS_DEEP_LINK_HASH = '#jarvis' as const;
export const MAX_JARVIS_PROMPT_LENGTH = 4000;

export type JarvisTriggerMode = 'prefill' | 'send';

export type JarvisTriggerSource =
  | 'plugin-action-bar'
  | 'builtin-workspace'
  | 'bridge-iframe'
  | 'deep-link'
  | 'ui';

export interface JarvisTriggerPayload {
  prompt: string;
  label?: string;
  packId?: string;
  packName?: string;
  promptId?: string;
  /**
   * - `prefill` (default): open Jarvis and populate the composer without auto-sending.
   * - `send`: trusted internal trigger only; untrusted iframe/deep-link callers are always clamped to `prefill`.
   */
  mode?: JarvisTriggerMode;
  source?: JarvisTriggerSource;
  snippets?: AttachedKbSnippet[];
}

export interface NormalizedJarvisTriggerPayload {
  prompt: string;
  label?: string;
  packId?: string;
  packName?: string;
  promptId?: string;
  mode: JarvisTriggerMode;
  source: JarvisTriggerSource;
  snippets?: AttachedKbSnippet[];
}

export interface PendingJarvisPrompt {
  id: number;
  prompt: string;
  label?: string;
  packId?: string;
  packName?: string;
  promptId?: string;
  mode?: JarvisTriggerMode;
  source?: JarvisTriggerSource;
}

function cleanText(raw: unknown, maxLen: number): string | undefined {
  if (typeof raw !== 'string') return undefined;
  // Strip control characters except tab / newline / carriage return
  const cleaned = raw.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim();
  if (!cleaned) return undefined;
  return cleaned.length > maxLen ? cleaned.slice(0, maxLen) : cleaned;
}

export function normalizeJarvisTriggerPayload(
  raw: JarvisTriggerPayload,
  options?: {
    forcePrefill?: boolean;
    overridePackId?: string;
    overridePackName?: string;
    defaultSource?: JarvisTriggerSource;
  }
): NormalizedJarvisTriggerPayload | null {
  const prompt = cleanText(raw?.prompt, MAX_JARVIS_PROMPT_LENGTH);
  if (!prompt) return null;

  const packId = cleanText(options?.overridePackId ?? raw.packId, 64);
  const packName = cleanText(options?.overridePackName ?? raw.packName, 60);
  const label = cleanText(raw.label, 80);
  const promptId = cleanText(raw.promptId, 64);
  const mode: JarvisTriggerMode =
    options?.forcePrefill || raw.mode !== 'send' ? 'prefill' : 'send';
  const source: JarvisTriggerSource =
    raw.source ?? options?.defaultSource ?? 'ui';

  return {
    prompt,
    ...(label ? { label } : {}),
    ...(packId ? { packId } : {}),
    ...(packName ? { packName } : {}),
    ...(promptId ? { promptId } : {}),
    mode,
    source,
    ...(raw.snippets && raw.snippets.length > 0 ? { snippets: raw.snippets } : {})
  };
}

/**
 * Fires the canonical workbench Jarvis trigger event so App.tsx opens Jarvis,
 * closes any blocking drawer, and populates (or sends) the prompt consistently.
 */
export function triggerJarvis(payload: JarvisTriggerPayload): boolean {
  const normalized = normalizeJarvisTriggerPayload(payload);
  if (!normalized || typeof window === 'undefined') {
    return false;
  }
  const event = new CustomEvent<NormalizedJarvisTriggerPayload>(JARVIS_TRIGGER_EVENT, {
    detail: normalized
  });
  window.dispatchEvent(event);
  return true;
}

export function subscribeJarvisTrigger(
  listener: (payload: NormalizedJarvisTriggerPayload) => void
): () => void {
  if (typeof window === 'undefined') {
    return () => undefined;
  }
  const handler = (event: Event) => {
    const detail = (event as CustomEvent<NormalizedJarvisTriggerPayload>).detail;
    if (!detail || typeof detail !== 'object' || typeof detail.prompt !== 'string') {
      return;
    }
    const normalized = normalizeJarvisTriggerPayload(detail);
    if (normalized) {
      listener(normalized);
    }
  };
  window.addEventListener(JARVIS_TRIGGER_EVENT, handler);
  return () => window.removeEventListener(JARVIS_TRIGGER_EVENT, handler);
}

/**
 * Builds a canonical hash deep link (`#jarvis?prompt=...`) that opens Jarvis
 * and safely pre-fills the prompt from external tabs, remote-url plugins, or bookmarks.
 */
export function buildJarvisDeepLink(
  payload: Omit<JarvisTriggerPayload, 'snippets' | 'mode'>,
  baseUrl?: string
): string {
  const normalized = normalizeJarvisTriggerPayload(payload, { forcePrefill: true });
  const params = new URLSearchParams();
  if (normalized) {
    params.set('prompt', normalized.prompt);
    if (normalized.packId) params.set('packId', normalized.packId);
    if (normalized.packName) params.set('packName', normalized.packName);
    if (normalized.label) params.set('label', normalized.label);
    if (normalized.promptId) params.set('promptId', normalized.promptId);
  }
  const query = params.toString();
  const hash = query ? `${JARVIS_DEEP_LINK_HASH}?${query}` : JARVIS_DEEP_LINK_HASH;
  if (!baseUrl) return hash;
  const trimmedBase = baseUrl.trim().replace(/#.*$/, '').replace(/\/+$/, '');
  return trimmedBase ? `${trimmedBase}/${hash}` : hash;
}

/**
 * Parses query parameters from `#jarvis?...` deep links.
 * Always enforces `mode: "prefill"` so external links cannot silently auto-run agent turns.
 */
export function parseJarvisDeepLinkParams(
  queryString: string
): NormalizedJarvisTriggerPayload | null {
  if (!queryString || !queryString.trim()) return null;
  const params = new URLSearchParams(
    queryString.startsWith('?') ? queryString.slice(1) : queryString
  );
  const prompt = params.get('prompt') ?? params.get('q') ?? '';
  if (!prompt.trim()) return null;
  return normalizeJarvisTriggerPayload(
    {
      prompt,
      label: params.get('label') ?? undefined,
      packId: params.get('packId') ?? params.get('pluginId') ?? undefined,
      packName: params.get('packName') ?? undefined,
      promptId: params.get('promptId') ?? undefined,
      source: 'deep-link',
      mode: 'prefill'
    },
    { forcePrefill: true, defaultSource: 'deep-link' }
  );
}
