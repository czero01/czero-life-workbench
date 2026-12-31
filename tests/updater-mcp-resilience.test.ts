import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createPluginManager } from '../core/plugins/index.js';
import {
  buildSignedWorkbenchReleaseBundle,
  createUpdaterManager,
  generateReleaseSigningKeyPair,
  packTarGzEntries,
  sha256Hex,
  signReleaseArtifact
} from '../core/updater/index.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }
});

async function createMinimalUpdaterRepo(version = '2.0.0'): Promise<string> {
  const repoRoot = await makeTempDir('czero-updater-mcp-repo-');
  await fs.writeFile(
    path.join(repoRoot, 'package.json'),
    JSON.stringify({ name: 'czero-life-workbench', version, dependencies: { zod: '^3.24.2' } })
  );

  await fs.mkdir(path.join(repoRoot, 'plugins', 'core-focus', 'defaults'), {
    recursive: true
  });
  await fs.writeFile(
    path.join(repoRoot, 'plugins', 'core-focus', 'plugin.json'),
    JSON.stringify({
      schemaVersion: '2.0.0',
      id: 'core-focus',
      name: '今日主焦',
      version: '2.0.0',
      category: 'core',
      icon: 'focus',
      accentToken: 'coral',
      description: '核心聚焦',
      slots: {
        nav: 'pack',
        workspace: { kind: 'molds' },
        bentoCards: [
          {
            id: 'today-top3',
            title: '今日 Top 3',
            mold: 'checklist-card',
            dataFile: 'today-top3.json',
            defaultSize: '2x1',
            homeFeatured: true
          }
        ]
      }
    })
  );
  await fs.writeFile(
    path.join(repoRoot, 'plugins', 'core-focus', 'defaults', 'today-top3.json'),
    JSON.stringify({
      title: '今日 Top 3',
      groups: [
        {
          id: 'main',
          label: '关键事项',
          items: [{ id: 'task-1', text: '验证升级韧性', checked: false, priority: 'high' }]
        }
      ]
    })
  );

  await fs.mkdir(path.join(repoRoot, 'themes', 'czero-editorial'), {
    recursive: true
  });
  await fs.writeFile(
    path.join(repoRoot, 'themes', 'czero-editorial', 'theme.json'),
    JSON.stringify({
      id: 'czero-editorial',
      name: 'C-Zero Editorial',
      description: 'Editorial theme',
      stylesheet: 'theme.css',
      dimensions: {
        palette: {
          light: {
            bgCanvas: '#faf8f4',
            bgSurface: '#ffffff',
            bgSurfaceMuted: '#f3efe6',
            textPrimary: '#1a1a18',
            textSecondary: '#4a4a44',
            textMuted: '#7a7a72',
            borderSubtle: '#e5e0d5',
            borderStrong: '#1a1a18',
            accentPrimary: '#d94b1e',
            accentContrast: '#ffffff',
            backdropPattern: 'none',
            packAccents: {
              coral: '#d94b1e',
              sage: '#4e7a5b',
              amber: '#c47b1e',
              indigo: '#3e54ac',
              plum: '#864879',
              teal: '#2a7f7f',
              slate: '#4f5d75'
            }
          },
          dark: {
            bgCanvas: '#161614',
            bgSurface: '#1f1f1c',
            bgSurfaceMuted: '#2a2a26',
            textPrimary: '#f5f2eb',
            textSecondary: '#c7c2b6',
            textMuted: '#8f8a7e',
            borderSubtle: '#32322d',
            borderStrong: '#f5f2eb',
            accentPrimary: '#f06a3e',
            accentContrast: '#161614',
            backdropPattern: 'none',
            packAccents: {
              coral: '#f06a3e',
              sage: '#78a886',
              amber: '#e39d3b',
              indigo: '#7388de',
              plum: '#b578a8',
              teal: '#56aba8',
              slate: '#8a99b3'
            }
          }
        },
        typography: {
          headingFont: 'sans-serif',
          bodyFont: 'sans-serif',
          monoFont: 'monospace',
          headingWeight: '800',
          letterSpacingHeading: '-0.02em'
        },
        surface: {
          cardRadius: '4px',
          borderWidth: '1px',
          borderStyle: 'solid',
          shadowLight: 'none',
          shadowDark: 'none'
        },
        controls: {
          checkboxStyle: 'editorial-square',
          badgeStyle: 'pill-outline',
          dividerStyle: 'hairline'
        },
        motion: {
          hoverTransform: 'translateY(-2px)',
          transitionTiming: '160ms ease',
          checkAnimation: 'crisp-pop'
        }
      }
    })
  );
  await fs.writeFile(
    path.join(repoRoot, 'themes', 'czero-editorial', 'theme.css'),
    ':root { --cz-test: 1; }\n'
  );

  return repoRoot;
}

