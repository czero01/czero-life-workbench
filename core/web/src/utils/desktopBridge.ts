/**
 * Thin zero-dependency frontend bridge for the Tauri v2 desktop shell.
 * Works safely in standard browsers (all calls degrade gracefully to no-ops)
 * and talks to the Rust shell via `window.__TAURI_INTERNALS__.invoke` when hosted
 * inside the native desktop client.
 */

export interface DesktopShellUpdateState {
  shellVersion: string;
  updateReady: boolean;
  downloading: boolean;
  pendingVersion: string | null;
  pendingNotes: string | null;
  autostartEnabled: boolean;
  closeToTray: boolean;
  spaceDir: string;
  runtimeDir: string;
  activeKernelVersion: string | null;
  pendingKernelVersion: string | null;
  isDevShell?: boolean;
  devRepoRoot?: string | null;
  devFrontendUrl?: string | null;
}

interface TauriInternalsLike {
  invoke?: <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
}

function getTauriInvoke(): TauriInternalsLike['invoke'] | null {
  if (typeof window === 'undefined') return null;
  const internals = (window as unknown as { __TAURI_INTERNALS__?: TauriInternalsLike })
    .__TAURI_INTERNALS__;
  return typeof internals?.invoke === 'function' ? internals.invoke.bind(internals) : null;
}

export function isTauriDesktop(): boolean {
  return getTauriInvoke() !== null;
}

export async function getDesktopShellStatus(): Promise<DesktopShellUpdateState | null> {
  const invoke = getTauriInvoke();
  if (!invoke) return null;
  try {
    return await invoke<DesktopShellUpdateState>('get_desktop_status');
  } catch {
    return null;
  }
}

export async function checkDesktopShellUpdate(): Promise<DesktopShellUpdateState | null> {
  const invoke = getTauriInvoke();
  if (!invoke) return null;
  try {
    return await invoke<DesktopShellUpdateState>('check_shell_update');
  } catch {
    return null;
  }
}

export async function installDesktopShellUpdate(): Promise<boolean> {
  const invoke = getTauriInvoke();
  if (!invoke) return false;
  await invoke('install_shell_update');
  return true;
}

export async function triggerDesktopKernelHotSwap(): Promise<boolean> {
  const invoke = getTauriInvoke();
  if (!invoke) return false;
  await invoke('apply_pending_kernel');
  return true;
}

export async function updateDesktopPreferences(patch: {
  autostartEnabled?: boolean;
  closeToTray?: boolean;
}): Promise<DesktopShellUpdateState | null> {
  const invoke = getTauriInvoke();
  if (!invoke) return null;
  return await invoke<DesktopShellUpdateState>('update_desktop_preferences', { patch });
}

export async function pickDesktopFolder(title?: string): Promise<string | null> {
  const invoke = getTauriInvoke();
  if (!invoke) return null;
  return await invoke<string | null>('pick_folder_dialog', { title: title ?? null });
}

export async function importLegacySpaceToDesktop(options: {
  sourceDir: string;
  mode: 'copy' | 'point';
}): Promise<{ ok: boolean; spaceDir: string; restarting: boolean }> {
  const invoke = getTauriInvoke();
  if (!invoke) {
    throw new Error('仅在 C-Zero 桌面客户端中支持导入旧版个人空间目录。');
  }
  return await invoke<{ ok: boolean; spaceDir: string; restarting: boolean }>(
    'import_legacy_space',
    {
      sourceDir: options.sourceDir,
      mode: options.mode
    }
  );
}

export async function openSpaceDirInFileManager(): Promise<boolean> {
  const invoke = getTauriInvoke();
  if (!invoke) return false;
  await invoke('open_space_dir');
  return true;
}

const ALLOWED_EXTERNAL_PROTOCOLS = new Set(['http:', 'https:', 'mailto:', 'tel:']);

/**
 * Resolves a raw link target against the current page URL and allows only safe
 * external schemes (`http:`, `https:`, `mailto:`, `tel:`). Rejects `about:blank`,
 * hash-only anchors (`#...`), `javascript:`, `file:`, `data:`, and `blob:`.
 */
