import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { migrateSpace } from '../core/migrator/index.js';
import { createPluginManager } from '../core/plugins/index.js';
import {
  LayoutSchema,
  ProfileSchema,
  SpaceOperationError,
  applyLayoutUpdate,
  createCustomPackInSpace,
  ensureMinimalSpace,
  listAvailablePluginsWithWarnings
} from '../core/schema/index.js';
import { createWorkbenchServer } from '../core/server/app.js';
import {
  buildSignedOfficialPluginBundle,
  buildSignedWorkbenchReleaseBundle,
  clearWorkbenchVersionDisplayCache,
  computeWorkbenchVersionDisplay,
  createUpdaterManager,
  extractTarGzSafe,
  generateReleaseSigningKeyPair,
  isAllowedWorkbenchReleasePath,
  packTarGzEntries,
  readOrInitUpdaterRuntimeState,
  resetUninitializedUpdaterStateCacheForTests,
  resolveStagedReleasesRootDir,
  resolveUpdaterStateFilePath,
  resolveWorkbenchVersionDisplay,
  verifyReleaseArtifactSignature
} from '../core/updater/index.js';

const execFileAsync = promisify(execFile);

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

async function seedMockRepoRoot(version = '2.0.0'): Promise<string> {
  const repoRoot = await makeTempDir('czero-updater-repo-');
  await fs.mkdir(path.join(repoRoot, 'dist', 'server', 'core', 'server'), {
    recursive: true
  });
  await fs.mkdir(path.join(repoRoot, 'dist', 'server', 'core', 'mcp-server'), {
    recursive: true
  });
  await fs.mkdir(path.join(repoRoot, 'dist', 'web'), { recursive: true });
  await fs.mkdir(path.join(repoRoot, 'core'), { recursive: true });
  await fs.mkdir(path.join(repoRoot, 'plugins', 'core-focus'), { recursive: true });
  await fs.mkdir(path.join(repoRoot, 'plugins', 'installed'), { recursive: true });
  await fs.mkdir(path.join(repoRoot, 'themes', 'czero-editorial'), { recursive: true });

  await fs.writeFile(
    path.join(repoRoot, 'package.json'),
    JSON.stringify(
      {
        name: 'czero-life-workbench',
        version,
        engines: { node: '>=22.5.0' },
        dependencies: { zod: '^3.24.2' }
      },
      null,
      2
    ),
    'utf-8'
  );
  await fs.writeFile(
    path.join(repoRoot, 'dist', 'server', 'core', 'server', 'index.js'),
    `export const VERSION = "${version}";\n`,
    'utf-8'
  );
  await fs.writeFile(
    path.join(repoRoot, 'dist', 'server', 'core', 'mcp-server', 'index.js'),
    `export const MCP_VERSION = "${version}";\n`,
    'utf-8'
  );
  await fs.writeFile(
    path.join(repoRoot, 'dist', 'web', 'index.html'),
    `<!doctype html><title>C-Zero ${version}</title>\n`,
    'utf-8'
  );
  await fs.writeFile(
    path.join(repoRoot, 'plugins', 'core-focus', 'plugin.json'),
    JSON.stringify(
      {
        schemaVersion: '2.0.0',
        id: 'core-focus',
        name: '今日聚焦',
        version: '2.0.0',
        category: 'core',
        icon: 'target',
        accentToken: 'coral',
        description: '核心待办看板',
        slots: {
          nav: 'pack',
          navOrder: 1,
          bentoCards: [
            {
              id: 'today-top3',
              title: '今日三件事',
              mold: 'checklist-card',
              dataFile: 'today-top3.json',
              defaultSize: '2x1',
              homeFeatured: true
            }
          ]
        }
      },
      null,
      2
    ),
    'utf-8'
  );
  await fs.writeFile(
    path.join(repoRoot, 'themes', 'czero-editorial', 'theme.json'),
    JSON.stringify(
      {
        schemaVersion: '1.0.0',
        id: 'czero-editorial',
        name: 'Editorial',
        description: 'Default theme',
        stylesheet: 'theme.css',
        dimensions: {
          palette: {
            light: {
              bgCanvas: '#faf8f5',
              bgSurface: '#ffffff',
              bgSurfaceMuted: '#f3f0ea',
              textPrimary: '#18181b',
              textSecondary: '#52525b',
              textMuted: '#71717a',
              borderSubtle: '#e4e4e7',
              borderStrong: '#27272a',
              accentPrimary: '#e05324',
              accentContrast: '#ffffff',
              backdropPattern: 'none',
              packAccents: {
                coral: '#e05324',
                sage: '#3f7a5b',
                amber: '#c47f17',
                indigo: '#4353b5',
                plum: '#86467c',
                teal: '#2a7b88',
                slate: '#475569'
              }
            },
            dark: {
              bgCanvas: '#121214',
              bgSurface: '#1c1c20',
              bgSurfaceMuted: '#26262c',
              textPrimary: '#f4f4f5',
              textSecondary: '#a1a1aa',
              textMuted: '#71717a',
              borderSubtle: '#2e2e36',
              borderStrong: '#52525b',
              accentPrimary: '#f06a3d',
              accentContrast: '#ffffff',
              backdropPattern: 'none',
              packAccents: {
                coral: '#f06a3d',
                sage: '#5ca37d',
                amber: '#e09b30',
                indigo: '#6878d6',
                plum: '#ad68a2',
                teal: '#489eab',
                slate: '#64748b'
              }
            }
          },
          typography: {
            headingFont: 'sans-serif',
            bodyFont: 'sans-serif',
            monoFont: 'monospace',
            headingWeight: '700',
            letterSpacingHeading: '-0.02em'
          },
          surface: {
            cardRadius: '16px',
            borderWidth: '1px',
            borderStyle: 'solid',
            shadowLight: 'none',
            shadowDark: 'none'
          },
          controls: {
            checkboxStyle: 'rounded',
            badgeStyle: 'pill',
            dividerStyle: 'hairline'
          },
          motion: {
            hoverTransform: 'none',
            transitionTiming: '180ms ease',
            checkAnimation: 'scale'
          }
        }
      },
      null,
      2
    ),
    'utf-8'
  );
  await fs.writeFile(
    path.join(repoRoot, 'themes', 'czero-editorial', 'theme.css'),
    ':root { --cz-test: 1; }\n',
    'utf-8'
  );

  return repoRoot;
}