describe('Updater MCP artifact integrity & linked-agent reconnect reporting', () => {
  it('enforces MCP stable entrypoint integrity during release packaging and records linked agents requiring MCP reconnect on update', async () => {
    const sourceRepo = await createMinimalUpdaterRepo('2.1.0');
    const targetRepo = await createMinimalUpdaterRepo('2.0.0');
    const spaceDir = await makeTempDir('czero-updater-mcp-space-');
    const keys = generateReleaseSigningKeyPair();

    await fs.mkdir(path.join(sourceRepo, 'dist', 'server', 'core', 'server'), {
      recursive: true
    });
    await fs.mkdir(path.join(sourceRepo, 'dist', 'web'), { recursive: true });
    await fs.writeFile(
      path.join(sourceRepo, 'dist', 'server', 'core', 'server', 'index.js'),
      'export {};\n'
    );
    await fs.writeFile(path.join(sourceRepo, 'dist', 'web', 'index.html'), '<html></html>\n');

    await expect(
      buildSignedWorkbenchReleaseBundle({
        repoRoot: sourceRepo,
        privateKeyPem: keys.privateKeyPem
      })
    ).rejects.toThrow(/mcp-server/i);

    await fs.mkdir(path.join(sourceRepo, 'dist', 'server', 'core', 'mcp-server'), {
      recursive: true
    });
    await fs.writeFile(
      path.join(sourceRepo, 'dist', 'server', 'core', 'mcp-server', 'index.js'),
      'export {};\n'
    );

    const bundle = await buildSignedWorkbenchReleaseBundle({
      repoRoot: sourceRepo,
      privateKeyPem: keys.privateKeyPem
    });

    await fs.writeFile(
      path.join(spaceDir, 'profile.json'),
      JSON.stringify({
        schemaVersion: '2.0.0',
        nickname: '小零',
        greeting: '你好',
        agentPreferences: {
          linkedAgents: ['antigravity', 'codex', 'cursor']
        }
      })
    );
    await fs.writeFile(
      path.join(spaceDir, 'layout.json'),
      JSON.stringify({
        schemaVersion: '2.0.0',
        activeTheme: 'czero-editorial',
        colorMode: 'light',
        enabledPacks: ['core-focus'],
        bentoCards: [],
        packOverrides: {}
      })
    );

    await fs.mkdir(path.join(targetRepo, 'dist', 'server', 'core', 'server'), {
      recursive: true
    });
    await fs.mkdir(path.join(targetRepo, 'dist', 'server', 'core', 'mcp-server'), {
      recursive: true
    });
    await fs.mkdir(path.join(targetRepo, 'dist', 'web'), { recursive: true });
    await fs.writeFile(
      path.join(targetRepo, 'dist', 'server', 'core', 'server', 'index.js'),
      'export const v = "2.0.0";\n'
    );
    await fs.writeFile(
      path.join(targetRepo, 'dist', 'server', 'core', 'mcp-server', 'index.js'),
      'export const v = "2.0.0";\n'
    );
    await fs.writeFile(path.join(targetRepo, 'dist', 'web', 'index.html'), '<html></html>\n');

    const pluginManager = createPluginManager({
      repoRoot: targetRepo,
      spaceDir
    });
    const updater = createUpdaterManager({
      repoRoot: targetRepo,
      spaceDir,
      pluginManager,
      publicKeyPem: keys.publicKeyPem,
      apiBaseUrl: 'https://update.test.local/v1',
      fetchFn: async (input) => {
        const url = String(input);
        if (url.endsWith('/check')) {
          return new Response(
            JSON.stringify({
              ok: true,
              checkedAt: new Date().toISOString(),
              latestRelease: {
                version: bundle.version,
                title: 'v2.1.0 测试升级包',
                notesMd: '- 新增 MCP 契约保护',
                publishedAt: new Date().toISOString(),
                minNodeVersion: '22.5.0',
                schemaVersion: '2.0.0',
                dependenciesHash: bundle.dependenciesHash,
                fileSize: bundle.fileSize,
                sha256: bundle.sha256,
                signatureBase64: bundle.signatureBase64,
                downloadUrl: 'https://update.test.local/v1/release.tar.gz',
                newBuiltinPlugins: []
              },
              officialPlugins: [],
              announcement: null
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (url.endsWith('/release.tar.gz')) {
          return new Response(new Uint8Array(bundle.archiveBuffer), {
            status: 200,
            headers: { 'Content-Type': 'application/gzip' }
          });
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
    });

    await updater.checkForUpdates();
    const applied = await updater.applyWorkbenchUpdate();

    expect(applied.ok).toBe(true);
    expect(applied.fromVersion).toBe('2.0.0');
    expect(applied.toVersion).toBe('2.1.0');
    expect(applied.linkedAgentsRequiringMcpReconnect).toEqual([
      'antigravity',
      'codex',
      'cursor'
    ]);

    const postStatus = await updater.getStatus();
    expect(postStatus.lastUpdateRecord?.linkedAgentsRequiringMcpReconnect).toEqual([
      'antigravity',
      'codex',
      'cursor'
    ]);
  });

  it('rejects a signed release archive missing dist/server/core/mcp-server/index.js during apply', async () => {
    const brokenSource = await createMinimalUpdaterRepo('2.2.0');
    const targetRepo = await createMinimalUpdaterRepo('2.0.0');
    const spaceDir = await makeTempDir('czero-updater-broken-mcp-space-');
    const keys = generateReleaseSigningKeyPair();

    await fs.mkdir(path.join(brokenSource, 'dist', 'server', 'core', 'server'), {
      recursive: true
    });
    await fs.mkdir(path.join(brokenSource, 'dist', 'web'), { recursive: true });
    await fs.writeFile(
      path.join(brokenSource, 'dist', 'server', 'core', 'server', 'index.js'),
      'export {};\n'
    );
    await fs.writeFile(path.join(brokenSource, 'dist', 'web', 'index.html'), '<html></html>\n');

    const archiveBuffer = await packTarGzEntries([
      { relPath: 'package.json', absPath: path.join(brokenSource, 'package.json') },
      {
        relPath: 'dist/server/core/server/index.js',
        absPath: path.join(brokenSource, 'dist', 'server', 'core', 'server', 'index.js')
      },
      {
        relPath: 'dist/web/index.html',
        absPath: path.join(brokenSource, 'dist', 'web', 'index.html')
      }
    ]);
    const sha256 = sha256Hex(archiveBuffer);
    const dependenciesHash = '0123456789abcdef0123456789abcdef';
    const signatureBase64 = signReleaseArtifact(
      {
        version: '2.2.0',
        sha256,
        fileSize: archiveBuffer.length,
        minNodeVersion: '22.5.0',
        dependenciesHash
      },
      keys.privateKeyPem
    );

    const pluginManager = createPluginManager({
      repoRoot: targetRepo,
      spaceDir
    });
    const updater = createUpdaterManager({
      repoRoot: targetRepo,
      spaceDir,
      pluginManager,
      publicKeyPem: keys.publicKeyPem,
      apiBaseUrl: 'https://update.test.local/v1',
      fetchFn: async (input) => {
        const url = String(input);
        if (url.endsWith('/check')) {
          return new Response(
            JSON.stringify({
              ok: true,
              checkedAt: new Date().toISOString(),
              latestRelease: {
                version: '2.2.0',
                title: 'v2.2.0 残缺包测试',
                notesMd: '',
                publishedAt: new Date().toISOString(),
                minNodeVersion: '22.5.0',
                schemaVersion: '2.0.0',
                dependenciesHash,
                fileSize: archiveBuffer.length,
                sha256,
                signatureBase64,
                downloadUrl: 'https://update.test.local/v1/broken.tar.gz',
                newBuiltinPlugins: []
              },
              officialPlugins: [],
              announcement: null
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(new Uint8Array(archiveBuffer), {
          status: 200,
          headers: { 'Content-Type': 'application/gzip' }
        });
      }
    });

    await updater.checkForUpdates();
    await expect(updater.applyWorkbenchUpdate()).rejects.toThrow(/MCP 入口|编译构建产物/);
  });
});
