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
