import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createCustomPack, createMcpStoreContext, getWorkbenchContext, manageLayout, upsertCardData } from '../core/mcp-server/store.js';
import { applyLayoutUpdate, resolveRepoRoot } from '../core/schema/index.js';
import { createWorkbenchServer } from '../core/server/index.js';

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

describe('concurrency lost-update regression checks', () => {
  it('preserves all concurrent POST /api/checklist/toggle updates on distinct items of the same card', async () => {
    const spaceDir = await makeTempDir('czero-reg-http-toggle-');
    const server = createWorkbenchServer({
      port: 0,
      host: '127.0.0.1',
      spaceDir
    });
    const port = await server.start();

    try {
      // Seed real items on a fresh blank space before testing concurrent toggles
      const itemIds = ['focus-1', 'focus-2', 'focus-3', 'light-1'];
      const seedRes = await fetch(`http://127.0.0.1:${port}/api/cards/upsert`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          packId: 'core-focus',
          cardId: 'today-top3',
          operation: 'append',
          payload: {
            groupId: 'todo',
            items: itemIds.map((id) => ({
              id,
              text: `并发测试项 ${id}`,
              checked: false,
              priority: 'normal'
            }))
          }
        })
      });
      expect(seedRes.status).toBe(200);

      const responses = await Promise.all(
        itemIds.map((itemId) =>
          fetch(`http://127.0.0.1:${port}/api/checklist/toggle`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              packId: 'core-focus',
              cardId: 'today-top3',
              itemId,
              checked: true
            })
          })
        )
      );
      for (const res of responses) {
        expect(res.status).toBe(200);
      }

      const wbRes = await fetch(`http://127.0.0.1:${port}/api/workbench`);
      expect(wbRes.status).toBe(200);
      const snapshot = (await wbRes.json()) as {
        packs: Array<{
          manifest: { id: string };
          cards: Array<{ id: string; data: { groups: Array<{ items: Array<{ id: string; checked: boolean }> }> } }>;
        }>;
      };
      const focusPack = snapshot.packs.find((p) => p.manifest.id === 'core-focus');
      const card = focusPack?.cards.find((c) => c.id === 'today-top3');
      const items = card?.data.groups.flatMap((g) => g.items) ?? [];

      for (const itemId of itemIds) {
        expect(items.find((i) => i.id === itemId)?.checked).toBe(true);
      }
    } finally {
      await server.close();
    }
  });

  it('preserves all concurrent MCP upsertCardData toggle updates on distinct items of the same card', async () => {
    const spaceDir = await makeTempDir('czero-reg-mcp-toggle-');
    const ctx = createMcpStoreContext({ spaceDir });
    await manageLayout(ctx, { enablePacks: ['core-focus'] });

    const itemIds = ['focus-1', 'focus-2', 'focus-3', 'light-1'];
    await upsertCardData(ctx, {
      packId: 'core-focus',
      cardId: 'today-top3',
      operation: 'append',
      payload: {
        groupId: 'todo',
        items: itemIds.map((id) => ({
          id,
          text: `MCP 并发项 ${id}`,
          checked: false,
          priority: 'normal'
        }))
      }
    });

    await Promise.all(
      itemIds.map((itemId) =>
        upsertCardData(ctx, {
          packId: 'core-focus',
          cardId: 'today-top3',
          operation: 'toggle',
          payload: { itemId, checked: true }
        })
      )
    );

    const context = (await getWorkbenchContext(ctx, {
      includeCards: true,
      packIds: ['core-focus']
    })) as {
      enabledPacks: Array<{
        cards: Array<{ data: { groups: Array<{ items: Array<{ id: string; checked: boolean }> }> } }>;
      }>;
    };
    const items = context.enabledPacks[0].cards[0].data.groups.flatMap((g) => g.items);

    for (const itemId of itemIds) {
      expect(items.find((i) => i.id === itemId)?.checked).toBe(true);
    }
  });

  it('preserves all concurrent applyLayoutUpdate enablePacks mutations', async () => {
    const spaceDir = await makeTempDir('czero-reg-layout-race-');
    const repoRoot = resolveRepoRoot();
    const ctx = createMcpStoreContext({ spaceDir, repoRoot });
    await createCustomPack(ctx, {
      id: 'hobby-race-a',
      name: '并发测试板块',
      description: '用于验证并发开启板块时不丢更新',
      enableImmediately: false,
      cards: [
        {
          id: 'notes',
          title: '笔记',
          mold: 'markdown-note'
        }
      ]
    });
    await applyLayoutUpdate(repoRoot, spaceDir, { enabledPacks: ['core-focus'] });

    const [, finalCandidate] = await Promise.all([
      applyLayoutUpdate(repoRoot, spaceDir, { enablePacks: ['core-inbox'] }),
      applyLayoutUpdate(repoRoot, spaceDir, { enablePacks: ['hobby-race-a'] })
    ]);
    expect(finalCandidate.layout.enabledPacks.length).toBeGreaterThanOrEqual(3);

    const context = (await getWorkbenchContext(ctx, {})) as {
      layout: { enabledPacks: string[] };
    };
    expect(context.layout.enabledPacks).toContain('core-focus');
    expect(context.layout.enabledPacks).toContain('core-inbox');
    expect(context.layout.enabledPacks).toContain('hobby-race-a');
  });
});
