import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildMcpConfigJson,
  buildOpenCodeMcpOverlay,
  resolveMcpEntrypoint,
  resolveMcpNodeCommand
} from '../core/agent-bridge/adapters.js';
import { buildCodexTomlBlock } from '../core/agent-bridge/linker.js';
import {
  listAvailablePluginsWithWarnings,
  listAvailableThemes,
  resolveInstalledAssetsDir
} from '../core/schema/index.js';
import { createWorkbenchServer } from '../core/server/app.js';
import {
  ensureDesktopRuntimeLayout,
  isBadKernelVersion,
  packTarGzEntries,
  promotePendingSlot,
  pruneOldKernelSlots,
  readActiveSlot,
  readPendingSlot,
  rollbackActiveSlot,
  sha256Hex,
  shouldPreferSeedOverActive,
  stageExtractedKernelIntoSlot
} from '../core/updater/index.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function createFakeKernelTree(dir: string, version: string): Promise<void> {
  await fs.mkdir(path.join(dir, 'dist', 'server', 'core', 'server'), { recursive: true });
  await fs.mkdir(path.join(dir, 'dist', 'server', 'core', 'mcp-server'), { recursive: true });
  await fs.mkdir(path.join(dir, 'dist', 'web'), { recursive: true });
  await fs.writeFile(
    path.join(dir, 'package.json'),
    JSON.stringify({ name: 'czero-life-workbench', version, czeroBundledRuntime: true }, null, 2)
  );
  await fs.writeFile(path.join(dir, 'dist', 'server', 'core', 'server', 'index.js'), '// server');
  await fs.writeFile(path.join(dir, 'dist', 'server', 'core', 'mcp-server', 'index.js'), '// mcp');
  await fs.writeFile(path.join(dir, 'dist', 'web', 'index.html'), '<!doctype html>');
}

afterEach(async () => {
  delete process.env.CZERO_INSTALLED_ROOT;
  delete process.env.CZERO_NODE_BIN;
  delete process.env.CZERO_MCP_SHIM;
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  }
});

describe('desktop A/B slot manager', () => {
  it('stages, promotes, rolls back, blacklists bad kernels, and prunes old slots', async () => {
    const runtimeDir = await makeTempDir('czero-slots-');
    const src100 = await makeTempDir('czero-k100-');
    const src101 = await makeTempDir('czero-k101-');
    const src102 = await makeTempDir('czero-k102-');
    await Promise.all([
      createFakeKernelTree(src100, '1.0.0'),
      createFakeKernelTree(src101, '1.0.1'),
      createFakeKernelTree(src102, '1.0.2')
    ]);

    const paths = await ensureDesktopRuntimeLayout(runtimeDir);
    expect(await fs.readFile(paths.mcpShimFile, 'utf-8')).toContain('active.json');

    // Anti-downgrade guard checks
    expect(shouldPreferSeedOverActive('1.0.0', null)).toBe(true);
    expect(shouldPreferSeedOverActive('1.0.0', '1.0.2')).toBe(false);
    expect(shouldPreferSeedOverActive('1.1.0', '1.0.2')).toBe(true);

    // Stage & promote 1.0.0 -> 1.0.1 -> 1.0.2
    await stageExtractedKernelIntoSlot({
      runtimeDir,
      version: '1.0.0',
      extractedDir: src100,
      sha256: 'a'.repeat(64)
    });
    const act100 = await promotePendingSlot(runtimeDir);
    expect(act100?.version).toBe('1.0.0');
    expect(await readPendingSlot(runtimeDir)).toBeNull();

    await stageExtractedKernelIntoSlot({
      runtimeDir,
      version: '1.0.1',
      extractedDir: src101,
      sha256: 'b'.repeat(64)
    });
    const act101 = await promotePendingSlot(runtimeDir);
    expect(act101?.version).toBe('1.0.1');
    expect(act101?.previousVersion).toBe('1.0.0');

    await stageExtractedKernelIntoSlot({
      runtimeDir,
      version: '1.0.2',
      extractedDir: src102,
      sha256: 'c'.repeat(64)
    });
    const act102 = await promotePendingSlot(runtimeDir);
    expect(act102?.version).toBe('1.0.2');
    expect(act102?.previousVersion).toBe('1.0.1');

    // Prune drops obsolete v1.0.0 while keeping active (v1.0.2) and previous (v1.0.1)
    const removed = await pruneOldKernelSlots(runtimeDir);
    expect(removed).toEqual(['v1.0.0']);

    // Simulate health check failure on v1.0.2 -> automatic rollback to v1.0.1 + blacklist v1.0.2
    const restored = await rollbackActiveSlot(runtimeDir, 'health-probe-timeout-15s');
    expect(restored?.version).toBe('1.0.1');
    expect((await readActiveSlot(runtimeDir))?.version).toBe('1.0.1');
    expect(await isBadKernelVersion(runtimeDir, '1.0.2')).toBe(true);
    expect(await isBadKernelVersion(runtimeDir, '1.0.1')).toBe(false);
  });

  it('keeps installed plugins and themes intact across A/B kernel slots via CZERO_INSTALLED_ROOT', async () => {
    const installedRoot = await makeTempDir('czero-installed-');
    const slotA = await makeTempDir('czero-slot-a-');
    const slotB = await makeTempDir('czero-slot-b-');
    const spaceDir = await makeTempDir('czero-space-');
    process.env.CZERO_INSTALLED_ROOT = installedRoot;

    // Seed an installed plugin and theme in the shared CZERO_INSTALLED_ROOT
    const pluginDir = path.join(installedRoot, 'plugins', 'official-demo-slot');
    await fs.mkdir(pluginDir, { recursive: true });
    await fs.writeFile(
      path.join(pluginDir, 'plugin.json'),
      JSON.stringify(
        {
          schemaVersion: '2.0.0',
          id: 'official-demo-slot',
          name: '槽位持久化测试插件',
          version: '1.0.0',
          icon: 'sparkles',
          accentToken: 'indigo',
          description: '验证热更切换槽位后已安装插件不会丢失',
          slots: {
            workspace: { kind: 'molds' },
            bentoCards: [
              {
                id: 'demo-note',
                title: '测试笔记',
                mold: 'markdown-note',
                dataFile: 'note.md',
                defaultSize: '1x1'
              }
            ]
          }
        },
        null,
        2
      )
    );

    const themeDir = path.join(installedRoot, 'themes', 'demo-night');
    await fs.mkdir(themeDir, { recursive: true });
    const baseThemeManifest = JSON.parse(
      await fs.readFile(path.resolve('themes', 'czero-editorial', 'theme.json'), 'utf-8')
    ) as Record<string, unknown>;
    await fs.writeFile(
      path.join(themeDir, 'theme.json'),
      JSON.stringify({
        ...baseThemeManifest,
        id: 'demo-night',
        name: 'Demo Night',
        stylesheet: 'theme.css'
      })
    );
    await fs.writeFile(path.join(themeDir, 'theme.css'), ':root {}');

    expect(resolveInstalledAssetsDir(slotA, 'plugins')).toBe(path.join(installedRoot, 'plugins'));

    const scanA = await listAvailablePluginsWithWarnings(slotA, spaceDir);
    const scanB = await listAvailablePluginsWithWarnings(slotB, spaceDir);
    expect(scanA.plugins.some((p) => p.manifest.id === 'official-demo-slot')).toBe(true);
    expect(scanB.plugins.some((p) => p.manifest.id === 'official-demo-slot')).toBe(true);

    const themesB = await listAvailableThemes(slotB);
    expect(themesB.some((t) => t.manifest.id === 'demo-night')).toBe(true);
  });
});

