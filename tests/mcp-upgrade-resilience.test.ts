import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, describe, expect, it } from 'vitest';
import {
  MCP_CONTRACT_VERSION,
  MCP_STABLE_ENTRYPOINT_REL_PATH,
  WORKBENCH_PROMPT_NAMES,
  WORKBENCH_TOOL_NAMES,
  createWorkbenchMcpServer
} from '../core/mcp-server/index.js';
import { buildMcpConfigs } from '../scripts/generate-mcp-config.js';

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

async function createMinimalFixtureRepo(version = '2.0.0'): Promise<string> {
  const repoRoot = await makeTempDir('czero-mcp-resilience-repo-');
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

async function createConnectedClient(
  repoRoot: string,
  spaceDir: string,
  extra?: { startedKernelVersion?: string; startedSchemaVersion?: string }
) {
  const instance = createWorkbenchMcpServer({
    repoRoot,
    spaceDir,
    ...extra
  });
  const client = new Client({ name: 'resilience-test-client', version: '1.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([
    instance.server.connect(serverTransport),
    client.connect(clientTransport)
  ]);
  return {
    client,
    instance,
    close: async () => {
      await client.close();
      await instance.close();
    }
  };
}

function parseToolJson(result: Awaited<ReturnType<Client['callTool']>>) {
  const content = result.content as Array<{ type: string; text?: string }>;
  return JSON.parse(content[0]?.text ?? '{}') as Record<string, unknown>;
}

describe('MCP upgrade resilience, strong JSON schemas, contract stability & drift detection', () => {
  it('freezes stable entrypoint, tool names, prompt names, and aligns scripts/package.json', async () => {
    const pkgRaw = await fs.readFile(path.resolve('package.json'), 'utf-8');
    const pkg = JSON.parse(pkgRaw) as { scripts?: Record<string, string> };

    expect(MCP_STABLE_ENTRYPOINT_REL_PATH).toBe('dist/server/core/mcp-server/index.js');
    expect(pkg.scripts?.mcp).toContain(MCP_STABLE_ENTRYPOINT_REL_PATH);

    const generated = buildMcpConfigs({ repoRoot: path.resolve('.') });
    expect(generated.entrypoint).toBe(path.resolve('.', MCP_STABLE_ENTRYPOINT_REL_PATH));

    // Additive-only contract freeze: these 11 tools and 4 prompts must never be renamed/removed
    expect(WORKBENCH_TOOL_NAMES).toEqual([
      'workbench_get_context',
      'workbench_upsert_data',
      'workbench_manage_layout',
      'workbench_create_custom_pack',
      'workbench_list_catalog',
      'kb_search',
      'kb_get_doc',
      'connector_status',
      'connector_sync',
      'connector_discover',
      'connector_configure'
    ]);
    expect(WORKBENCH_PROMPT_NAMES).toEqual([
      'knowledge-onboarding',
      'hobby-crafting',
      'full-zero-barrier-setup',
      'craft-single-module'
    ]);
  });

  it('publishes strongly-typed JSON Schema metadata on all 11 tools while keeping passthrough compatibility', async () => {
    const repoRoot = await createMinimalFixtureRepo('2.3.1');
    const spaceDir = await makeTempDir('czero-mcp-schema-space-');
    const conn = await createConnectedClient(repoRoot, spaceDir);

    try {
      // Dynamic server version synced from package.json instead of hardcoded 2.0.0
      expect(conn.instance.serverVersion).toBe('2.3.1');
      expect(conn.client.getServerVersion()?.version).toBe('2.3.1');

      const { tools } = await conn.client.listTools();
      const byName = new Map(tools.map((t) => [t.name, t]));

      const upsertSchema = byName.get('workbench_upsert_data')?.inputSchema as {
        properties?: Record<string, { type?: string; enum?: string[] }>;
        required?: string[];
      };
      expect(upsertSchema.properties?.packId?.type).toBe('string');
      expect(upsertSchema.properties?.pluginId?.type).toBe('string');
      expect(upsertSchema.properties?.cardId?.type).toBe('string');
      expect(upsertSchema.properties?.operation?.enum).toEqual([
        'replace',
        'append',
        'merge',
        'toggle'
      ]);
      expect(upsertSchema.required).toContain('cardId');

      const catalogSchema = byName.get('workbench_list_catalog')?.inputSchema as {
        properties?: Record<string, { enum?: string[] }>;
      };
      expect(catalogSchema.properties?.section?.enum).toEqual([
        'all',
        'molds',
        'packs',
        'plugins',
        'themes',
        'connectors',
        'design-spec'
      ]);

      const kbSearchSchema = byName.get('kb_search')?.inputSchema as {
        properties?: Record<string, { type?: string; enum?: string[] }>;
      };
      expect(kbSearchSchema.properties?.query?.type).toBe('string');
      expect(kbSearchSchema.properties?.connectorIds?.type).toBe('array');
      expect(kbSearchSchema.properties?.tagMatch?.enum).toEqual(['all', 'any']);
      expect(kbSearchSchema.properties?.limit?.type).toBe('number');
      expect(kbSearchSchema.properties?.includeRawText?.type).toBe('boolean');

      const kbGetDocSchema = byName.get('kb_get_doc')?.inputSchema as {
        properties?: Record<string, { type?: string }>;
        required?: string[];
      };
      expect(kbGetDocSchema.properties?.docId?.type).toBe('string');
      expect(kbGetDocSchema.required).toContain('docId');

      const syncSchema = byName.get('connector_sync')?.inputSchema as {
        properties?: Record<string, { type?: string; enum?: string[] }>;
        required?: string[];
      };
      expect(syncSchema.properties?.connectorId?.type).toBe('string');
      expect(syncSchema.properties?.mode?.enum).toEqual(['incremental', 'full']);
      expect(syncSchema.required).toContain('connectorId');

      const createSchema = byName.get('workbench_create_custom_pack')?.inputSchema as {
        properties?: Record<string, { type?: string; enum?: string[] }>;
        required?: string[];
      };
      expect(createSchema.required).toEqual(
        expect.arrayContaining(['id', 'name', 'description'])
      );
      expect(createSchema.properties?.accentToken?.enum).toContain('coral');
      expect(createSchema.properties?.cards?.type).toBe('array');
      expect(createSchema.properties?.enableImmediately?.type).toBe('boolean');

      // Non-drifted context must not emit _mcpNotice and must stay zero-pollution
      const ctxRes = await conn.client.callTool({
        name: 'workbench_get_context',
        arguments: {}
      });
      expect(ctxRes.isError).toBeFalsy();
      const ctx = parseToolJson(ctxRes);
      expect(ctx._mcpNotice).toBeUndefined();
      expect(ctx.mcpRuntime).toEqual({
        serverVersion: '2.3.1',
        diskVersion: '2.3.1',
        contractVersion: MCP_CONTRACT_VERSION,
        schemaVersion: '2.0.0',
        stableEntrypoint: MCP_STABLE_ENTRYPOINT_REL_PATH,
        versionDriftDetected: false
      });
      expect(await fs.readdir(spaceDir)).toEqual([]);
    } finally {
      await conn.close();
    }
  });

  it('detects on-disk kernel upgrade drift across successful and failed tool calls without polluting disk', async () => {
    const repoRoot = await createMinimalFixtureRepo('2.0.0');
    const spaceDir = await makeTempDir('czero-mcp-drift-space-');
    const conn = await createConnectedClient(repoRoot, spaceDir);

    try {
      // Initial baseline: no drift
      const beforeRes = await conn.client.callTool({
        name: 'workbench_get_context',
        arguments: {}
      });
      const before = parseToolJson(beforeRes);
      expect((before.mcpRuntime as { versionDriftDetected: boolean }).versionDriftDetected).toBe(
        false
      );
      expect(before._mcpNotice).toBeUndefined();

      // Simulate hot workbench kernel upgrade on disk while MCP stdio child process remains running
      await fs.writeFile(
        path.join(repoRoot, 'package.json'),
        JSON.stringify({ name: 'czero-life-workbench', version: '2.1.0', dependencies: { zod: '^3.24.2' } })
      );

      // 1. workbench_get_context surfaces mcpRuntime.versionDrift, warnings, and _mcpNotice
      const afterCtxRes = await conn.client.callTool({
        name: 'workbench_get_context',
        arguments: {}
      });
      expect(afterCtxRes.isError).toBeFalsy();
      const afterCtx = parseToolJson(afterCtxRes);
      expect(afterCtx.mcpRuntime).toMatchObject({
        serverVersion: '2.0.0',
        diskVersion: '2.1.0',
        versionDriftDetected: true,
        versionDrift: {
          detected: true,
          reason: 'kernel-upgraded',
          runningVersion: '2.0.0',
          diskVersion: '2.1.0',
          reconnectRequired: true
        }
      });
      expect(afterCtx._mcpNotice).toMatchObject({
        code: 'KERNEL_VERSION_DRIFT',
        runningVersion: '2.0.0',
        diskVersion: '2.1.0',
        reconnectRequired: true
      });
      expect(afterCtx.warnings as string[]).toEqual(
        expect.arrayContaining([expect.stringContaining('2.1.0')])
      );

      // 2. Any other successful tool call also carries _mcpNotice
      const catalogRes = await conn.client.callTool({
        name: 'workbench_list_catalog',
        arguments: { section: 'molds' }
      });
      expect(catalogRes.isError).toBeFalsy();
      const catalog = parseToolJson(catalogRes);
      expect(catalog._mcpNotice).toMatchObject({
        code: 'KERNEL_VERSION_DRIFT',
        runningVersion: '2.0.0',
        diskVersion: '2.1.0',
        reconnectRequired: true
      });

      // 3. Any failed tool call embeds versionDrift and prepends reconnect guidance to correctionHint
      const errRes = await conn.client.callTool({
        name: 'kb_get_doc',
        arguments: { docId: 'nonexistent-doc' }
      });
      expect(errRes.isError).toBe(true);
      const errPayload = parseToolJson(errRes);
      expect(errPayload.code).toBe('DOC_NOT_FOUND');
      expect(errPayload.versionDrift).toMatchObject({
        detected: true,
        runningVersion: '2.0.0',
        diskVersion: '2.1.0',
        reconnectRequired: true
      });
      expect(String(errPayload.correctionHint)).toContain('内核版本漂移提醒');
      expect(String(errPayload.correctionHint)).toContain('v2.1.0');

      // Zero-pollution guarantee still holds even during drift checks!
      expect(await fs.readdir(spaceDir)).toEqual([]);
    } finally {
      await conn.close();
    }
  });

  it('detects schema-ahead drift when user space schemaVersion advances beyond the running MCP process', async () => {
    const repoRoot = await createMinimalFixtureRepo('2.0.0');
    const spaceDir = await makeTempDir('czero-mcp-schema-ahead-');
    await fs.writeFile(
      path.join(spaceDir, 'profile.json'),
      JSON.stringify({ schemaVersion: '2.1.0', nickname: '小零', greeting: '你好' })
    );
    await fs.writeFile(
      path.join(spaceDir, 'layout.json'),
      JSON.stringify({
        schemaVersion: '2.1.0',
        activeTheme: 'czero-editorial',
        colorMode: 'light',
        enabledPacks: ['core-focus'],
        bentoCards: [],
        packOverrides: {}
      })
    );

    const conn = await createConnectedClient(repoRoot, spaceDir, {
      startedKernelVersion: '2.0.0',
      startedSchemaVersion: '2.0.0'
    });
    try {
      const ctxRes = await conn.client.callTool({
        name: 'workbench_get_context',
        arguments: {}
      });
      expect(ctxRes.isError).toBeFalsy();
      const ctx = parseToolJson(ctxRes);
      expect(ctx.mcpRuntime).toMatchObject({
        versionDriftDetected: true,
        versionDrift: {
          detected: true,
          reason: 'schema-ahead',
          startedSchemaVersion: '2.0.0',
          spaceSchemaVersion: '2.1.0',
          reconnectRequired: true
        }
      });
      expect(ctx._mcpNotice).toMatchObject({
        code: 'KERNEL_VERSION_DRIFT',
        spaceSchemaVersion: '2.1.0',
        reconnectRequired: true
      });
    } finally {
      await conn.close();
    }
  });

  it('supports forward/backward-compatible plugin* aliases alongside canonical pack* parameters', async () => {
    const repoRoot = await createMinimalFixtureRepo('2.0.0');
    const spaceDir = await makeTempDir('czero-mcp-alias-space-');
    const conn = await createConnectedClient(repoRoot, spaceDir);

    try {
      // Enable via alias `enablePlugins` + `pluginOverrides`
      const layoutRes = await conn.client.callTool({
        name: 'workbench_manage_layout',
        arguments: {
          enablePlugins: ['core-focus'],
          pluginOverrides: {
            'core-focus': { customTitle: '聚焦工作台' }
          }
        }
      });
      expect(layoutRes.isError).toBeFalsy();

      // Upsert via alias `pluginId` (append first on blank space, then toggle)
      const appendRes = await conn.client.callTool({
        name: 'workbench_upsert_data',
        arguments: {
          pluginId: 'core-focus',
          cardId: 'today-top3',
          operation: 'append',
          payload: {
            groupId: 'todo',
            items: [{ id: 'task-1', text: '别名测试任务', checked: false, priority: 'normal' }]
          }
        }
      });
      expect(appendRes.isError).toBeFalsy();

      const upsertRes = await conn.client.callTool({
        name: 'workbench_upsert_data',
        arguments: {
          pluginId: 'core-focus',
          cardId: 'today-top3',
          operation: 'toggle',
          payload: { itemId: 'task-1', checked: true }
        }
      });
      expect(upsertRes.isError).toBeFalsy();
      expect(parseToolJson(upsertRes).packId).toBe('core-focus');

      // Query context via alias `pluginIds`
      const ctxRes = await conn.client.callTool({
        name: 'workbench_get_context',
        arguments: { pluginIds: ['core-focus'], includeCards: true }
      });
      expect(ctxRes.isError).toBeFalsy();
      const ctx = parseToolJson(ctxRes);
      const packs = ctx.enabledPacks as Array<{ id: string; name: string }>;
      expect(packs).toHaveLength(1);
      expect(packs[0]).toMatchObject({ id: 'core-focus', name: '聚焦工作台' });
    } finally {
      await conn.close();
    }
  });
});
