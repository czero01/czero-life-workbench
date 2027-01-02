import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import { resolveAddonsDir, resolveSafeChild } from '../schema/paths.js';
import {
  DEFAULT_UPDATE_API_BASE_URL,
  extractTarGzSafe,
  sha256Hex
} from '../updater/index.js';
import type { AddonManifestEntry, UpdaterManager } from '../updater/index.js';
import {
  assertLocalOrLanRequest,
  assertLoopbackRequest,
  sendError,
  sendJson
} from './http-utils.js';

export type SupportedAddonId = 'voice-asr' | 'semantic-onnx';

export interface AddonStatusView {
  id: SupportedAddonId;
  name: string;
  description: string;
  ready: boolean;
  source: 'installed' | 'dev-local' | 'not-installed';
  canDownload: boolean;
  installing: boolean;
  approxDownloadBytes: number;
  version: string | null;
  lastError: string | null;
}

export interface AddonsRouteContext {
  repoRoot: string;
  spaceDir: string;
  addonsDir?: string;
  apiBaseUrl?: string;
  fetchFn?: typeof fetch;
  updaterManager?: UpdaterManager;
  resolveRemoteAddress?: (req: IncomingMessage) => string | undefined;
  onAddonStatusChanged?: (event: {
    id: SupportedAddonId;
    status: AddonStatusView;
    timestamp: string;
  }) => void;
}

const VOICE_ASR_FILES = new Map<
  string,
  { contentType: string; devRelSegments: string[] }
>([
  [
    'asr.wasm',
    {
      contentType: 'application/wasm',
      devRelSegments: ['node_modules', '@sherpaw', 'asr', 'dist', 'prebuilt', 'asr.wasm']
    }
  ],
  [
    'model.int8.onnx',
    {
      contentType: 'application/octet-stream',
      devRelSegments: ['node_modules', 'ptmaker-asr-zh-ctc', 'model.int8.onnx']
    }
  ],
  [
    'tokens.txt',
    {
      contentType: 'text/plain; charset=utf-8',
      devRelSegments: ['node_modules', 'ptmaker-asr-zh-ctc', 'tokens.txt']
    }
  ]
]);

function isSafeAddonArchivePath(relPath: string): boolean {
  const norm = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!norm || norm.includes('..') || norm.includes('\0')) return false;
  const segments = norm.split('/');
  for (const seg of segments) {
    if (seg === '.git' || seg === '.secrets' || seg === '.vault' || seg.endsWith('.pem')) {
      return false;
    }
  }
  return true;
}

