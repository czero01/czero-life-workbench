import {
  CORE_VAULT_PLUGIN_ID,
  VAULT_PLUGIN_CABIN_ID,
  extractPluginIdFromCabin,
  type CabinId
} from '../types/v2.js';
import {
  type NormalizedJarvisTriggerPayload,
  parseJarvisDeepLinkParams
} from './jarvisTrigger.js';

export type HashSettingsAnchor = 'feishu-sync' | 'notifications' | 'settings/agents' | 'settings/system';
export type HashOverlay = 'jarvis' | 'tour' | 'onboarding';
export type HashVaultSection = 'entries' | 'bills';

export interface HashPackDrawerTarget {
  packId: string;
  cardId?: string;
}

export interface HashPackManagerTarget {
  targetId?: string;
}

export interface ParsedHashRoute {
  /** Normalized route path without leading '#' or leading/trailing '/'. */
  raw: string;
  /** False for unknown / foreign in-page DOM anchors (e.g. #obs-fn-1). */
  recognized: boolean;
  /** True when the hash explicitly names a top-level cabin (false for layered drawers/overlays). */
  hasExplicitCabin: boolean;
  /** Target cabin when hasExplicitCabin is true; defaults to 'desk' otherwise. */
  cabin: CabinId;
  settingsAnchor?: HashSettingsAnchor;
  vaultSection?: HashVaultSection;
  packDrawer?: HashPackDrawerTarget;
  packManager?: HashPackManagerTarget;
  overlay?: HashOverlay;
  /** Populated when opening `#jarvis?prompt=...` deep links. Always clamped to `mode: "prefill"`. */
  jarvisTrigger?: NormalizedJarvisTriggerPayload;
}

export interface SerializableHashRouteState {
  activeCabin: CabinId;
  settingsAnchor?: HashSettingsAnchor | null;
  vaultSection?: HashVaultSection;
  packDrawer?: HashPackDrawerTarget | null;
  packManager?: HashPackManagerTarget | null;
}

function safeDecodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment).trim();
  } catch {
    return segment.trim();
  }
}

function normalizeHashBody(hash: string): string {
  let body = hash.trim();
  if (body.startsWith('#')) body = body.slice(1);
  body = body.trim();
  while (body.startsWith('/')) body = body.slice(1);
  while (body.endsWith('/')) body = body.slice(0, -1);
  return body;
}