describe('zero-Node desktop MCP shim config', () => {
  it('uses CZERO_NODE_BIN and CZERO_MCP_SHIM when hosted in desktop client', () => {
    const fakeNode = '/Applications/C-Zero LifeOS.app/Contents/MacOS/czero-node';
    const fakeShim = '/Users/demo/Library/Application Support/CZeroLifeOS/runtime/mcp-entry.mjs';
    const env = {
      CZERO_NODE_BIN: fakeNode,
      CZERO_MCP_SHIM: fakeShim
    } as NodeJS.ProcessEnv;

    expect(resolveMcpNodeCommand(env)).toBe(path.resolve(fakeNode));
    expect(resolveMcpEntrypoint('/tmp/slot-a', env)).toBe(path.resolve(fakeShim));

    const stdCfg = buildMcpConfigJson('/tmp/slot-a', '/tmp/my-space', env) as {
      mcpServers: { 'czero-workbench': { command: string; args: string[] } };
    };
    expect(stdCfg.mcpServers['czero-workbench'].command).toBe(path.resolve(fakeNode));
    expect(stdCfg.mcpServers['czero-workbench'].args).toEqual([path.resolve(fakeShim)]);

    const ocCfg = JSON.parse(buildOpenCodeMcpOverlay('/tmp/slot-a', '/tmp/my-space', env)) as {
      mcp: { servers: { 'czero-workbench': { command: string[] } } };
    };
    expect(ocCfg.mcp.servers['czero-workbench'].command).toEqual([
      path.resolve(fakeNode),
      path.resolve(fakeShim)
    ]);

    const toml = buildCodexTomlBlock(fakeShim, '/tmp/my-space', fakeNode);
    expect(toml).toContain(`command = ${JSON.stringify(fakeNode)}`);
    expect(toml).toContain(JSON.stringify(path.resolve(fakeShim)));
  });
});