export function resolveAllowedExternalUrl(
  rawUrl: string | URL | null | undefined,
  baseHref?: string
): string | null {
  if (rawUrl === null || rawUrl === undefined) return null;
  const trimmed =
    rawUrl instanceof URL ? rawUrl.href.trim() : String(rawUrl).trim();
  if (!trimmed || trimmed === 'about:blank' || trimmed.startsWith('#')) {
    return null;
  }
  const base =
    baseHref ??
    (typeof window !== 'undefined' && window.location?.href
      ? window.location.href
      : 'http://127.0.0.1/');
  try {
    const parsed = new URL(trimmed, base);
    if (!ALLOWED_EXTERNAL_PROTOCOLS.has(parsed.protocol)) {
      return null;
    }
    return parsed.href;
  } catch {
    return null;
  }
}

/**
 * Opens an external URL in the user's default system browser/app when running
 * inside the Tauri desktop shell (via `plugin:opener|open_url`), or via native
 * browser navigation when running in a standard web browser.
 */
export async function openExternalUrl(
  rawUrl: string | URL | null | undefined
): Promise<boolean> {
  const resolved = resolveAllowedExternalUrl(rawUrl);
  if (!resolved) return false;

  const invoke = getTauriInvoke();
  if (invoke) {
    try {
      await invoke('plugin:opener|open_url', { url: resolved });
      return true;
    } catch (err) {
      console.warn('[czero-desktop] failed to open external URL via Tauri opener:', resolved, err);
      return false;
    }
  }

  if (typeof window === 'undefined') return false;
  if (resolved.startsWith('mailto:') || resolved.startsWith('tel:')) {
    window.location.href = resolved;
    return true;
  }
  return window.open(resolved, '_blank', 'noopener,noreferrer') !== null;
}

function findAnchorFromMouseEvent(event: MouseEvent): HTMLAnchorElement | null {
  if (typeof event.composedPath === 'function') {
    for (const node of event.composedPath()) {
      if (
        node &&
        typeof node === 'object' &&
        'nodeName' in node &&
        String((node as Node).nodeName).toUpperCase() === 'A'
      ) {
        return node as HTMLAnchorElement;
      }
    }
  }
  const target = event.target as Element | null;
  return typeof target?.closest === 'function' ? target.closest('a[href]') : null;
}

function resolveAnchorExternalTarget(
  anchor: HTMLAnchorElement,
  options: { forceNewWindow: boolean }
): string | null {
  if (anchor.hasAttribute('download')) return null;
  const rawHref = anchor.getAttribute('href')?.trim() ?? '';
  if (!rawHref || rawHref.startsWith('#')) return null;

  const resolved = resolveAllowedExternalUrl(rawHref);
  if (!resolved) return null;

  const parsed = new URL(resolved);
  if (parsed.protocol === 'mailto:' || parsed.protocol === 'tel:') {
    return parsed.href;
  }

  const effectiveTarget = (
    anchor.getAttribute('target') ??
    anchor.ownerDocument?.querySelector('base[target]')?.getAttribute('target') ??
    ''
  )
    .trim()
    .toLowerCase();
  const wantsNewWindow =
    options.forceNewWindow ||
    effectiveTarget === '_blank' ||
    effectiveTarget === '_new';

  const currentOrigin =
    typeof window !== 'undefined' ? window.location?.origin ?? '' : '';
  const isCrossOrigin = Boolean(currentOrigin && parsed.origin !== currentOrigin);

  return wantsNewWindow || isCrossOrigin ? parsed.href : null;
}

/**
 * Installs a desktop-only capture-phase link & `window.open` interceptor when
 * running inside the Tauri WebView.
 *
 * Why capture phase + `window.open` wrapper:
 * - React modals, drawers, and cards call `e.stopPropagation()`, which stops
 *   native click bubbling before reaching `window` (defeating `tauri-plugin-opener`'s
 *   default bubbling listener on `#root`-delegated clicks).
 * - Capture-phase `preventDefault()` lets React's own `onClick` handlers (like
 *   toast dismiss or card event guards) continue running while guaranteeing links
 *   open in the user's system browser exactly once (and preventing double-open
 *   on both older v1.0.0 shells and newer shells).
 * - Wrapping `window.open` ensures programmatic openers (`PluginContextMenu`,
 *   `ObsidianWorkspace`, plugins, etc.) also invoke the default system browser.
 */