export function parseHashRoute(hash: string): ParsedHashRoute {
  const raw = normalizeHashBody(hash);

  if (!raw || raw === 'desk') {
    return {
      raw,
      recognized: true,
      hasExplicitCabin: true,
      cabin: 'desk'
    };
  }

  if (raw === 'knowledge') {
    return {
      raw,
      recognized: true,
      hasExplicitCabin: true,
      cabin: 'knowledge'
    };
  }

  if (raw === 'connectors') {
    return {
      raw,
      recognized: true,
      hasExplicitCabin: true,
      cabin: 'connectors'
    };
  }

  if (
    raw === 'vault' ||
    raw === 'vault/entries' ||
    raw === `plugin/${CORE_VAULT_PLUGIN_ID}` ||
    raw === `plugin/${CORE_VAULT_PLUGIN_ID}/entries`
  ) {
    return {
      raw,
      recognized: true,
      hasExplicitCabin: true,
      cabin: VAULT_PLUGIN_CABIN_ID,
      vaultSection: 'entries'
    };
  }

  if (raw === 'vault/bills' || raw === `plugin/${CORE_VAULT_PLUGIN_ID}/bills`) {
    return {
      raw,
      recognized: true,
      hasExplicitCabin: true,
      cabin: VAULT_PLUGIN_CABIN_ID,
      vaultSection: 'bills'
    };
  }

  if (raw === 'autopilot' || raw === 'settings') {
    return {
      raw,
      recognized: true,
      hasExplicitCabin: true,
      cabin: 'autopilot'
    };
  }

  if (raw === 'feishu-sync' || raw === 'notifications' || raw === 'settings/agents' || raw === 'settings/system') {
    return { raw, recognized: true, hasExplicitCabin: true, cabin: 'autopilot', settingsAnchor: raw };
  }

  if (raw.startsWith('plugin/')) {
    const pluginId = safeDecodeSegment(raw.slice('plugin/'.length));
    if (pluginId) {
      return {
        raw,
        recognized: true,
        hasExplicitCabin: true,
        cabin: `plugin:${pluginId}`
      };
    }
  }

  if (raw.startsWith('pack/')) {
    const rest = raw.slice('pack/'.length);
    const parts = rest.split('/').filter(Boolean);
    const packId = parts[0] ? safeDecodeSegment(parts[0]) : '';
    const cardId = parts[1] ? safeDecodeSegment(parts[1]) : undefined;
    if (packId) {
      return {
        raw,
        recognized: true,
        hasExplicitCabin: false,
        cabin: 'desk',
        packDrawer: cardId ? { packId, cardId } : { packId }
      };
    }
  }

  if (raw === 'plugins') {
    return {
      raw,
      recognized: true,
      hasExplicitCabin: false,
      cabin: 'desk',
      packManager: {}
    };
  }

  if (raw.startsWith('plugins/')) {
    const targetId = safeDecodeSegment(raw.slice('plugins/'.length));
    return {
      raw,
      recognized: true,
      hasExplicitCabin: false,
      cabin: 'desk',
      packManager: targetId ? { targetId } : {}
    };
  }

  if (raw === 'jarvis' || raw.startsWith('jarvis?')) {
    const queryIndex = raw.indexOf('?');
    const jarvisTrigger =
      queryIndex >= 0 ? parseJarvisDeepLinkParams(raw.slice(queryIndex + 1)) : null;
    return {
      raw,
      recognized: true,
      hasExplicitCabin: false,
      cabin: 'desk',
      overlay: 'jarvis',
      ...(jarvisTrigger ? { jarvisTrigger } : {})
    };
  }

  if (raw === 'tour' || raw === 'onboarding') {
    return {
      raw,
      recognized: true,
      hasExplicitCabin: false,
      cabin: 'desk',
      overlay: raw
    };
  }

  return {
    raw,
    recognized: false,
    hasExplicitCabin: false,
    cabin: 'desk'
  };
}

export function serializeHashRoute(state: SerializableHashRouteState): string {
  if (state.packManager) {
    return state.packManager.targetId
      ? `#plugins/${encodeURIComponent(state.packManager.targetId)}`
      : '#plugins';
  }

  if (state.packDrawer?.packId) {
    const base = `#pack/${encodeURIComponent(state.packDrawer.packId)}`;
    return state.packDrawer.cardId
      ? `${base}/${encodeURIComponent(state.packDrawer.cardId)}`
      : base;
  }

  const pluginId = extractPluginIdFromCabin(state.activeCabin);
  if (pluginId) {
    if (pluginId === CORE_VAULT_PLUGIN_ID && state.vaultSection === 'bills') {
      return '#vault/bills';
    }
    return `#plugin/${encodeURIComponent(pluginId)}`;
  }

  switch (state.activeCabin) {
    case 'knowledge':
      return '#knowledge';
    case 'connectors':
      return '#connectors';
    case 'autopilot':
      return state.settingsAnchor ? `#${state.settingsAnchor}` : '#autopilot';
    case 'desk':
    default:
      return '';
  }
}

export function isKnownHashRoute(hash: string): boolean {
  return parseHashRoute(hash).recognized;
}

export function readCurrentHashRoute(): ParsedHashRoute {
  if (typeof window === 'undefined') {
    return parseHashRoute('');
  }
  return parseHashRoute(window.location.hash);
}

export function writeWindowHash(targetHash: string, mode: 'push' | 'replace' = 'push'): void {
  if (typeof window === 'undefined' || !window.history) return;
  const normalized = targetHash && !targetHash.startsWith('#') ? `#${targetHash}` : targetHash;
  if (window.location.hash === normalized) return;
  const nextUrl = `${window.location.pathname}${window.location.search}${normalized}`;
  if (mode === 'push') {
    window.history.pushState(null, '', nextUrl);
  } else {
    window.history.replaceState(window.history.state, '', nextUrl);
  }
}