export function createAddonsRouteHandler(ctx: AddonsRouteContext) {
  const addonsDir = ctx.addonsDir
    ? path.resolve(ctx.addonsDir)
    : resolveAddonsDir(ctx.spaceDir, ctx.repoRoot);
  const fetchFn = ctx.fetchFn ?? globalThis.fetch;
  const apiBaseUrl = (
    ctx.apiBaseUrl ??
    process.env.CZERO_UPDATE_API_BASE_URL ??
    DEFAULT_UPDATE_API_BASE_URL
  ).replace(/\/+$/, '');

  const installingIds = new Set<SupportedAddonId>();
  const lastErrors = new Map<SupportedAddonId, string | null>();

  const resolveVoiceAsrFilePath = (
    fileName: string
  ): { absPath: string; source: 'installed' | 'dev-local' } | null => {
    const spec = VOICE_ASR_FILES.get(fileName);
    if (!spec) return null;

    const installedPath = path.join(addonsDir, 'voice-asr', fileName);
    if (fsSync.existsSync(installedPath)) {
      return { absPath: installedPath, source: 'installed' };
    }

    const devPath = path.join(ctx.repoRoot, ...spec.devRelSegments);
    if (fsSync.existsSync(devPath)) {
      return { absPath: devPath, source: 'dev-local' };
    }

    return null;
  };

  const inspectVoiceAsrStatus = async (): Promise<AddonStatusView> => {
    let allInstalled = true;
    let allDevLocal = true;
    for (const [fileName, spec] of VOICE_ASR_FILES.entries()) {
      if (!fsSync.existsSync(path.join(addonsDir, 'voice-asr', fileName))) {
        allInstalled = false;
      }
      if (!fsSync.existsSync(path.join(ctx.repoRoot, ...spec.devRelSegments))) {
        allDevLocal = false;
      }
    }

    const source: AddonStatusView['source'] = allInstalled
      ? 'installed'
      : allDevLocal
        ? 'dev-local'
        : 'not-installed';
    const remoteAddon = await lookupRemoteAddon('voice-asr');

    return {
      id: 'voice-asr',
      name: '本地中文语音识别引擎',
      description: '离线 Zipformer CTC 普通话实时语音识别（约 25 MB，首次使用按需下载）',
      ready: source !== 'not-installed',
      source,
      canDownload: true,
      installing: installingIds.has('voice-asr'),
      approxDownloadBytes: remoteAddon?.fileSize ?? 26 * 1024 * 1024,
      version: remoteAddon?.version ?? (source !== 'not-installed' ? '1.0.0' : null),
      lastError: lastErrors.get('voice-asr') ?? null
    };
  };

  const inspectSemanticOnnxStatus = async (): Promise<AddonStatusView> => {
    const installedEntry = path.join(
      addonsDir,
      'semantic-onnx',
      'node_modules',
      '@huggingface',
      'transformers',
      'package.json'
    );
    const devEntry = path.join(
      ctx.repoRoot,
      'node_modules',
      '@huggingface',
      'transformers',
      'package.json'
    );

    const source: AddonStatusView['source'] = fsSync.existsSync(installedEntry)
      ? 'installed'
      : fsSync.existsSync(devEntry)
        ? 'dev-local'
        : 'not-installed';
    const remoteAddon = await lookupRemoteAddon('semantic-onnx');

    return {
      id: 'semantic-onnx',
      name: '本地语义向量检索运行时',
      description: 'ONNX 离线向量嵌入引擎（仅开启本地语义检索时按需下载）',
      ready: source !== 'not-installed',
      source,
      canDownload: true,
      installing: installingIds.has('semantic-onnx'),
      approxDownloadBytes: remoteAddon?.fileSize ?? 110 * 1024 * 1024,
      version: remoteAddon?.version ?? (source !== 'not-installed' ? '1.0.0' : null),
      lastError: lastErrors.get('semantic-onnx') ?? null
    };
  };

  const lookupRemoteAddon = async (
    addonId: SupportedAddonId
  ): Promise<AddonManifestEntry | null> => {
    if (!ctx.updaterManager) return null;
    try {
      const status = await ctx.updaterManager.getStatus();
      return status.availableAddons?.[addonId] ?? null;
    } catch {
      return null;
    }
  };

  const resolveAddonDownloadUrl = async (
    addonId: SupportedAddonId
  ): Promise<{ url: string; expectedSha256?: string; expectedSize?: number }> => {
    const remoteAddon = await lookupRemoteAddon(addonId);
    if (remoteAddon?.downloadUrl) {
      return {
        url: remoteAddon.downloadUrl,
        expectedSha256: remoteAddon.sha256,
        expectedSize: remoteAddon.fileSize
      };
    }

    const query = `kind=addon&id=${encodeURIComponent(addonId)}&platform=${encodeURIComponent(
      process.platform
    )}&arch=${encodeURIComponent(process.arch)}`;
    const resolveEndpoint = remoteAddon?.downloadPath
      ? `${apiBaseUrl}${remoteAddon.downloadPath.startsWith('/') ? '' : '/'}${remoteAddon.downloadPath}`
      : `${apiBaseUrl}/download?${query}`;

    const metaRes = await fetchFn(resolveEndpoint, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(15_000)
    });
    if (!metaRes.ok) {
      throw new Error(`无法获取扩展包下载地址（HTTP ${metaRes.status}）`);
    }
    const contentType = metaRes.headers.get('content-type') ?? '';
    if (contentType.includes('application/json')) {
      const json = (await metaRes.json()) as {
        ok?: boolean;
        downloadUrl?: string;
        sha256?: string;
        fileSize?: number;
      };
      if (!json.downloadUrl) {
        throw new Error('扩展包分发接口未返回有效下载地址。');
      }
      return {
        url: json.downloadUrl,
        expectedSha256: json.sha256 ?? remoteAddon?.sha256,
        expectedSize: json.fileSize ?? remoteAddon?.fileSize
      };
    }

    return {
      url: resolveEndpoint,
      expectedSha256: remoteAddon?.sha256,
      expectedSize: remoteAddon?.fileSize
    };
  };

  const installAddon = async (addonId: SupportedAddonId): Promise<AddonStatusView> => {
    if (installingIds.has(addonId)) {
      return addonId === 'voice-asr' ? inspectVoiceAsrStatus() : inspectSemanticOnnxStatus();
    }

    installingIds.add(addonId);
    lastErrors.set(addonId, null);
    try {
      const targetDir = resolveSafeChild(addonsDir, addonId);
      const tempDir = resolveSafeChild(
        addonsDir,
        `.tmp-${addonId}-${process.pid}-${Date.now()}`
      );
      await fs.mkdir(addonsDir, { recursive: true });

      try {
        const resolved = await resolveAddonDownloadUrl(addonId);
        const dlRes = await fetchFn(resolved.url, {
          signal: AbortSignal.timeout(180_000)
        });
        if (!dlRes.ok) {
          throw new Error(`扩展包下载失败（HTTP ${dlRes.status}）`);
        }
        const buf = Buffer.from(await dlRes.arrayBuffer());
        if (resolved.expectedSize && buf.length !== resolved.expectedSize) {
          throw new Error(
            `扩展包字节数不匹配（预期 ${resolved.expectedSize}，实际 ${buf.length}）`
          );
        }
        if (resolved.expectedSha256) {
          const actualHash = sha256Hex(buf).toLowerCase();
          if (actualHash !== resolved.expectedSha256.toLowerCase()) {
            throw new Error('扩展包 SHA-256 完整性校验失败，已中止安装。');
          }
        }

        await extractTarGzSafe(buf, tempDir, {
          allowPath: isSafeAddonArchivePath
        });

        if (addonId === 'voice-asr') {
          for (const requiredFile of VOICE_ASR_FILES.keys()) {
            if (!fsSync.existsSync(path.join(tempDir, requiredFile))) {
              throw new Error(`语音扩展包缺少必需文件：${requiredFile}`);
            }
          }
        }

        await fs.rm(targetDir, { recursive: true, force: true }).catch(() => undefined);
        await fs.rename(tempDir, targetDir);
      } catch (err) {
        await fs.rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
        throw err;
      }

      const nextStatus =
        addonId === 'voice-asr' ? await inspectVoiceAsrStatus() : await inspectSemanticOnnxStatus();
      ctx.onAddonStatusChanged?.({
        id: addonId,
        status: nextStatus,
        timestamp: new Date().toISOString()
      });
      return nextStatus;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      lastErrors.set(addonId, message);
      throw err;
    } finally {
      installingIds.delete(addonId);
    }
  };

  const handleRequest = async (
    req: IncomingMessage,
    res: ServerResponse,
    method: string,
    pathname: string
  ): Promise<boolean> => {
    if (pathname !== '/api/addons' && !pathname.startsWith('/api/addons/')) {
      return false;
    }

    // GET /api/addons/status -> list all on-demand heavy AI addons
    if (method === 'GET' && pathname === '/api/addons/status') {
      const access = assertLocalOrLanRequest(req, {
        resolveRemoteAddress: ctx.resolveRemoteAddress
      });
      if (!access.ok) {
        sendError(res, access.status, access.code, access.message);
        return true;
      }
      const [voiceAsr, semanticOnnx] = await Promise.all([
        inspectVoiceAsrStatus(),
        inspectSemanticOnnxStatus()
      ]);
      sendJson(res, 200, {
        ok: true,
        canMutate: access.isLoopback,
        addons: {
          'voice-asr': voiceAsr,
          'semantic-onnx': semanticOnnx
        }
      });
      return true;
    }

    // GET /api/addons/:id/status
    const statusMatch = /^\/api\/addons\/(voice-asr|semantic-onnx)\/status$/.exec(pathname);
    if (method === 'GET' && statusMatch) {
      const access = assertLocalOrLanRequest(req, {
        resolveRemoteAddress: ctx.resolveRemoteAddress
      });
      if (!access.ok) {
        sendError(res, access.status, access.code, access.message);
        return true;
      }
      const id = statusMatch[1] as SupportedAddonId;
      const status =
        id === 'voice-asr' ? await inspectVoiceAsrStatus() : await inspectSemanticOnnxStatus();
      sendJson(res, 200, { ok: true, ...status });
      return true;
    }

    // GET/HEAD /api/addons/voice-asr/:file -> stream local or downloaded voice ASR assets
    const voiceFileMatch = /^\/api\/addons\/voice-asr\/([a-zA-Z0-9._-]+)$/.exec(pathname);
    if ((method === 'GET' || method === 'HEAD') && voiceFileMatch) {
      const access = assertLocalOrLanRequest(req, {
        resolveRemoteAddress: ctx.resolveRemoteAddress
      });
      if (!access.ok) {
        sendError(res, access.status, access.code, access.message);
        return true;
      }
      const fileName = voiceFileMatch[1];
      const spec = VOICE_ASR_FILES.get(fileName);
      if (!spec) {
        sendError(res, 404, 'ADDON_ASSET_NOT_FOUND', `Unknown voice ASR asset: ${fileName}`);
        return true;
      }
      const resolved = resolveVoiceAsrFilePath(fileName);
      if (!resolved) {
        sendError(
          res,
          404,
          'VOICE_ADDON_NOT_INSTALLED',
          '本地中文语音引擎尚未下载，请先触发按需下载安装。'
        );
        return true;
      }
      const stat = await fs.stat(resolved.absPath);
      res.writeHead(200, {
        'Content-Type': spec.contentType,
        'Content-Length': stat.size,
        'Cache-Control': 'public, max-age=31536000, immutable',
        'X-CZero-Addon-Source': resolved.source
      });
      if (method === 'HEAD') {
        res.end();
        return true;
      }
      fsSync.createReadStream(resolved.absPath).pipe(res);
      return true;
    }

    // POST /api/addons/:id/install (loopback only)
    const installMatch = /^\/api\/addons\/(voice-asr|semantic-onnx)\/install$/.exec(pathname);
    if (method === 'POST' && installMatch) {
      const loopback = assertLoopbackRequest(req, {
        resolveRemoteAddress: ctx.resolveRemoteAddress
      });
      if (!loopback.ok) {
        sendError(res, loopback.status, loopback.code, loopback.message);
        return true;
      }
      const id = installMatch[1] as SupportedAddonId;
      try {
        const status = await installAddon(id);
        sendJson(res, 200, { ok: true, id, status });
      } catch (err) {
        sendError(
          res,
          502,
          'ADDON_INSTALL_FAILED',
          err instanceof Error ? err.message : '扩展包安装失败'
        );
      }
      return true;
    }

    sendError(res, 404, 'NOT_FOUND', `Unknown addons endpoint: ${method} ${pathname}`);
    return true;
  };

  return {
    addonsDir,
    handleRequest,
    inspectVoiceAsrStatus,
    inspectSemanticOnnxStatus
  };
}