describe('desktop addons & idle hot-swap server endpoints', () => {
  it('serves voice-asr addon, supports verified install, and gates idle-check accurately', async () => {
    const spaceDir = await makeTempDir('czero-srv-space-');
    const runtimeDir = await makeTempDir('czero-srv-runtime-');
    const addonsDir = await makeTempDir('czero-srv-addons-');
    const srcSlot = await makeTempDir('czero-srv-slot-');
    await createFakeKernelTree(srcSlot, '9.9.9');

    // Create a mock voice-asr tar.gz archive for verified on-demand download
    const mockVoiceStage = await makeTempDir('czero-mock-voice-');
    await fs.writeFile(path.join(mockVoiceStage, 'asr.wasm'), Buffer.from('mock-wasm-bytes'));
    await fs.writeFile(path.join(mockVoiceStage, 'model.int8.onnx'), Buffer.from('mock-onnx-bytes'));
    await fs.writeFile(path.join(mockVoiceStage, 'tokens.txt'), 'a 0\nb 1\n');
    const mockArchive = await packTarGzEntries([
      { relPath: 'asr.wasm', absPath: path.join(mockVoiceStage, 'asr.wasm') },
      { relPath: 'model.int8.onnx', absPath: path.join(mockVoiceStage, 'model.int8.onnx') },
      { relPath: 'tokens.txt', absPath: path.join(mockVoiceStage, 'tokens.txt') }
    ]);
    const mockSha = sha256Hex(mockArchive);

    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes('/download?kind=addon')) {
        return new Response(
          JSON.stringify({
            ok: true,
            downloadUrl: 'https://cdn.example.test/addon-voice-asr.tar.gz',
            sha256: mockSha,
            fileSize: mockArchive.length
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url === 'https://cdn.example.test/addon-voice-asr.tar.gz') {
        return new Response(new Uint8Array(mockArchive), {
          status: 200,
          headers: { 'Content-Type': 'application/gzip' }
        });
      }
      return new Response(JSON.stringify({ ok: false }), { status: 404 });
    };

    const server = createWorkbenchServer({
      port: 0,
      host: '127.0.0.1',
      spaceDir,
      disableScheduler: true,
      disableWeatherBackground: true,
      disableFeishuSyncBackground: true,
      disableUpdaterBackground: true,
      updaterShellVersion: '1.0.0',
      updaterDesktopRuntimeDir: runtimeDir,
      addonsDir,
      addonsFetch: mockFetch
    });

    const port = await server.start();
    try {
      const baseUrl = `http://127.0.0.1:${port}`;

      // 1. Health endpoint reports desktop shell metadata
      const health = (await (await fetch(`${baseUrl}/api/health`)).json()) as {
        ok: boolean;
        shellVersion: string | null;
        desktopSlotMode: boolean;
      };
      expect(health.ok).toBe(true);
      expect(health.shellVersion).toBe('1.0.0');
      expect(health.desktopSlotMode).toBe(true);

      // 2. Install voice-asr addon via verified download & serve directly from addonsDir
      const installRes = await fetch(`${baseUrl}/api/addons/voice-asr/install`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}'
      });
      expect(installRes.status).toBe(200);
      const installBody = (await installRes.json()) as {
        ok: boolean;
        status: { ready: boolean; source: string };
      };
      expect(installBody.ok).toBe(true);
      expect(installBody.status.ready).toBe(true);
      expect(installBody.status.source).toBe('installed');

      const wasmRes = await fetch(`${baseUrl}/api/addons/voice-asr/asr.wasm`);
      expect(wasmRes.status).toBe(200);
      expect(wasmRes.headers.get('x-czero-addon-source')).toBe('installed');
      expect(await wasmRes.text()).toBe('mock-wasm-bytes');

      // 3. Idle-check starts unsafe when no pending slot exists
      const idleBefore = (await (await fetch(`${baseUrl}/api/updater/idle-check`)).json()) as {
        safeToHotSwap: boolean;
        reasons: string[];
      };
      expect(idleBefore.safeToHotSwap).toBe(false);
      expect(idleBefore.reasons).toContain('no-pending-update');

      // 4. Stage a pending A/B slot -> idle-check blocked while voice/editor is busy
      await stageExtractedKernelIntoSlot({
        runtimeDir,
        version: '9.9.9',
        extractedDir: srcSlot,
        sha256: 'd'.repeat(64)
      });

      await fetch(`${baseUrl}/api/updater/client-activity`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          voiceActive: true,
          hasUnsavedEdits: true,
          lastInteractionAt: Date.now()
        })
      });
      const idleBusy = (await (await fetch(`${baseUrl}/api/updater/idle-check`)).json()) as {
        safeToHotSwap: boolean;
        reasons: string[];
        pendingSlotVersion: string | null;
      };
      expect(idleBusy.pendingSlotVersion).toBe('9.9.9');
      expect(idleBusy.safeToHotSwap).toBe(false);
      expect(idleBusy.reasons).toContain('voice-session-active');
      expect(idleBusy.reasons).toContain('unsaved-client-edits');

      // 5. Clear busy flags -> idle-check flips to safeToHotSwap: true
      await fetch(`${baseUrl}/api/updater/client-activity`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          voiceActive: false,
          hasUnsavedEdits: false,
          lastInteractionAt: Date.now() - 240_000
        })
      });
      const idleReady = (await (await fetch(`${baseUrl}/api/updater/idle-check`)).json()) as {
        safeToHotSwap: boolean;
        reasons: string[];
        idleMs: number;
      };
      expect(idleReady.safeToHotSwap).toBe(true);
      expect(idleReady.reasons).toEqual([]);
      expect(idleReady.idleMs).toBeGreaterThanOrEqual(200_000);
    } finally {
      await server.close();
    }
  });
});
