export interface PluginQuickActionEvent {
  seq: number;
  pluginId: string;
  actionId: string;
  payload?: Record<string, unknown>;
  issuedAt: number;
}

export type PluginQuickActionListener = (event: PluginQuickActionEvent) => void;

export interface SubscribePluginQuickActionOptions {
  /** Optional filter so container hosts (e.g. `workspace:*`) never consume domain actions meant for lazy children. */
  match?: (actionId: string) => boolean;
}

interface SubscriberEntry {
  listener: PluginQuickActionListener;
  match: (actionId: string) => boolean;
}

const listeners = new Map<string, Set<SubscriberEntry>>();
const pendingByPlugin = new Map<string, PluginQuickActionEvent>();
const PENDING_TTL_MS = 5000;
let seqCounter = 0;

function isFresh(event: PluginQuickActionEvent): boolean {
  return Date.now() - event.issuedAt <= PENDING_TTL_MS;
}

/**
 * Dispatches a plugin-scoped quick action command (e.g. from the sidebar right-click
 * context menu). If no matching listener is mounted yet (for example, navigating to a
 * lazy-loaded workspace or opening a cabin drawer), the latest command is buffered
 * briefly and delivered once a matching listener commits.
 */
export function dispatchPluginQuickAction(
  pluginId: string,
  actionId: string,
  payload?: Record<string, unknown>
): PluginQuickActionEvent {
  const event: PluginQuickActionEvent = {
    seq: ++seqCounter,
    pluginId,
    actionId,
    ...(payload ? { payload } : {}),
    issuedAt: Date.now()
  };

  const bucket = listeners.get(pluginId);
  const matched = bucket
    ? Array.from(bucket).filter((entry) => entry.match(actionId))
    : [];

  if (matched.length > 0) {
    pendingByPlugin.delete(pluginId);
    for (const entry of matched) {
      try {
        entry.listener(event);
      } catch {
        // Isolate subscriber errors so sibling listeners still receive the command
      }
    }
  } else {
    pendingByPlugin.set(pluginId, event);
  }

  return event;
}

/**
 * Subscribes a mounted plugin workspace or card view to quick-action commands for
 * `pluginId`. Automatically flushes a fresh pending matching command once the
 * component settles (StrictMode double-mount safe).
 */
export function subscribePluginQuickAction(
  pluginId: string,
  listener: PluginQuickActionListener,
  options?: SubscribePluginQuickActionOptions
): () => void {
  let bucket = listeners.get(pluginId);
  if (!bucket) {
    bucket = new Set();
    listeners.set(pluginId, bucket);
  }
  const entry: SubscriberEntry = {
    listener,
    match: options?.match ?? (() => true)
  };
  bucket.add(entry);

  const pending = pendingByPlugin.get(pluginId);
  if (pending && entry.match(pending.actionId)) {
    if (!isFresh(pending)) {
      pendingByPlugin.delete(pluginId);
    } else {
      const targetSeq = pending.seq;
      // Deliver on microtask only if still pending & this entry is still mounted
      // (survives React StrictMode's synchronous mount -> unmount -> remount cycle).
      queueMicrotask(() => {
        const currentBucket = listeners.get(pluginId);
        if (!currentBucket?.has(entry)) return;
        const latest = pendingByPlugin.get(pluginId);
        if (!latest || latest.seq !== targetSeq || !isFresh(latest)) return;
        pendingByPlugin.delete(pluginId);
        try {
          entry.listener(latest);
        } catch {
          // ignore
        }
      });
    }
  }

  return () => {
    const current = listeners.get(pluginId);
    if (!current) return;
    current.delete(entry);
    if (current.size === 0) {
      listeners.delete(pluginId);
    }
  };
}

/** Test helper to clear listeners and queued actions between specs. */
export function __resetPluginQuickActionBusForTests(): void {
  listeners.clear();
  pendingByPlugin.clear();
  seqCounter = 0;
}
