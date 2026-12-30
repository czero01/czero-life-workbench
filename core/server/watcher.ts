import path from 'node:path';
import chokidar, { type FSWatcher } from 'chokidar';

export interface WorkbenchBroadcastEvent {
  reason: string;
  relPath: string | null;
  timestamp: string;
}

export interface SpaceWatcherOptions {
  spaceDir: string;
  debounceMs?: number;
  onBroadcast: (event: WorkbenchBroadcastEvent) => void;
}

export interface SpaceWatcherHandle {
  watcher: FSWatcher;
  ready: Promise<void>;
  scheduleBroadcast: (reason: string, relPath?: string | null) => void;
  close: () => Promise<void>;
}

export function isIgnoredWatchPath(filePath: string): boolean {
  const normalized = filePath.replace(/\\/g, '/');
  const segments = normalized.split('/');
  if (
    segments.includes('.backups') ||
    segments.includes('.secrets') ||
    segments.includes('.vault') ||
    segments.includes('.runtime') ||
    segments.includes('sync')
  ) {
    return true;
  }
  const baseName = path.posix.basename(normalized);
  const lowerBase = baseName.toLowerCase();
  if (
    baseName.startsWith('.tmp-') ||
    baseName.includes('.tmp-') ||
    baseName === 'chat-sessions.json' ||
    baseName === 'scheduler-state.json' ||
    lowerBase === 'bills.enc.json' ||
    lowerBase.endsWith('.vault.enc.json') ||
    lowerBase.endsWith('.bills.enc.json') ||
    /\.vault\.plain\.[a-z0-9]+$/.test(lowerBase) ||
    lowerBase.startsWith('czero-vault-plaintext-')
  ) {
    return true;
  }
  if (
    (baseName === 'index.sqlite' ||
      baseName.startsWith('index.sqlite-') ||
      baseName.startsWith('index.sqlite.') ||
      baseName === 'semantic-config.json') &&
    segments.includes('kb')
  ) {
    return true;
  }
  return false;
}

export function createSpaceWatcher(
  options: SpaceWatcherOptions
): SpaceWatcherHandle {
  const debounceMs = options.debounceMs ?? 120;
  let timer: NodeJS.Timeout | null = null;
  let closed = false;
  let pendingReason = 'fs-change';
  let pendingRelPath: string | null = null;

  const scheduleBroadcast = (reason: string, relPath: string | null = null): void => {
    if (closed) {
      return;
    }
    pendingReason = reason;
    pendingRelPath = relPath;
    if (timer) {
      clearTimeout(timer);
    }
    timer = setTimeout(() => {
      timer = null;
      if (closed) {
        return;
      }
      options.onBroadcast({
        reason: pendingReason,
        relPath: pendingRelPath,
        timestamp: new Date().toISOString()
      });
    }, debounceMs);
    timer.unref?.();
  };

  const watcher = chokidar.watch(options.spaceDir, {
    ignoreInitial: true,
    ignored: (filePath: string) => isIgnoredWatchPath(filePath)
  });

  const ready = new Promise<void>((resolve, reject) => {
    const onReady = () => {
      watcher.off('error', onError);
      resolve();
    };
    const onError = (err: unknown) => {
      watcher.off('ready', onReady);
      reject(err instanceof Error ? err : new Error(String(err)));
    };
    watcher.once('ready', onReady);
    watcher.once('error', onError);
  });

  watcher.on('all', (eventName, changedPath) => {
    if (isIgnoredWatchPath(changedPath)) {
      return;
    }
    const relPath = path.relative(options.spaceDir, changedPath) || null;
    if (eventName === 'addDir' && relPath && relPath.replace(/\\/g, '/') === 'kb') {
      return;
    }
    scheduleBroadcast(`fs:${eventName}`, relPath);
  });

  const close = async (): Promise<void> => {
    closed = true;
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    await watcher.close();
  };

  return {
    watcher,
    ready,
    scheduleBroadcast,
    close
  };
}