describe('Schema 2.x forward compatibility & official plugin namespace isolation', () => {
  it('preserves future 2.x schemaVersion and unknown forward fields across reads, updates, and migration', async () => {
    const repoRoot = await seedMockRepoRoot('2.0.0');
    const spaceDir = await makeTempDir('czero-compat-space-');
    await ensureMinimalSpace(repoRoot, spaceDir);

    // Simulate a profile.json & layout.json synced from a future v2.3 client (`schemaVersion: "2.2.0"`)
    const profilePath = path.join(spaceDir, 'profile.json');
    const layoutPath = path.join(spaceDir, 'layout.json');

    const rawProfile = JSON.parse(await fs.readFile(profilePath, 'utf-8')) as Record<
      string,
      unknown
    >;
    rawProfile.schemaVersion = '2.2.0';
    rawProfile.futureProfileFlag = { smartDigest: true };
    await fs.writeFile(profilePath, JSON.stringify(rawProfile, null, 2), 'utf-8');

    const rawLayout = JSON.parse(await fs.readFile(layoutPath, 'utf-8')) as Record<
      string,
      unknown
    >;
    rawLayout.schemaVersion = '2.2.0';
    rawLayout.futureGridDensity = 'compact-pro';
    await fs.writeFile(layoutPath, JSON.stringify(rawLayout, null, 2), 'utf-8');

    expect(ProfileSchema.parse(rawProfile).schemaVersion).toBe('2.2.0');
    expect(LayoutSchema.parse(rawLayout).schemaVersion).toBe('2.2.0');

    // Update layout & nickname on v2.0 client: must NOT strip future fields or downgrade 2.2.0
    await applyLayoutUpdate(repoRoot, spaceDir, {
      colorMode: 'dark',
      profilePatch: { nickname: '老版本设备用户' }
    });

    const savedProfile = JSON.parse(await fs.readFile(profilePath, 'utf-8')) as Record<
      string,
      unknown
    >;
    const savedLayout = JSON.parse(await fs.readFile(layoutPath, 'utf-8')) as Record<
      string,
      unknown
    >;
    expect(savedProfile.schemaVersion).toBe('2.2.0');
    expect(savedProfile.nickname).toBe('老版本设备用户');
    expect(savedProfile.futureProfileFlag).toEqual({ smartDigest: true });
    expect(savedLayout.schemaVersion).toBe('2.2.0');
    expect(savedLayout.futureGridDensity).toBe('compact-pro');

    const migRes = await migrateSpace(spaceDir, { skipBackup: true });
    expect(migRes.status).toBe('up-to-date');
  });

  it('blocks user/Agent custom plugins from using official-* or core-* prefixes and protects pre-existing non-prefixed user boards', async () => {
    const repoRoot = await seedMockRepoRoot('2.0.0');
    const spaceDir = await makeTempDir('czero-prefix-space-');
    await ensureMinimalSpace(repoRoot, spaceDir);

    await expect(
      createCustomPackInSpace(repoRoot, spaceDir, {
        id: 'official-finance',
        name: '仿冒官方财务',
        description: '测试前缀拦截',
        cards: [{ id: 'note', title: '笔记', mold: 'markdown-note' }]
      })
    ).rejects.toMatchObject({
      code: 'PACK_ID_CONFLICT',
      statusCode: 409
    } satisfies Partial<SpaceOperationError>);

    const pm = createPluginManager({
      repoRoot,
      spaceDir,
      ingestDocuments: async () => ({ added: 0, updated: 0, skipped: 0 })
    });
    await expect(
      pm.registerPlugin({
        id: 'official-crm',
        name: '外部CRM',
        description: '测试 registerPlugin 前缀拦截',
        slots: { workspace: { kind: 'remote-url', url: 'http://127.0.0.1:5900' } }
      })
    ).rejects.toMatchObject({
      code: 'PLUGIN_ID_CONFLICT',
      statusCode: 409
    } satisfies Partial<SpaceOperationError>);

    // Create a legitimate custom board `my-reading`
    await createCustomPackInSpace(repoRoot, spaceDir, {
      id: 'my-reading',
      name: '我的私人书单',
      description: '用户早已创建的读书笔记板块',
      cards: [{ id: 'books', title: '在读书籍', mold: 'markdown-note' }]
    });

    // Even if a non-prefixed folder accidentally appears in `plugins/my-reading`,
    // user's existing `my-space/plugins/my-reading` wins so user data is never hijacked!
    await fs.mkdir(path.join(repoRoot, 'plugins', 'my-reading'), { recursive: true });
    await fs.writeFile(
      path.join(repoRoot, 'plugins', 'my-reading', 'plugin.json'),
      JSON.stringify({
        schemaVersion: '2.0.0',
        id: 'my-reading',
        name: '同名内置阅读',
        version: '1.0.0',
        description: '同名冲突测试',
        slots: { bentoCards: [] }
      }),
      'utf-8'
    );

    // Also add a brand-new official cardless plugin `official-pomodoro` to `plugins/`
    await fs.mkdir(path.join(repoRoot, 'plugins', 'official-pomodoro'), { recursive: true });
    await fs.writeFile(
      path.join(repoRoot, 'plugins', 'official-pomodoro', 'plugin.json'),
      JSON.stringify({
        schemaVersion: '2.0.0',
        id: 'official-pomodoro',
        name: '官方番茄钟舱',
        version: '1.0.0',
        category: 'official',
        description: '无卡片独立舱位',
        slots: {
          nav: 'primary',
          workspace: { kind: 'local-bundle', bundleEntry: 'web/index.html' },
          bentoCards: []
        }
      }),
      'utf-8'
    );

    const scan = await listAvailablePluginsWithWarnings(repoRoot, spaceDir);
    const reading = scan.plugins.find((p) => p.manifest.id === 'my-reading');
    expect(reading?.source).toBe('registered');
    expect(reading?.manifest.name).toBe('我的私人书单');

    // New built-in official cardless plugin MUST stay disabled by default for existing user spaces!
    const pomodoro = scan.plugins.find((p) => p.manifest.id === 'official-pomodoro');
    expect(pomodoro?.enabled).toBe(false);
  });
});

describe('Pure-Node tar.gz archive & Ed25519 signature verification', () => {
  it('packs and extracts PAX UTF-8 Chinese paths & long paths while blocking forbidden paths', async () => {
    const srcDir = await makeTempDir('czero-tar-src-');
    const outDir = await makeTempDir('czero-tar-out-');
    const longRel =
      'core/very-long-directory-segment-for-pax-header-verification-1234567890/中文说明文档-测试文件-abcdefghijklmnopqrstuvwxyz.md';
    const fullSrc = path.join(srcDir, longRel);
    await fs.mkdir(path.dirname(fullSrc), { recursive: true });
    await fs.writeFile(fullSrc, '# 你好 C-Zero 无损热更新\n100% 纯 Node 解包', 'utf-8');

    const gz = await packTarGzEntries([{ relPath: longRel, absPath: fullSrc }]);
    const extracted = await extractTarGzSafe(gz, outDir, {
      allowPath: isAllowedWorkbenchReleasePath
    });
    expect(extracted.extractedFiles).toEqual([longRel]);
    expect(await fs.readFile(path.join(outDir, longRel), 'utf-8')).toContain(
      '你好 C-Zero 无损热更新'
    );

    expect(isAllowedWorkbenchReleasePath('my-space/profile.json')).toBe(false);
    expect(isAllowedWorkbenchReleasePath('plugins/installed/foo/plugin.json')).toBe(false);
    expect(isAllowedWorkbenchReleasePath('.secrets/email.json')).toBe(false);
    expect(isAllowedWorkbenchReleasePath('../outside.txt')).toBe(false);
  });
});