export function installDesktopExternalLinkInterceptor(): () => void {
  if (typeof window === 'undefined' || typeof document === 'undefined' || !isTauriDesktop()) {
    return () => {};
  }

  const handleClick = (event: MouseEvent) => {
    if (event.defaultPrevented || event.button !== 0 || event.altKey) return;
    const anchor = findAnchorFromMouseEvent(event);
    if (!anchor) return;

    const externalUrl = resolveAnchorExternalTarget(anchor, {
      forceNewWindow: Boolean(event.metaKey || event.ctrlKey || event.shiftKey)
    });
    if (!externalUrl) return;

    event.preventDefault();
    void openExternalUrl(externalUrl);
  };

  const handleAuxClick = (event: MouseEvent) => {
    if (event.defaultPrevented || event.button !== 1) return;
    const anchor = findAnchorFromMouseEvent(event);
    if (!anchor) return;

    const externalUrl = resolveAnchorExternalTarget(anchor, {
      forceNewWindow: true
    });
    if (!externalUrl) return;

    event.preventDefault();
    void openExternalUrl(externalUrl);
  };

  document.addEventListener('click', handleClick, true);
  document.addEventListener('auxclick', handleAuxClick, true);

  const originalWindowOpen = window.open;
  const wrappedWindowOpen: typeof window.open = (url, target, features) => {
    const resolved = resolveAllowedExternalUrl(url);
    if (resolved) {
      void openExternalUrl(resolved);
      return null;
    }
    return typeof originalWindowOpen === 'function'
      ? originalWindowOpen.call(window, url, target, features)
      : null;
  };
  window.open = wrappedWindowOpen;

  return () => {
    document.removeEventListener('click', handleClick, true);
    document.removeEventListener('auxclick', handleAuxClick, true);
    if (window.open === wrappedWindowOpen) {
      window.open = originalWindowOpen;
    }
  };
}

/**
 * Reports user interaction, unsaved editor/form state, and active voice calls
 * to `POST /api/updater/client-activity` so the Tauri Rust supervisor only
 * performs automatic zero-interruption A/B kernel hot-swaps when truly safe.
 */
export function startClientActivityHeartbeat(options?: {
  isBusy?: () => { hasUnsavedEdits?: boolean; voiceActive?: boolean };
  intervalMs?: number;
}): () => void {
  // Only run the activity heartbeat when hosted inside the native Tauri desktop shell
  // so standard browser views & read-only sessions emit zero extra POST traffic.
  if (typeof window === 'undefined' || !isTauriDesktop()) return () => {};
  let lastInteractionAt = Date.now();
  let lastSentAt = 0;

  const markInteracted = () => {
    lastInteractionAt = Date.now();
  };

  const hasFocusedEditableInput = (): boolean => {
    const el = document.activeElement as HTMLElement | null;
    if (!el) return false;
    const tag = el.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA') {
      const input = el as HTMLInputElement | HTMLTextAreaElement;
      return !input.readOnly && !input.disabled && input.value.length > 0;
    }
    return Boolean(el.isContentEditable || el.closest('.cm-editor'));
  };

  const sendHeartbeat = () => {
    const now = Date.now();
    if (now - lastSentAt < 10_000) return;
    lastSentAt = now;
    const custom = options?.isBusy?.() ?? {};
    const payload = {
      hasUnsavedEdits: Boolean(custom.hasUnsavedEdits || hasFocusedEditableInput()),
      voiceActive: Boolean(custom.voiceActive),
      lastInteractionAt
    };
    void fetch('/api/updater/client-activity', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      keepalive: true
    }).catch(() => undefined);
  };

  window.addEventListener('pointerdown', markInteracted, { passive: true });
  window.addEventListener('keydown', markInteracted, { passive: true });
  window.addEventListener('wheel', markInteracted, { passive: true });

  const interval = window.setInterval(sendHeartbeat, options?.intervalMs ?? 30_000);
  sendHeartbeat();

  return () => {
    window.removeEventListener('pointerdown', markInteracted);
    window.removeEventListener('keydown', markInteracted);
    window.removeEventListener('wheel', markInteracted);
    window.clearInterval(interval);
  };
}
