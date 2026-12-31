import path from 'node:path';

/**
 * Single Source of Truth for local-only directories and file-type exclusions
 * shared across Feishu Cloud Sync, local upgrade snapshots, and space watchers.
 *
 * Architectural Rule:
 * Large local assets (downloaded videos, audios, media caches, archives, model weights)
 * MUST remain strictly local under `my-space/media/` and MUST NEVER be uploaded to
 * Feishu Cloud Drive, copied into pre-upgrade snapshots, or trigger live sync loops.
 */

export const LOCAL_ONLY_MEDIA_DIR_NAME = 'media' as const;

export const FEISHU_SYNC_EXCLUDED_DIRS = [
  '.secrets',
  '.vault',
  '.backups',
  '.runtime',
  'sync',
  LOCAL_ONLY_MEDIA_DIR_NAME
] as const;

const FEISHU_SYNC_EXCLUDED_DIR_SET = new Set<string>(FEISHU_SYNC_EXCLUDED_DIRS);

export const FEISHU_SYNC_EXCLUDED_EXTENSION_GROUPS = {
  video: [
    '.mp4',
    '.mov',
    '.mkv',
    '.avi',
    '.webm',
    '.flv',
    '.m4v',
    '.wmv',
    '.ts',
    '.m3u8',
    '.3gp',
    '.mpeg',
    '.mpg'
  ],
  audio: [
    '.mp3',
    '.wav',
    '.m4a',
    '.flac',
    '.aac',
    '.ogg',
    '.opus',
    '.wma',
    '.aiff'
  ],
  archivesAndInstallers: [
    '.zip',
    '.tar',
    '.gz',
    '.tgz',
    '.7z',
    '.rar',
    '.bz2',
    '.xz',
    '.dmg',
    '.iso',
    '.pkg',
    '.deb',
    '.rpm',
    '.exe',
    '.msi',
    '.apk',
    '.ipa'
  ],
  heavyMediaAndModels: [
    '.psd',
    '.ai',
    '.sketch',
    '.fig',
    '.raw',
    '.cr2',
    '.nef',
    '.arw',
    '.dng',
    '.heic',
    '.heif',
    '.tif',
    '.tiff',
    '.bmp',
    '.pdf',
    '.bin',
    '.onnx',
    '.gguf',
    '.safetensors',
    '.pt',
    '.pth',
    '.ckpt',
    '.sqlite',
    '.sqlite-wal',
    '.sqlite-shm',
    '.db'
  ]
} as const;

export const DEFAULT_FEISHU_SYNC_EXCLUDED_EXTENSIONS: readonly string[] = [
  ...FEISHU_SYNC_EXCLUDED_EXTENSION_GROUPS.video,
  ...FEISHU_SYNC_EXCLUDED_EXTENSION_GROUPS.audio,
  ...FEISHU_SYNC_EXCLUDED_EXTENSION_GROUPS.archivesAndInstallers,
  ...FEISHU_SYNC_EXCLUDED_EXTENSION_GROUPS.heavyMediaAndModels
];

const DEFAULT_EXCLUDED_EXTENSION_SET = new Set<string>(
  DEFAULT_FEISHU_SYNC_EXCLUDED_EXTENSIONS
);

/**
 * Normalizes a file extension token (e.g. "MP4" or ".mp4") to lowercase ".ext".
 * Returns null if the token is empty or unsafe.
 */
export function normalizeSyncExtension(raw: string): string | null {
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return null;
  const withDot = trimmed.startsWith('.') ? trimmed : `.${trimmed}`;
  if (!/^\.[a-z0-9][a-z0-9._-]{0,23}$/.test(withDot)) {
    return null;
  }
  return withDot;
}

export function normalizeSyncExcludedExtensions(
  extensions?: readonly string[]
): string[] {
  if (!extensions || extensions.length === 0) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of extensions) {
    if (typeof raw !== 'string') continue;
    const norm = normalizeSyncExtension(raw);
    if (!norm || seen.has(norm)) continue;
    seen.add(norm);
    out.push(norm);
  }
  return out;
}

function extractEffectiveExtension(filePathOrName: string): string {
  const normalized = filePathOrName.replace(/\\/g, '/').trim().toLowerCase();
  const base = path.posix.basename(normalized);
  if (!base) return '';
  if (base.endsWith('.sqlite-wal')) return '.sqlite-wal';
  if (base.endsWith('.sqlite-shm')) return '.sqlite-shm';
  if (base.endsWith('.tar.gz')) return '.gz';
  return path.posix.extname(base);
}

/**
 * Checks whether a file path or filename matches the mandatory built-in excluded
 * file-type list (video, audio, archives, heavy media/models) or optional user-supplied extensions.
 */
export function isSyncExcludedExtension(
  filePathOrName: string,
  extraExcludedExtensions?: readonly string[]
): boolean {
  const ext = extractEffectiveExtension(filePathOrName);
  if (!ext) return false;
  if (DEFAULT_EXCLUDED_EXTENSION_SET.has(ext)) {
    return true;
  }
  if (extraExcludedExtensions && extraExcludedExtensions.length > 0) {
    for (const raw of extraExcludedExtensions) {
      const norm = normalizeSyncExtension(raw);
      if (norm && norm === ext) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Checks whether a space-relative path belongs to a local-only directory
 * (such as `media/`, `.runtime/`, `.secrets/`, `.vault/`, `.backups/`, `sync/`).
 */
export function isLocalOnlySpacePath(relPath: string): boolean {
  const norm = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!norm) return false;
  const segs = norm.split('/').filter(Boolean);
  return segs.some((seg) => FEISHU_SYNC_EXCLUDED_DIR_SET.has(seg));
}

export interface FeishuSyncExclusionCheckResult {
  excluded: boolean;
  reason?: 'local_only_dir' | 'excluded_extension' | 'temp_or_hidden';
  matchedExtension?: string;
}

/**
 * Evaluates whether a space-relative path MUST be excluded from Feishu Cloud Sync.
 * Applied uniformly to core snapshots, KB buckets, and binary assets.
 */
export function shouldExcludeFromFeishuSync(
  relPath: string,
  options?: { extraExcludedExtensions?: readonly string[] }
): FeishuSyncExclusionCheckResult {
  const norm = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!norm || norm.includes('..')) {
    return { excluded: true, reason: 'temp_or_hidden' };
  }
  const segs = norm.split('/').filter(Boolean);
  if (segs.length === 0) {
    return { excluded: true, reason: 'temp_or_hidden' };
  }
  const base = segs[segs.length - 1];
  if (base.startsWith('.tmp-') || base.includes('.tmp-') || base === '.DS_Store') {
    return { excluded: true, reason: 'temp_or_hidden' };
  }
  if (segs.some((seg) => FEISHU_SYNC_EXCLUDED_DIR_SET.has(seg))) {
    return { excluded: true, reason: 'local_only_dir' };
  }
  if (isSyncExcludedExtension(base, options?.extraExcludedExtensions)) {
    return {
      excluded: true,
      reason: 'excluded_extension',
      matchedExtension: extractEffectiveExtension(base)
    };
  }
  return { excluded: false };
}