describe('UpdaterManager end-to-end check, privacy isolation, hot update, auto-rollback & cloud plugins', () => {
  it('runs zero-privacy check, verifies Ed25519 release & cloud plugin bundles, preserves my-space, and auto-rolls back on failure', async () => {
    const keys = generateReleaseSigningKeyPair();

    // 1. Build a signed v2.1.0 release bundle (containing a new built-in `official-habit` plugin)
    const releaseBuildRepo = await seedMockRepoRoot('2.1.0');
    await fs.mkdir(path.join(releaseBuildRepo, 'plugins', 'official-habit'), {
      recursive: true
    });
    await fs.writeFile(
      path.join(releaseBuildRepo, 'plugins', 'official-habit', 'plugin.json'),
      JSON.stringify(
        {
          schemaVersion: '2.0.0',
          id: 'official-habit',
          name: '官方习惯打卡',
          version: '1.0.0',
          category: 'official',
          icon: 'flame',
          accentToken: 'sage',
          description: '随 v2.1.0 新增的内置官方板块',
          slots: {
            nav: 'pack',
            bentoCards: [
              {
                id: 'habit-grid',
                title: '习惯热力图',
                mold: 'heatmap-streak',
                dataFile: 'habit-grid.json',
                defaultSize: '2x1',
                homeFeatured: true
              }
            ]
          }
        },
        null,
        2
      ),
      'utf-8'
    );
    const releaseBundle = await buildSignedWorkbenchReleaseBundle({
      repoRoot: releaseBuildRepo,
      privateKeyPem: keys.privateKeyPem
    });
    expect(
      verifyReleaseArtifactSignature(
        {
          version: releaseBundle.version,
          sha256: releaseBundle.sha256,
          fileSize: releaseBundle.fileSize,
          minNodeVersion: releaseBundle.minNodeVersion,
          dependenciesHash: releaseBundle.dependenciesHash
        },
        releaseBundle.signatureBase64,
        keys.publicKeyPem
      )
    ).toBe(true);

    // 2. Build two signed cloud official plugins: one compatible with v2.0.0, one requiring v2.5.0
    const pluginSrcDir = await makeTempDir('czero-cloud-plugin-');
    await fs.writeFile(
      path.join(pluginSrcDir, 'plugin.json'),
      JSON.stringify(
        {
          schemaVersion: '2.0.0',
          id: 'official-finance',
          name: '个人财务账本',
          version: '1.2.0',
          minWorkbenchVersion: '2.0.0',
          category: 'official',
          icon: 'wallet',
          accentToken: 'amber',
          description: '云端独立分发的官方财务插件',
          slots: {
            nav: 'pack',
            bentoCards: [
              {
                id: 'budget-ring',
                title: '月度预算',
                mold: 'progress-ring',
                dataFile: 'budget-ring.json',
                defaultSize: '1x1',
                homeFeatured: true
              }
            ]
          }
        },
        null,
        2
      ),
      'utf-8'
    );
    const financePluginBundle = await buildSignedOfficialPluginBundle({
      pluginDir: pluginSrcDir,
      privateKeyPem: keys.privateKeyPem
    });

    const futurePluginDir = await makeTempDir('czero-future-plugin-');
    await fs.writeFile(
      path.join(futurePluginDir, 'plugin.json'),
      JSON.stringify(
        {
          schemaVersion: '2.0.0',
          id: 'official-xr-desk',
          name: '3D 空间舱',
          version: '1.0.0',
          minWorkbenchVersion: '2.5.0',
          category: 'official',
          description: '需要未来 v2.5.0 内核的新插件',
          slots: { bentoCards: [] }
        },
        null,
        2
      ),
      'utf-8'
    );
    const futurePluginBundle = await buildSignedOfficialPluginBundle({
      pluginDir: futurePluginDir,
      privateKeyPem: keys.privateKeyPem
    });

    // 3. Boot user's v2.0.0 workbench with private user data & a private custom board
    const userRepo = await seedMockRepoRoot('2.0.0');
    const userSpace = await path.join(userRepo, 'my-space');
    await ensureMinimalSpace(userRepo, userSpace);
    await createCustomPackInSpace(userRepo, userSpace, {
      id: 'secret-diary-board',
      name: '绝密私人日记本',
      description: '绝不能出现在任何遥测上报中的私人自建板块',
      cards: [
        {
          id: 'diary',
          title: '日记',
          mold: 'markdown-note',
          initialData: { title: '机密', content: '我的私人密码备忘与日记' }
        }
      ]
    });
    await fs.mkdir(path.join(userSpace, '.secrets'), { recursive: true, mode: 0o700 });
    await fs.writeFile(
      path.join(userSpace, '.secrets', 'email-imap.json'),
      '{"authCode":"SUPER_SECRET_163_CODE"}',
      'utf-8'
    );

    const capturedChecks: Array<Record<string, unknown>> = [];
    const capturedReports: Array<Record<string, unknown>> = [];
    const restartRequests: Array<{ fromVersion: string; toVersion: string }> = [];

    const mockRemoteFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith('/check')) {
        const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
        capturedChecks.push(body);
        return new Response(
          JSON.stringify({
            ok: true,
            checkedAt: new Date().toISOString(),
            latestRelease: {
              version: releaseBundle.version,
              title: 'C-Zero v2.1.0 春季更新',
              notesMd: '- 新增官方习惯打卡与云端插件支持',
              publishedAt: new Date().toISOString(),
              minNodeVersion: '22.5.0',
              schemaVersion: '2.0.0',
              dependenciesHash: releaseBundle.dependenciesHash,
              fileSize: releaseBundle.fileSize,
              sha256: releaseBundle.sha256,
              signatureBase64: releaseBundle.signatureBase64,
              downloadPath: '/download?kind=release&version=2.1.0',
              newBuiltinPlugins: [
                {
                  id: 'official-habit',
                  name: '官方习惯打卡',
                  description: '随 v2.1.0 新增的内置官方板块'
                }
              ]
            },
            officialPlugins: [
              {
                id: financePluginBundle.id,
                name: financePluginBundle.name,
                version: financePluginBundle.version,
                minWorkbenchVersion: financePluginBundle.minWorkbenchVersion,
                icon: financePluginBundle.icon,
                accentToken: financePluginBundle.accentToken,
                category: financePluginBundle.category,
                workspaceKind: financePluginBundle.workspaceKind,
                description: financePluginBundle.description,
                publishedAt: new Date().toISOString(),
                fileSize: financePluginBundle.fileSize,
                sha256: financePluginBundle.sha256,
                signatureBase64: financePluginBundle.signatureBase64,
                downloadPath: '/download?kind=plugin&id=official-finance'
              },
              {
                id: futurePluginBundle.id,
                name: futurePluginBundle.name,
                version: futurePluginBundle.version,
                minWorkbenchVersion: futurePluginBundle.minWorkbenchVersion,
                icon: futurePluginBundle.icon,
                accentToken: futurePluginBundle.accentToken,
                category: futurePluginBundle.category,
                workspaceKind: futurePluginBundle.workspaceKind,
                description: futurePluginBundle.description,
                publishedAt: new Date().toISOString(),
                fileSize: futurePluginBundle.fileSize,
                sha256: futurePluginBundle.sha256,
                signatureBase64: futurePluginBundle.signatureBase64,
                downloadPath: '/download?kind=plugin&id=official-xr-desk'
              }
            ],
            announcement: {
              id: 'ann-spring-1',
              level: 'recommend',
              title: '个人财务账本插件已上架',
              body: '无需升级主程序也可以在插件管理一键安装！',
              updatedAt: new Date().toISOString()
            }
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (url.includes('/download?kind=plugin&id=official-finance')) {
        return new Response(
          JSON.stringify({ downloadUrl: 'https://cos.c-zero.test/official-finance.tar.gz' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url === 'https://cos.c-zero.test/official-finance.tar.gz') {
        return new Response(new Uint8Array(financePluginBundle.archiveBuffer), {
          status: 200,
          headers: { 'Content-Type': 'application/gzip' }
        });
      }
      if (url.includes('/download?kind=release&version=2.1.0')) {
        return new Response(
          JSON.stringify({ downloadUrl: 'https://cos.c-zero.test/release-2.1.0.tar.gz' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url === 'https://cos.c-zero.test/release-2.1.0.tar.gz') {
        return new Response(new Uint8Array(releaseBundle.archiveBuffer), {
          status: 200,
          headers: { 'Content-Type': 'application/gzip' }
        });
      }
      if (url.endsWith('/report')) {
        if (init?.body) {
          capturedReports.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      return new Response('not found', { status: 404 });
    };

    const server = createWorkbenchServer({
      port: 0,
      host: '127.0.0.1',
      repoRoot: userRepo,
      spaceDir: userSpace,
      disableScheduler: true,
      updaterApiBaseUrl: 'https://api.c-zero.test/workbench/v1',
      updaterPublicKeyPem: keys.publicKeyPem,
      updaterFetch: mockRemoteFetch,
      updaterNodeVersion: '22.14.0',
      updaterInspectGitWorktree: async () => ({
        isGitRepo: false,
        blocked: false,
        dirtyFiles: []
      }),
      onRestartRequested: (info) => {
        restartRequests.push(info);
      }
    });

    const port = await server.start();
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      // A. Trigger update check & verify STRICT ZERO PRIVACY LEAK
      const checkRes = await fetch(`${baseUrl}/api/updater/check`, { method: 'POST' });
      expect(checkRes.status).toBe(200);
      const checkJson = (await checkRes.json()) as {
        ok: boolean;
        status: {
          updateAvailable: boolean;
          catalogPlugins: Array<{ id: string; compatibleWithWorkbench: boolean }>;
        };
      };
      expect(checkJson.status.updateAvailable).toBe(true);
      expect(capturedChecks).toHaveLength(1);

      const sentPayloadStr = JSON.stringify(capturedChecks[0]);
      expect(sentPayloadStr).not.toContain('secret-diary-board');
      expect(sentPayloadStr).not.toContain('绝密私人日记本');
      expect(sentPayloadStr).not.toContain('SUPER_SECRET_163_CODE');
      expect(capturedChecks[0].instanceId).toBeTruthy();

      // Opt-out of telemetry and verify next check omits instanceId & officialPlugins
      await fetch(`${baseUrl}/api/updater/preferences`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ telemetryEnabled: false })
      });
      await fetch(`${baseUrl}/api/updater/check`, { method: 'POST' });
      expect(capturedChecks[1].telemetryEnabled).toBe(false);
      expect(capturedChecks[1].instanceId).toBeUndefined();
      expect(capturedChecks[1].officialPlugins).toEqual([]);

      // Re-enable telemetry
      await fetch(`${baseUrl}/api/updater/preferences`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ telemetryEnabled: true })
      });

      // B. Without updating v2.0.0 kernel, user installs compatible `official-finance` plugin!
      const installRes = await fetch(
        `${baseUrl}/api/updater/plugins/official-finance/install`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: '{}'
        }
      );
      expect(installRes.status).toBe(200);
      const installJson = (await installRes.json()) as { action: string; enabled: boolean };
      expect(installJson.action).toBe('installed');
      expect(installJson.enabled).toBe(true);

      // Incompatible future plugin (`minWorkbenchVersion: 2.5.0`) is safely rejected with 409
      const blockedPluginRes = await fetch(
        `${baseUrl}/api/updater/plugins/official-xr-desk/install`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: '{}'
        }
      );
      expect(blockedPluginRes.status).toBe(409);

      // C. Now apply full workbench update v2.0.0 -> v2.1.0!
      const applyRes = await fetch(`${baseUrl}/api/updater/apply`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}'
      });
      expect(applyRes.status).toBe(200);
      const applyJson = (await applyRes.json()) as {
        ok: boolean;
        fromVersion: string;
        toVersion: string;
        newPluginIds: string[];
        backupDir: string | null;
      };
      expect(applyJson.fromVersion).toBe('2.0.0');
      expect(applyJson.toVersion).toBe('2.1.0');
      expect(applyJson.newPluginIds).toEqual(['official-habit']);
      expect(applyJson.backupDir).toBeTruthy();

      // Health endpoint immediately reflects updated v2.1.0
      const healthRes = await fetch(`${baseUrl}/api/health`);
      const healthJson = (await healthRes.json()) as { version: string };
      expect(healthJson.version).toBe('2.1.0');

      // User's private diary, secrets, and installed `official-finance` plugin are 100% intact!
      const diaryMd = await fs.readFile(
        path.join(userSpace, 'data', 'secret-diary-board', 'diary.md'),
        'utf-8'
      );
      expect(diaryMd).toContain('我的私人密码备忘与日记');
      const secretRaw = await fs.readFile(
        path.join(userSpace, '.secrets', 'email-imap.json'),
        'utf-8'
      );
      expect(secretRaw).toContain('SUPER_SECRET_163_CODE');

      const wbRes = await fetch(`${baseUrl}/api/workbench`);
      const wbSnap = (await wbRes.json()) as {
        layout: { enabledPacks: string[] };
        plugins: Array<{ id: string; enabled: boolean }>;
      };
      expect(wbSnap.layout.enabledPacks).toContain('secret-diary-board');
      expect(wbSnap.layout.enabledPacks).toContain('official-finance');
      // Newly added built-in `official-habit` stays opt-in (disabled) until user enables it!
      const habitPlugin = wbSnap.plugins.find((p) => p.id === 'official-habit');
      expect(habitPlugin?.enabled).toBe(false);

      await new Promise((r) => setTimeout(r, 450));
      expect(restartRequests).toEqual([{ fromVersion: '2.0.0', toVersion: '2.1.0' }]);
      expect(capturedReports.some((r) => r.event === 'release_applied')).toBe(true);
    } finally {
      await server.close();
    }
  });

  it('automatically rolls back to previous kernel version if post-swap dependency installation fails', async () => {
    const keys = generateReleaseSigningKeyPair();

    const releaseRepo = await seedMockRepoRoot('2.2.0');
    // Modify dependencies so dependenciesHash changes and triggers runDependencyInstall
    await fs.writeFile(
      path.join(releaseRepo, 'package.json'),
      JSON.stringify(
        {
          name: 'czero-life-workbench',
          version: '2.2.0',
          engines: { node: '>=22.5.0' },
          dependencies: { zod: '^3.24.2', 'new-dep-trigger': '1.0.0' }
        },
        null,
        2
      ),
      'utf-8'
    );
    const releaseBundle = await buildSignedWorkbenchReleaseBundle({
      repoRoot: releaseRepo,
      privateKeyPem: keys.privateKeyPem
    });

    const userRepo = await seedMockRepoRoot('2.0.0');
    const userSpace = path.join(userRepo, 'my-space');
    await ensureMinimalSpace(userRepo, userSpace);

    const server = createWorkbenchServer({
      port: 0,
      host: '127.0.0.1',
      repoRoot: userRepo,
      spaceDir: userSpace,
      disableScheduler: true,
      updaterApiBaseUrl: 'https://api.c-zero.test/workbench/v1',
      updaterPublicKeyPem: keys.publicKeyPem,
      updaterNodeVersion: '22.14.0',
      updaterInspectGitWorktree: async () => ({
        isGitRepo: false,
        blocked: false,
        dirtyFiles: []
      }),
      updaterRunDependencyInstall: async () => {
        throw new Error('模拟网络中断导致 npm install 失败');
      },
      updaterFetch: async (input) => {
        const url = String(input);
        if (url.endsWith('/check')) {
          return new Response(
            JSON.stringify({
              ok: true,
              checkedAt: new Date().toISOString(),
              latestRelease: {
                version: '2.2.0',
                title: 'v2.2.0',
                notesMd: '',
                publishedAt: new Date().toISOString(),
                minNodeVersion: '22.5.0',
                schemaVersion: '2.0.0',
                dependenciesHash: releaseBundle.dependenciesHash,
                fileSize: releaseBundle.fileSize,
                sha256: releaseBundle.sha256,
                signatureBase64: releaseBundle.signatureBase64,
                downloadUrl: 'https://cos.c-zero.test/release-2.2.0.tar.gz'
              },
              officialPlugins: [],
              announcement: null
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (url === 'https://cos.c-zero.test/release-2.2.0.tar.gz') {
          return new Response(new Uint8Array(releaseBundle.archiveBuffer), {
            status: 200,
            headers: { 'Content-Type': 'application/gzip' }
          });
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
    });

    const port = await server.start();
    try {
      await server.updaterManager.checkForUpdates();
      await expect(server.updaterManager.applyWorkbenchUpdate()).rejects.toThrow(
        '模拟网络中断导致 npm install 失败'
      );

      // Kernel MUST be automatically rolled back to 2.0.0!
      expect(server.updaterManager.getCurrentVersion()).toBe('2.0.0');
      const status = await server.updaterManager.getStatus();
      expect(status.lastUpdateRecord?.status).toBe('rolled_back');
    } finally {
      await server.close();
    }
  });

  it('persists one stable machine anonymous ID across multiple folders and uninitialized demo restarts without polluting demo spaceDir', async () => {
    const machineDir = await makeTempDir('czero-machine-id-');
    const machineIdFilePath = path.join(machineDir, 'instance-id');

    // 1. Existing initialized folder A migrates its existing instanceId into machineIdFilePath
    const repoA = await seedMockRepoRoot('2.0.0');
    const spaceA = path.join(repoA, 'my-space');
    await ensureMinimalSpace(repoA, spaceA);
    const legacyUuid = '11111111-2222-4333-8444-555555555555';
    await fs.mkdir(path.join(spaceA, '.runtime'), { recursive: true });
    await fs.writeFile(
      resolveUpdaterStateFilePath(spaceA),
      JSON.stringify({
        schemaVersion: '1.0.0',
        instanceId: legacyUuid,
        telemetryEnabled: true,
        autoUpdateEnabled: false,
        dismissedReleaseVersion: null,
        dismissedAnnouncementId: null,
        seenBuiltinPluginIds: ['core-focus'],
        lastCheckedAt: null,
        lastCheckError: null,
        lastCheckCache: null,
        lastUpdateRecord: null,
        updatedAt: new Date().toISOString()
      }),
      'utf-8'
    );

    const stateA = await readOrInitUpdaterRuntimeState(spaceA, ['core-focus'], {
      machineIdFilePath
    });
    expect(stateA.instanceId).toBe(legacyUuid);
    expect((await fs.readFile(machineIdFilePath, 'utf-8')).trim()).toBe(legacyUuid);

    // 2. Deploying a second folder B on the same machine reuses the exact same instanceId
    const repoB = await seedMockRepoRoot('2.0.0');
    const spaceB = path.join(repoB, 'my-space');
    await ensureMinimalSpace(repoB, spaceB);
    const stateB = await readOrInitUpdaterRuntimeState(spaceB, ['core-focus'], {
      machineIdFilePath
    });
    expect(stateB.instanceId).toBe(legacyUuid);

    // 3. Uninitialized demo folder C reuses the same ID across simulated process restarts
    //    while keeping spaceC completely clean (zero files created inside spaceC)
    const spaceC = await makeTempDir('czero-demo-space-');
    const stateC1 = await readOrInitUpdaterRuntimeState(spaceC, ['core-focus'], {
      machineIdFilePath
    });
    expect(stateC1.instanceId).toBe(legacyUuid);
    expect(await fs.readdir(spaceC)).toEqual([]);

    // Simulate server restart in demo mode
    resetUninitializedUpdaterStateCacheForTests();
    const stateC2 = await readOrInitUpdaterRuntimeState(spaceC, ['core-focus'], {
      machineIdFilePath
    });
    expect(stateC2.instanceId).toBe(legacyUuid);
    expect(await fs.readdir(spaceC)).toEqual([]);
  });

  it('defaults auto-update to enabled, migrates untouched legacy default false, and preserves explicit user opt-out', async () => {
    // 1. Brand new installation defaults to autoUpdateEnabled: true
    const freshRepo = await seedMockRepoRoot('2.0.0');
    const freshSpace = path.join(freshRepo, 'my-space');
    await ensureMinimalSpace(freshRepo, freshSpace);
    const freshState = await readOrInitUpdaterRuntimeState(freshSpace, ['core-focus']);
    expect(freshState.autoUpdateEnabled).toBe(true);
    expect(freshState.autoUpdateUserConfigured).toBe(false);

    // 2. Legacy v0.1.0-v0.1.2 state file (`autoUpdateEnabled: false`, no `autoUpdateUserConfigured`)
    //    migrates automatically to `autoUpdateEnabled: true`
    const legacyRepo = await seedMockRepoRoot('2.0.0');
    const legacySpace = path.join(legacyRepo, 'my-space');
    await ensureMinimalSpace(legacyRepo, legacySpace);
    await fs.mkdir(path.join(legacySpace, '.runtime'), { recursive: true });
    await fs.writeFile(
      resolveUpdaterStateFilePath(legacySpace),
      JSON.stringify({
        schemaVersion: '1.0.0',
        instanceId: '22222222-3333-4444-8555-666666666666',
        telemetryEnabled: true,
        autoUpdateEnabled: false,
        dismissedReleaseVersion: null,
        dismissedAnnouncementId: null,
        seenBuiltinPluginIds: ['core-focus'],
        lastCheckedAt: null,
        lastCheckError: null,
        lastCheckCache: null,
        lastUpdateRecord: null,
        updatedAt: new Date().toISOString()
      }),
      'utf-8'
    );
    const migratedState = await readOrInitUpdaterRuntimeState(legacySpace, ['core-focus']);
    expect(migratedState.autoUpdateEnabled).toBe(true);

    // 3. Explicit user opt-out sets `autoUpdateUserConfigured: true` and persists across restarts
    const pm = createPluginManager({ repoRoot: legacyRepo, spaceDir: legacySpace });
    const updater = createUpdaterManager({
      repoRoot: legacyRepo,
      spaceDir: legacySpace,
      pluginManager: pm
    });
    const afterOptOut = await updater.updatePreferences({ autoUpdateEnabled: false });
    expect(afterOptOut.autoUpdateEnabled).toBe(false);

    const reread = await readOrInitUpdaterRuntimeState(legacySpace, ['core-focus']);
    expect(reread.autoUpdateEnabled).toBe(false);
    expect(reread.autoUpdateUserConfigured).toBe(true);
  });

  it('silently stages verified release in background without interrupting active session, reuses local bundle on instant restart, and auto-applies offline on next startup', async () => {
    const keys = generateReleaseSigningKeyPair();
    const releaseRepo = await seedMockRepoRoot('2.1.0');
    const releaseBundle = await buildSignedWorkbenchReleaseBundle({
      repoRoot: releaseRepo,
      privateKeyPem: keys.privateKeyPem
    });

    // --- Part A: Background staging -> zero-network interactive restart ---
    const repoA = await seedMockRepoRoot('2.0.0');
    const spaceA = path.join(repoA, 'my-space');
    await ensureMinimalSpace(repoA, spaceA);

    let downloadCallsA = 0;
    const restartsA: Array<{ fromVersion: string; toVersion: string }> = [];
    const updaterA = createUpdaterManager({
      repoRoot: repoA,
      spaceDir: spaceA,
      pluginManager: createPluginManager({ repoRoot: repoA, spaceDir: spaceA }),
      apiBaseUrl: 'https://api.c-zero.test/workbench/v1',
      publicKeyPem: keys.publicKeyPem,
      nodeVersion: '22.14.0',
      inspectGitWorktree: async () => ({ isGitRepo: false, blocked: false, dirtyFiles: [] }),
      onRestartRequested: (info) => restartsA.push(info),
      fetchFn: async (input) => {
        const url = String(input);
        if (url.endsWith('/check')) {
          return new Response(
            JSON.stringify({
              ok: true,
              checkedAt: new Date().toISOString(),
              latestRelease: {
                version: '2.1.0',
                title: 'C-Zero v2.1.0',
                notesMd: '- 后台静默下载验签测试',
                publishedAt: new Date().toISOString(),
                minNodeVersion: '22.5.0',
                schemaVersion: '2.0.0',
                dependenciesHash: releaseBundle.dependenciesHash,
                fileSize: releaseBundle.fileSize,
                sha256: releaseBundle.sha256,
                signatureBase64: releaseBundle.signatureBase64,
                downloadUrl: 'https://cos.c-zero.test/release-2.1.0.tar.gz'
              },
              officialPlugins: [],
              announcement: null
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (url === 'https://cos.c-zero.test/release-2.1.0.tar.gz') {
          downloadCallsA += 1;
          return new Response(new Uint8Array(releaseBundle.archiveBuffer), {
            status: 200,
            headers: { 'Content-Type': 'application/gzip' }
          });
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
    });

    await updaterA.checkForUpdates();
    const stagedResult = await updaterA.stageWorkbenchUpdate();
    expect(stagedResult).toEqual({ staged: true, version: '2.1.0' });
    expect(downloadCallsA).toBe(1);
    // Active session MUST NOT be interrupted or swapped during background staging!
    expect(updaterA.getCurrentVersion()).toBe('2.0.0');
    expect(restartsA).toEqual([]);

    const statusStaged = await updaterA.getStatus();
    expect(statusStaged.stagedRelease?.version).toBe('2.1.0');
    expect(statusStaged.stagedRelease?.sha256).toBe(releaseBundle.sha256);

    // Interactive "立即重启更新" reuses the local staged archive with ZERO extra download!
    const appliedA = await updaterA.applyWorkbenchUpdate();
    expect(appliedA.ok).toBe(true);
    expect(appliedA.toVersion).toBe('2.1.0');
    expect(downloadCallsA).toBe(1);
    expect(updaterA.getCurrentVersion()).toBe('2.1.0');
    expect((await updaterA.getStatus()).stagedRelease).toBeNull();

    // --- Part B: Background staging -> offline next-startup auto-apply ---
    const repoB = await seedMockRepoRoot('2.0.0');
    const spaceB = path.join(repoB, 'my-space');
    await ensureMinimalSpace(repoB, spaceB);

    const updaterB1 = createUpdaterManager({
      repoRoot: repoB,
      spaceDir: spaceB,
      pluginManager: createPluginManager({ repoRoot: repoB, spaceDir: spaceB }),
      apiBaseUrl: 'https://api.c-zero.test/workbench/v1',
      publicKeyPem: keys.publicKeyPem,
      nodeVersion: '22.14.0',
      inspectGitWorktree: async () => ({ isGitRepo: false, blocked: false, dirtyFiles: [] }),
      fetchFn: async (input) => {
        const url = String(input);
        if (url.endsWith('/check')) {
          return new Response(
            JSON.stringify({
              ok: true,
              checkedAt: new Date().toISOString(),
              latestRelease: {
                version: '2.1.0',
                title: 'C-Zero v2.1.0',
                notesMd: '- 下次启动自动应用测试',
                publishedAt: new Date().toISOString(),
                minNodeVersion: '22.5.0',
                schemaVersion: '2.0.0',
                dependenciesHash: releaseBundle.dependenciesHash,
                fileSize: releaseBundle.fileSize,
                sha256: releaseBundle.sha256,
                signatureBase64: releaseBundle.signatureBase64,
                downloadUrl: 'https://cos.c-zero.test/release-2.1.0.tar.gz'
              },
              officialPlugins: [],
              announcement: null
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(new Uint8Array(releaseBundle.archiveBuffer), {
          status: 200,
          headers: { 'Content-Type': 'application/gzip' }
        });
      }
    });

    await updaterB1.checkForUpdates();
    await updaterB1.stageWorkbenchUpdate();
    expect(updaterB1.getCurrentVersion()).toBe('2.0.0');

    // Simulate next launch completely OFFLINE (any download attempt throws)
    const updaterB2 = createUpdaterManager({
      repoRoot: repoB,
      spaceDir: spaceB,
      pluginManager: createPluginManager({ repoRoot: repoB, spaceDir: spaceB }),
      apiBaseUrl: 'https://api.c-zero.test/workbench/v1',
      publicKeyPem: keys.publicKeyPem,
      nodeVersion: '22.14.0',
      inspectGitWorktree: async () => ({ isGitRepo: false, blocked: false, dirtyFiles: [] }),
      fetchFn: async (input) => {
        if (String(input).endsWith('/report')) {
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        }
        throw new Error('Offline during startup — must not require network');
      }
    });

    const startupOutcome = await updaterB2.applyPendingStagedUpdateOnStartup();
    expect(startupOutcome.applied).toBe(true);
    expect(startupOutcome.fromVersion).toBe('2.0.0');
    expect(startupOutcome.toVersion).toBe('2.1.0');
    expect(updaterB2.getCurrentVersion()).toBe('2.1.0');

    const postStartupStatus = await updaterB2.getStatus();
    expect(postStartupStatus.stagedRelease).toBeNull();
    expect(postStartupStatus.lastUpdateRecord?.status).toBe('applied');
    expect(postStartupStatus.lastUpdateRecord?.toVersion).toBe('2.1.0');

    // Subsequent boot sees nothing pending
    const secondBoot = await updaterB2.applyPendingStagedUpdateOnStartup();
    expect(secondBoot.applied).toBe(false);

    // --- Part C: Disabling auto-update clears staged archive and skips startup apply ---
    const repoC = await seedMockRepoRoot('2.0.0');
    const spaceC = path.join(repoC, 'my-space');
    await ensureMinimalSpace(repoC, spaceC);

    const updaterC = createUpdaterManager({
      repoRoot: repoC,
      spaceDir: spaceC,
      pluginManager: createPluginManager({ repoRoot: repoC, spaceDir: spaceC }),
      apiBaseUrl: 'https://api.c-zero.test/workbench/v1',
      publicKeyPem: keys.publicKeyPem,
      nodeVersion: '22.14.0',
      inspectGitWorktree: async () => ({ isGitRepo: false, blocked: false, dirtyFiles: [] }),
      fetchFn: async (input) => {
        const url = String(input);
        if (url.endsWith('/check')) {
          return new Response(
            JSON.stringify({
              ok: true,
              checkedAt: new Date().toISOString(),
              latestRelease: {
                version: '2.1.0',
                title: 'C-Zero v2.1.0',
                notesMd: '',
                publishedAt: new Date().toISOString(),
                minNodeVersion: '22.5.0',
                schemaVersion: '2.0.0',
                dependenciesHash: releaseBundle.dependenciesHash,
                fileSize: releaseBundle.fileSize,
                sha256: releaseBundle.sha256,
                signatureBase64: releaseBundle.signatureBase64,
                downloadUrl: 'https://cos.c-zero.test/release-2.1.0.tar.gz'
              },
              officialPlugins: [],
              announcement: null
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(new Uint8Array(releaseBundle.archiveBuffer), {
          status: 200,
          headers: { 'Content-Type': 'application/gzip' }
        });
      }
    });

    await updaterC.checkForUpdates();
    await updaterC.stageWorkbenchUpdate();
    expect((await updaterC.getStatus()).stagedRelease?.version).toBe('2.1.0');

    await updaterC.updatePreferences({ autoUpdateEnabled: false });
    expect((await updaterC.getStatus()).stagedRelease).toBeNull();
    await expect(fs.access(resolveStagedReleasesRootDir(spaceC))).rejects.toThrow();

    const skippedStartup = await updaterC.applyPendingStagedUpdateOnStartup();
    expect(skippedStartup).toEqual({ applied: false, reason: 'auto-update-disabled' });
    expect(updaterC.getCurrentVersion()).toBe('2.0.0');

    // --- Part D: Startup failure rolls back and clears stagedRelease to prevent boot loops ---
    const depTriggerRepo = await seedMockRepoRoot('2.2.0');
    await fs.writeFile(
      path.join(depTriggerRepo, 'package.json'),
      JSON.stringify(
        {
          name: 'czero-life-workbench',
          version: '2.2.0',
          engines: { node: '>=22.5.0' },
          dependencies: { zod: '^3.24.2', 'startup-fail-trigger': '1.0.0' }
        },
        null,
        2
      ),
      'utf-8'
    );
    const depTriggerBundle = await buildSignedWorkbenchReleaseBundle({
      repoRoot: depTriggerRepo,
      privateKeyPem: keys.privateKeyPem
    });

    const repoD = await seedMockRepoRoot('2.0.0');
    const spaceD = path.join(repoD, 'my-space');
    await ensureMinimalSpace(repoD, spaceD);
    const updaterD = createUpdaterManager({
      repoRoot: repoD,
      spaceDir: spaceD,
      pluginManager: createPluginManager({ repoRoot: repoD, spaceDir: spaceD }),
      apiBaseUrl: 'https://api.c-zero.test/workbench/v1',
      publicKeyPem: keys.publicKeyPem,
      nodeVersion: '22.14.0',
      inspectGitWorktree: async () => ({ isGitRepo: false, blocked: false, dirtyFiles: [] }),
      runDependencyInstall: async () => {
        throw new Error('模拟启动阶段 npm install 失败');
      },
      fetchFn: async (input) => {
        if (String(input).endsWith('/check')) {
          return new Response(
            JSON.stringify({
              ok: true,
              checkedAt: new Date().toISOString(),
              latestRelease: {
                version: '2.2.0',
                title: 'v2.2.0',
                notesMd: '',
                publishedAt: new Date().toISOString(),
                minNodeVersion: '22.5.0',
                schemaVersion: '2.0.0',
                dependenciesHash: depTriggerBundle.dependenciesHash,
                fileSize: depTriggerBundle.fileSize,
                sha256: depTriggerBundle.sha256,
                signatureBase64: depTriggerBundle.signatureBase64,
                downloadUrl: 'https://cos.c-zero.test/release-2.2.0.tar.gz'
              },
              officialPlugins: [],
              announcement: null
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(new Uint8Array(depTriggerBundle.archiveBuffer), {
          status: 200,
          headers: { 'Content-Type': 'application/gzip' }
        });
      }
    });

    await updaterD.checkForUpdates();
    await updaterD.stageWorkbenchUpdate();
    await expect(updaterD.applyPendingStagedUpdateOnStartup()).rejects.toThrow(
      '模拟启动阶段 npm install 失败'
    );
    expect(updaterD.getCurrentVersion()).toBe('2.0.0');
    const postFailStatus = await updaterD.getStatus();
    expect(postFailStatus.stagedRelease).toBeNull();
    expect(postFailStatus.lastUpdateRecord?.status).toBe('rolled_back');
    // Next boot won't retry the failed package
    expect(await updaterD.applyPendingStagedUpdateOnStartup()).toEqual({
      applied: false,
      reason: 'no-staged-release'
    });
  });

  it('supports consecutive updates for clean git-clone installations via managedGitOverlay while still blocking manual developer edits', async () => {
    const keys = generateReleaseSigningKeyPair();

    const release210Repo = await seedMockRepoRoot('2.1.0');
    const bundle210 = await buildSignedWorkbenchReleaseBundle({
      repoRoot: release210Repo,
      privateKeyPem: keys.privateKeyPem
    });

    const release220Repo = await seedMockRepoRoot('2.2.0');
    const bundle220 = await buildSignedWorkbenchReleaseBundle({
      repoRoot: release220Repo,
      privateKeyPem: keys.privateKeyPem
    });

    const userRepo = await seedMockRepoRoot('2.0.0');
    await fs.writeFile(path.join(userRepo, '.gitignore'), 'my-space/\n', 'utf-8');
    await execFileAsync('git', ['init'], { cwd: userRepo });
    await execFileAsync('git', ['config', 'user.email', 'test@czero.local'], { cwd: userRepo });
    await execFileAsync('git', ['config', 'user.name', 'CZero Test'], { cwd: userRepo });
    await execFileAsync('git', ['add', '.'], { cwd: userRepo });
    await execFileAsync('git', ['commit', '-m', 'init v2.0.0'], { cwd: userRepo });

    const userSpace = path.join(userRepo, 'my-space');
    await ensureMinimalSpace(userRepo, userSpace);

    let currentOffered = bundle210;
    const updater = createUpdaterManager({
      repoRoot: userRepo,
      spaceDir: userSpace,
      pluginManager: createPluginManager({ repoRoot: userRepo, spaceDir: userSpace }),
      apiBaseUrl: 'https://api.c-zero.test/workbench/v1',
      publicKeyPem: keys.publicKeyPem,
      nodeVersion: '22.14.0',
      fetchFn: async (input) => {
        const url = String(input);
        if (url.endsWith('/check')) {
          return new Response(
            JSON.stringify({
              ok: true,
              checkedAt: new Date().toISOString(),
              latestRelease: {
                version: currentOffered.version,
                title: `v${currentOffered.version}`,
                notesMd: '',
                publishedAt: new Date().toISOString(),
                minNodeVersion: '22.5.0',
                schemaVersion: '2.0.0',
                dependenciesHash: currentOffered.dependenciesHash,
                fileSize: currentOffered.fileSize,
                sha256: currentOffered.sha256,
                signatureBase64: currentOffered.signatureBase64,
                downloadUrl: `https://cos.c-zero.test/release-${currentOffered.version}.tar.gz`
              },
              officialPlugins: [],
              announcement: null
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(new Uint8Array(currentOffered.archiveBuffer), {
          status: 200,
          headers: { 'Content-Type': 'application/gzip' }
        });
      }
    });

    // 1. Clean git repo updates 2.0.0 -> 2.1.0
    await updater.checkForUpdates();
    const res1 = await updater.applyWorkbenchUpdate();
    expect(res1.toVersion).toBe('2.1.0');

    // 2. Even though git working tree now differs from the original 2.0.0 commit,
    //    managedGitOverlay recognizes the updater's own files and permits 2.1.0 -> 2.2.0!
    currentOffered = bundle220;
    const statusBefore220 = await updater.checkForUpdates();
    expect(statusBefore220.gitProtection.isGitRepo).toBe(true);
    expect(statusBefore220.gitProtection.blocked).toBe(false);
    expect(statusBefore220.updateCompatible).toBe(true);

    const res2 = await updater.applyWorkbenchUpdate();
    expect(res2.toVersion).toBe('2.2.0');

    // 3. If a developer manually edits a tracked file afterwards, gitProtection MUST block!
    await fs.writeFile(
      path.join(userRepo, 'package.json'),
      JSON.stringify({ name: 'czero-life-workbench', version: '2.2.0', customEdit: true }, null, 2),
      'utf-8'
    );
    const statusAfterManualEdit = await updater.getStatus();
    expect(statusAfterManualEdit.gitProtection.blocked).toBe(true);
    expect(statusAfterManualEdit.gitProtection.dirtyFiles).toContain('package.json');
  });

  it('automatically checks, pulls, fast-snapshots (skipping kb/sources), and applies latest release on startup — and resets inFlight status cleanly on failures', async () => {
    const keys = generateReleaseSigningKeyPair();

    const releaseRepo = await seedMockRepoRoot('2.1.0');
    const bundle210 = await buildSignedWorkbenchReleaseBundle({
      repoRoot: releaseRepo,
      privateKeyPem: keys.privateKeyPem
    });

    // --- Part A: Startup live pull without any pre-staged archive + upgrade-scoped backup ---
    const repoA = await seedMockRepoRoot('2.0.0');
    const spaceA = path.join(repoA, 'my-space');
    await ensureMinimalSpace(repoA, spaceA);
    await fs.mkdir(path.join(spaceA, 'kb', 'sources', 'agent-logs', '2027-01'), {
      recursive: true
    });
    await fs.writeFile(
      path.join(spaceA, 'kb', 'sources', 'agent-logs', '2027-01', 'session.md'),
      '# Must remain untouched in place and not duplicated into upgrade snapshot\n',
      'utf-8'
    );

    let downloadsA = 0;
    const logsA: string[] = [];
    const updaterA = createUpdaterManager({
      repoRoot: repoA,
      spaceDir: spaceA,
      pluginManager: createPluginManager({ repoRoot: repoA, spaceDir: spaceA }),
      apiBaseUrl: 'https://api.c-zero.test/workbench/v1',
      publicKeyPem: keys.publicKeyPem,
      nodeVersion: '22.14.0',
      inspectGitWorktree: async () => ({ isGitRepo: false, blocked: false, dirtyFiles: [] }),
      fetchFn: async (input) => {
        const url = String(input);
        if (url.endsWith('/check')) {
          return new Response(
            JSON.stringify({
              ok: true,
              checkedAt: new Date().toISOString(),
              latestRelease: {
                version: '2.1.0',
                title: 'C-Zero v2.1.0',
                notesMd: '- 启动自动拉取更新测试',
                publishedAt: new Date().toISOString(),
                minNodeVersion: '22.5.0',
                schemaVersion: '2.0.0',
                dependenciesHash: bundle210.dependenciesHash,
                fileSize: bundle210.fileSize,
                sha256: bundle210.sha256,
                signatureBase64: bundle210.signatureBase64,
                downloadUrl: 'https://cos.c-zero.test/release-2.1.0.tar.gz'
              },
              officialPlugins: [],
              announcement: null
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (url === 'https://cos.c-zero.test/release-2.1.0.tar.gz') {
          downloadsA += 1;
          return new Response(new Uint8Array(bundle210.archiveBuffer), {
            status: 200,
            headers: { 'Content-Type': 'application/gzip' }
          });
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
    });

    const outcomeA = await updaterA.syncAndApplyUpdateOnStartup({
      onLog: (msg) => logsA.push(msg)
    });
    expect(outcomeA.applied).toBe(true);
    expect(outcomeA.fromVersion).toBe('2.0.0');
    expect(outcomeA.toVersion).toBe('2.1.0');
    expect(downloadsA).toBe(1);
    expect(logsA.some((line) => line.includes('v2.1.0'))).toBe(true);
    expect(updaterA.getCurrentVersion()).toBe('2.1.0');
    expect(outcomeA.backupDir).toBeTruthy();

    // Upgrade backup MUST have profile/layout and MUST NOT duplicate kb/sources
    const backupEntries = await fs.readdir(outcomeA.backupDir!);
    expect(backupEntries).toContain('profile.json');
    expect(backupEntries).toContain('layout.json');
    expect(backupEntries).not.toContain('kb');
    // Original kb/sources file stays 100% intact in place
    expect(
      await fs.readFile(
        path.join(spaceA, 'kb', 'sources', 'agent-logs', '2027-01', 'session.md'),
        'utf-8'
      )
    ).toContain('Must remain untouched');

    // --- Part B: Uninitialized space updates cleanly on startup with ZERO pollution of my-space/ ---
    const repoB = await seedMockRepoRoot('2.0.0');
    const spaceB = path.join(repoB, 'my-space');
    const updaterB = createUpdaterManager({
      repoRoot: repoB,
      spaceDir: spaceB,
      pluginManager: createPluginManager({ repoRoot: repoB, spaceDir: spaceB }),
      apiBaseUrl: 'https://api.c-zero.test/workbench/v1',
      publicKeyPem: keys.publicKeyPem,
      nodeVersion: '22.14.0',
      inspectGitWorktree: async () => ({ isGitRepo: false, blocked: false, dirtyFiles: [] }),
      fetchFn: async (input) => {
        const url = String(input);
        if (url.endsWith('/check')) {
          return new Response(
            JSON.stringify({
              ok: true,
              checkedAt: new Date().toISOString(),
              latestRelease: {
                version: '2.1.0',
                title: 'C-Zero v2.1.0',
                notesMd: '',
                publishedAt: new Date().toISOString(),
                minNodeVersion: '22.5.0',
                schemaVersion: '2.0.0',
                dependenciesHash: bundle210.dependenciesHash,
                fileSize: bundle210.fileSize,
                sha256: bundle210.sha256,
                signatureBase64: bundle210.signatureBase64,
                downloadUrl: 'https://cos.c-zero.test/release-2.1.0.tar.gz'
              },
              officialPlugins: [],
              announcement: null
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(new Uint8Array(bundle210.archiveBuffer), {
          status: 200,
          headers: { 'Content-Type': 'application/gzip' }
        });
      }
    });

    const outcomeB = await updaterB.syncAndApplyUpdateOnStartup();
    expect(outcomeB.applied).toBe(true);
    expect(updaterB.getCurrentVersion()).toBe('2.1.0');
    await expect(fs.access(spaceB)).rejects.toThrow();

    // --- Part C: Failed interactive apply MUST emit reset inFlight status so UI never stays stuck ---
    const depRepo = await seedMockRepoRoot('2.2.0');
    await fs.writeFile(
      path.join(depRepo, 'package.json'),
      JSON.stringify(
        {
          name: 'czero-life-workbench',
          version: '2.2.0',
          engines: { node: '>=22.5.0' },
          dependencies: { zod: '^3.24.2', 'trigger-fail': '1.0.0' }
        },
        null,
        2
      ),
      'utf-8'
    );
    const depBundle = await buildSignedWorkbenchReleaseBundle({
      repoRoot: depRepo,
      privateKeyPem: keys.privateKeyPem
    });

    const repoC = await seedMockRepoRoot('2.0.0');
    const spaceC = path.join(repoC, 'my-space');
    await ensureMinimalSpace(repoC, spaceC);
    const emitted: Array<{ action: string; applyingRelease: boolean; stage: string | null }> = [];
    const updaterC = createUpdaterManager({
      repoRoot: repoC,
      spaceDir: spaceC,
      pluginManager: createPluginManager({ repoRoot: repoC, spaceDir: spaceC }),
      apiBaseUrl: 'https://api.c-zero.test/workbench/v1',
      publicKeyPem: keys.publicKeyPem,
      nodeVersion: '22.14.0',
      inspectGitWorktree: async () => ({ isGitRepo: false, blocked: false, dirtyFiles: [] }),
      runDependencyInstall: async () => {
        throw new Error('模拟依赖安装失败');
      },
      onStatusChanged: ({ action, status }) => {
        emitted.push({
          action,
          applyingRelease: status.inFlight.applyingRelease,
          stage: status.inFlight.stage
        });
      },
      fetchFn: async (input) => {
        if (String(input).endsWith('/check')) {
          return new Response(
            JSON.stringify({
              ok: true,
              checkedAt: new Date().toISOString(),
              latestRelease: {
                version: '2.2.0',
                title: 'v2.2.0',
                notesMd: '',
                publishedAt: new Date().toISOString(),
                minNodeVersion: '22.5.0',
                schemaVersion: '2.0.0',
                dependenciesHash: depBundle.dependenciesHash,
                fileSize: depBundle.fileSize,
                sha256: depBundle.sha256,
                signatureBase64: depBundle.signatureBase64,
                downloadUrl: 'https://cos.c-zero.test/release-2.2.0.tar.gz'
              },
              officialPlugins: [],
              announcement: null
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(new Uint8Array(depBundle.archiveBuffer), {
          status: 200,
          headers: { 'Content-Type': 'application/gzip' }
        });
      }
    });

    await updaterC.checkForUpdates();
    await expect(updaterC.applyWorkbenchUpdate()).rejects.toThrow('模拟依赖安装失败');
    const lastEvent = emitted[emitted.length - 1];
    expect(lastEvent).toEqual({
      action: 'apply-finished',
      applyingRelease: false,
      stage: null
    });

    // Startup auto-update must skip automatic retry for the exact version that just rolled back
    const skippedAfterRollback = await updaterC.syncAndApplyUpdateOnStartup();
    expect(skippedAfterRollback.applied).toBe(false);
    expect(skippedAfterRollback.reason).toBe('previously-rolled-back');
  });

  it('dynamically displays -dev only for local Git repos ahead of a release tag, and drops -dev when matching the published tag or in end-user installs', async () => {
    clearWorkbenchVersionDisplayCache();

    // Pure cases: ZIP install and managedGitOverlay end-user installs NEVER display -dev
    expect(
      computeWorkbenchVersionDisplay({
        pkgVersion: '0.1.3',
        isGitRepo: false,
        hasMatchingReleaseTag: false,
        headMatchesReleaseTag: false,
        aheadOfReleaseTag: 0,
        aheadOfUpstream: 0,
        dirtyTrackedCount: 0,
        hasManagedGitOverlayForVersion: false
      })
    ).toMatchObject({ displayVersion: '0.1.3', isLocalDevBuild: false, devVersionHint: null });

    expect(
      computeWorkbenchVersionDisplay({
        pkgVersion: '0.1.3',
        isGitRepo: true,
        hasMatchingReleaseTag: false,
        headMatchesReleaseTag: false,
        aheadOfReleaseTag: 0,
        aheadOfUpstream: 2,
        dirtyTrackedCount: 0,
        hasManagedGitOverlayForVersion: true
      })
    ).toMatchObject({ displayVersion: '0.1.3', isLocalDevBuild: false, devVersionHint: null });

    // Real Git repo lifecycle: tag v0.1.2 -> local commit -> 0.1.3-dev -> tag v0.1.3 -> clean 0.1.3 -> edit -> 0.1.4-dev
    const repo = await seedMockRepoRoot('0.1.2');
    await execFileAsync('git', ['init'], { cwd: repo });
    await execFileAsync('git', ['config', 'user.email', 'dev@czero.local'], { cwd: repo });
    await execFileAsync('git', ['config', 'user.name', 'CZero Dev'], { cwd: repo });
    await execFileAsync('git', ['add', '.'], { cwd: repo });
    await execFileAsync('git', ['commit', '-m', 'release v0.1.2'], { cwd: repo });
    await execFileAsync('git', ['tag', '-a', 'v0.1.2', '-m', 'v0.1.2'], { cwd: repo });

    // 1. Exactly on tag v0.1.2 with clean tree -> NO -dev
    const atRelease012 = await resolveWorkbenchVersionDisplay(repo, { bypassCache: true });
    expect(atRelease012.displayVersion).toBe('0.1.2');
    expect(atRelease012.isLocalDevBuild).toBe(false);

    // 2. Add an unpublished local commit (package.json still 0.1.2) -> automatically 0.1.3-dev
    await fs.writeFile(path.join(repo, 'README.md'), '# local dev change\n', 'utf-8');
    await execFileAsync('git', ['add', 'README.md'], { cwd: repo });
    await execFileAsync('git', ['commit', '-m', 'local wip'], { cwd: repo });

    const aheadOf012 = await resolveWorkbenchVersionDisplay(repo, { bypassCache: true });
    expect(aheadOf012.displayVersion).toBe('0.1.3-dev');
    expect(aheadOf012.isLocalDevBuild).toBe(true);
    expect(aheadOf012.aheadCommits).toBe(1);
    expect(aheadOf012.devVersionHint).toContain('v0.1.2');

    // 3. Publish official v0.1.3 (bump package.json to 0.1.3, commit, tag v0.1.3) -> automatically drops -dev!
    await fs.writeFile(
      path.join(repo, 'package.json'),
      JSON.stringify({ name: 'czero-life-workbench', version: '0.1.3' }, null, 2),
      'utf-8'
    );
    await execFileAsync('git', ['add', 'package.json'], { cwd: repo });
    await execFileAsync('git', ['commit', '-m', 'release v0.1.3'], { cwd: repo });
    await execFileAsync('git', ['tag', '-a', 'v0.1.3', '-m', 'v0.1.3'], { cwd: repo });

    const atRelease013 = await resolveWorkbenchVersionDisplay(repo, { bypassCache: true });
    expect(atRelease013.displayVersion).toBe('0.1.3');
    expect(atRelease013.isLocalDevBuild).toBe(false);
    expect(atRelease013.devVersionHint).toBeNull();

    // 4. Make a local tracked edit after tag v0.1.3 -> automatically shows 0.1.4-dev!
    await fs.writeFile(path.join(repo, 'README.md'), '# next wip\n', 'utf-8');
    const dirtyAfter013 = await resolveWorkbenchVersionDisplay(repo, { bypassCache: true });
    expect(dirtyAfter013.displayVersion).toBe('0.1.4-dev');
    expect(dirtyAfter013.isLocalDevBuild).toBe(true);
    expect(dirtyAfter013.dirtyTrackedCount).toBe(1);
  });
});
