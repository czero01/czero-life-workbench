import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migrateSpace } from '../core/migrator/migrate.js';
import { assertPluginUpgradeCompatible, checkReleasePlugins } from '../core/plugins/compatibility.js';
import { createPluginEventBus } from '../core/plugins/event-bus.js';
import { createPluginManager } from '../core/plugins/manager.js';
import { pluginCompatibilityInventory } from '../core/plugins/upgrade-probe.js';
import {
  createCustomPackInSpace, ensureMinimalSpace, listAvailablePluginsWithWarnings, PluginManifestSchema,
  readPluginStatesFile, writePluginStatesFile, writeUserPluginManifest
} from '../core/schema/index.js';
import { loadWorkbenchSnapshot } from '../core/server/workbench-loader.js';
import { buildPackCreationPrompt } from '../core/prompts/jarvis-handoff-prompt.js';
import { formatModuleDesignSpecForPrompt } from '../core/prompts/module-design-spec.js';

let root: string;
let space: string;
const card = { id: 'journal', title: '手记', mold: 'markdown-note', dataFile: 'journal.json' };
const input = { id: 'my-reading', name: '阅读记录', description: '记录阅读', cards: [card] };
const consumer = PluginManifestSchema.parse({
  ...input, permissions: ['events:consume'], slots: {
    dataBus: { consumes: [{ dataTypes: ['book.*'] }], produces: [{ dataType: 'reading.summary' }] }
  }
});

async function put(file: string, data: unknown) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, typeof data === 'string' ? data : JSON.stringify(data));
}
const read = async (file: string) => JSON.parse(await fs.readFile(file, 'utf-8'));

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'czero-plugin-upgrade-'));
  space = path.join(root, 'my-space');
  await put(path.join(root, 'package.json'), { version: '2.2.0', type: 'module' });
  await ensureMinimalSpace(root, space);
});
afterEach(async () => { await fs.rm(root, { recursive: true, force: true }); });

describe('plugin upgrades preserve existing installations', () => {
  it('retries creation without resetting records, unknown fields, version or enablement', async () => {
    await createCustomPackInSpace(root, space, input);
    const manifestFile = path.join(space, 'plugins', input.id, 'plugin.json');
    const dataFile = path.join(space, 'data', input.id, card.dataFile);
    const manifest = await read(manifestFile);
    manifest.schemaVersion = '2.8.1';
    manifest.futureFeature = true;
    manifest.slots.bentoCards[0].futureDisplay = { color: 'pink' };
    await put(manifestFile, manifest);
    await put(dataFile, { content: 'original entry' });
    const pm = createPluginManager({ repoRoot: root, spaceDir: space });
    await pm.updatePlugin(input.id, { nav: 'hidden' });
    const retry = await createCustomPackInSpace(root, space, {
      ...input, cards: [{ ...card, initialData: { content: 'replacement' } }]
    });
    expect(retry).toMatchObject({ reusedExisting: true, dataFiles: [] });
    expect(await read(manifestFile)).toMatchObject({
      schemaVersion: '2.8.1', futureFeature: true,
      slots: { nav: 'hidden', bentoCards: [{ futureDisplay: { color: 'pink' } }] }
    });
    expect(await read(dataFile)).toEqual({ content: 'original entry' });
    await expect(createCustomPackInSpace(root, space, {
      ...input, cards: [{ ...card, dataFile: 'different.json' }]
    })).rejects.toMatchObject({ code: 'PACK_ID_CONFLICT' });
    pm.dispose();
  });

  it('preserves invalid and unknown state fields, isolates errors and protects unreadable files', async () => {
    const file = path.join(space, 'plugins', 'state.json');
    const broken = { settings: { futureValue: [1, 2] }, enabled: false };
    await put(file, {
      schemaVersion: '2.6.1', future: 4,
      states: { broken, working: { enabled: false, navLabelOverride: '原标签', extra: 1 } }
    });
    const { statesFile, issues } = await readPluginStatesFile(space);
    expect(issues).toContainEqual(expect.objectContaining({ id: 'broken', code: 'INVALID_STATE' }));
    expect(statesFile.states.working.enabled).toBe(false);
    statesFile.states.working.enabled = true;
    await writePluginStatesFile(space, statesFile.states);
    expect(await read(file)).toMatchObject({
      schemaVersion: '2.6.1', future: 4,
      states: { broken, working: { enabled: true, navLabelOverride: '原标签', extra: 1 } }
    });
    await put(file, '{invalid');
    await expect(writePluginStatesFile(space, {})).rejects.toThrow('state.json');
    expect(await fs.readFile(file, 'utf-8')).toBe('{invalid');
  });

  it('keeps a broken manifest repairable without overwriting it on same-ID creation', async () => {
    const file = path.join(space, 'plugins', input.id, 'plugin.json');
    await put(file, { ...input, cards: [{ ...card, mold: 'unavailable' }] });
    const snapshot = await loadWorkbenchSnapshot(root, space);
    expect(snapshot.pluginIssues).toContainEqual({
      id: input.id, source: 'registered', code: 'INVALID_MANIFEST', fields: ['slots.bentoCards.0.mold']
    });
    await expect(createCustomPackInSpace(root, space, input)).rejects.toMatchObject({ statusCode: 409 });
    const pm = createPluginManager({ repoRoot: root, spaceDir: space });
    await expect(pm.registerPlugin(input)).rejects.toMatchObject({ statusCode: 409 });
    expect((await read(file)).cards[0].mold).toBe('unavailable');
    pm.dispose();
  });

  it('stops edits and removal before changing a plugin with unreadable settings', async () => {
    await createCustomPackInSpace(root, space, input);
    const manifest = path.join(space, 'plugins', input.id, 'plugin.json');
    const before = await read(manifest);
    const file = path.join(space, 'plugins', 'state.json');
    await put(file, { states: { [input.id]: { enabled: 'bad' } } });
    const pm = createPluginManager({ repoRoot: root, spaceDir: space });
    await expect(pm.updatePlugin(input.id, { nav: 'hidden' })).rejects.toMatchObject({ code: 'INVALID_PLUGIN_STATE' });
    await expect(pm.unregisterPlugin(input.id)).rejects.toMatchObject({ code: 'INVALID_PLUGIN_STATE' });
    expect(await read(manifest)).toEqual(before);
    expect((await read(file)).states[input.id].enabled).toBe('bad');
    pm.dispose();
  });

  it('preserves unmigrated IDs and refuses to discard a conflicting legacy definition', async () => {
    const registryPath = path.join(space, 'plugins', 'registry.json');
    await put(registryPath, { schemaVersion: '1.0.0', registered: { [input.id]: input } });
    await put(path.join(root, 'plugins', 'installed', input.id, 'plugin.json'), { ...input, name: '同名扩展' });
    const scan = await listAvailablePluginsWithWarnings(root, space);
    expect(scan.plugins.find(p => p.manifest.id === input.id)?.source).toBe('registered');
    expect(scan.issues).toContainEqual({ id: input.id, code: 'ID_CONFLICT', source: 'installed' });
    await writeUserPluginManifest(space, consumer);
    await expect(migrateSpace(space)).rejects.toThrow('冲突');
    expect((await read(registryPath)).registered[input.id].name).toBe(input.name);
  });

  it('edits a v1 plugin without losing damaged neighbors or leaving a stale duplicate', async () => {
    const file = path.join(space, 'plugins', 'registry.json');
    const broken = { name: '缺少 ID' };
    await put(file, { schemaVersion: '1.0.0', registered: { [input.id]: input, broken } });
    const scan = await listAvailablePluginsWithWarnings(root, space);
    expect(scan.issues).toContainEqual({ id: 'broken', source: 'registered', code: 'INVALID_REGISTRY' });
    expect(scan.plugins.find(p => p.manifest.id === input.id)).toBeDefined();
    const pm = createPluginManager({ repoRoot: root, spaceDir: space });
    await pm.updatePlugin(input.id, { nav: 'hidden' });
    expect((await read(file)).registered).toEqual({ broken });
    expect((await read(path.join(space, 'plugins', input.id, 'plugin.json'))).slots.nav).toBe('hidden');
    pm.dispose();
  });

  it('blocks contract loss and accepts additive upgrades', async () => {
    const newer = structuredClone(consumer);
    newer.version = '1.1.0';
    newer.slots.dataBus!.produces.push({ dataType: 'reading.notes', includesMedia: false });
    expect(() => assertPluginUpgradeCompatible(consumer, newer)).not.toThrow();
    for (const change of ['file', 'mold', 'id', 'output', 'subscription', 'permission']) {
      const bad = structuredClone(newer);
      if (change === 'file') bad.slots.bentoCards[0].dataFile = 'renamed.json';
      if (change === 'mold') bad.slots.bentoCards[0].mold = 'progress-ring';
      if (change === 'id') bad.slots.bentoCards[0].id = 'renamed';
      if (change === 'output') bad.slots.dataBus!.produces.shift();
      if (change === 'subscription') bad.slots.dataBus!.consumes.length = 0;
      if (change === 'permission') bad.permissions.length = 0;
      expect(() => assertPluginUpgradeCompatible(consumer, bad)).toThrow('更新已暂停');
    }
    const stage = path.join(root, 'staging');
    await writeUserPluginManifest(space, consumer);
    await put(path.join(stage, 'plugins', input.id, 'plugin.json'), consumer);
    await expect(checkReleasePlugins(root, space, stage, '2.4.0')).rejects.toThrow('同名');
  });

  it('checks a fresh process against the previous inventory, including card readability', async () => {
    await createCustomPackInSpace(root, space, input);
    await writeUserPluginManifest(space, consumer);
    const stage = path.join(root, 'staging');
    const probe = path.join('dist', 'server', 'core', 'plugins', 'upgrade-probe.js');
    await put(path.join(stage, probe), '');
    const before = await pluginCompatibilityInventory(root, space);
    expect(before.some(c => c.endsWith('journal.json:readable'))).toBe(true);
    expect(before).toContain(input.id + ':permission:events:consume');
    expect(before.some(c => c.includes(':consumes:book.*:'))).toBe(true);
    const verify = await checkReleasePlugins(root, space, stage, '2.4.0');
    expect(verify).toBeTypeOf('function');
    await put(path.join(root, probe), `console.log(JSON.stringify(${JSON.stringify(before)}))`);
    await verify!();
    await put(path.join(root, probe), `console.log(JSON.stringify(${JSON.stringify(before.filter(c => !c.endsWith(':readable')))}))`);
    await expect(verify!()).rejects.toMatchObject({ code: 'PLUGIN_COMPATIBILITY_CONFLICT' });
    await fs.rm(path.join(stage, probe));
    await expect(checkReleasePlugins(root, space, stage, '2.4.0')).rejects.toThrow('检查入口');
  });

  it('signals retained-history gaps, rejects future ACKs and keeps cursor state across restarts', async () => {
    const bus = createPluginEventBus({ spaceDir: space, maxEvents: 50 });
    const event = { kind: 'kb.ingested' as const, dataType: 'book.new', sourcePluginId: 'books' };
    for (let i = 0; i < 63; i++) await bus.publish(event);
    const page = await bus.pullEventsForConsumer(consumer, { cursor: 'v1:1', limit: 2 });
    expect(page).toMatchObject({ historyGap: true, oldestAvailableSeq: 14, hasMore: true, nextSeq: 15 });
    await bus.ackCursor(input.id, page.nextSeq);
    await expect(bus.ackCursor(input.id, 500)).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    bus.dispose();
    const restarted = createPluginEventBus({ spaceDir: space });
    const next = await restarted.pullEventsForConsumer(consumer);
    expect(next.historyGap).toBe(false);
    expect(next.events[0].seq).toBe(16);
    expect((await restarted.publish(event)).seq).toBe(64);
    const file = path.join(space, '.runtime', 'plugin-cursors.json');
    await put(file, 'truncated');
    await expect(restarted.publish(event)).rejects.toMatchObject({ code: 'BUS_CURSOR_UNREADABLE' });
    expect(await fs.readFile(file, 'utf-8')).toBe('truncated');
    expect((await loadWorkbenchSnapshot(root, space)).pluginIssues).toContainEqual(
      expect.objectContaining({ code: 'BUS_CURSOR_UNREADABLE' })
    );
    restarted.dispose();
  });

  it('isolates a corrupt cursor and a torn event line without losing the next publish', async () => {
    const bus = createPluginEventBus({ spaceDir: space });
    const event = { kind: 'kb.ingested' as const, dataType: 'book.new', sourcePluginId: 'books' };
    await bus.publish(event);
    await bus.ackCursor(input.id, 1);
    const file = path.join(space, '.runtime', 'plugin-cursors.json');
    const stored = await read(file);
    stored.cursors.broken = { lastAckedSeq: 'bad' };
    await put(file, stored);
    await fs.appendFile(path.join(space, '.runtime', 'plugin-events.jsonl'), '{"seq":');
    await bus.publish(event);
    const page = await bus.pullEventsForConsumer(consumer);
    expect(page.events.map(e => e.seq)).toEqual([2]);
    await bus.ackCursor(input.id, 2);
    await expect(bus.pullEventsForConsumer({ ...consumer, id: 'broken' }))
      .rejects.toMatchObject({ code: 'BUS_CURSOR_UNREADABLE' });
    expect((await read(file)).cursors.broken).toEqual(stored.cursors.broken);
    expect((await bus.diagnostics()).invalid).toEqual(['broken']);
    bus.dispose();
  });

  it('keeps the copied and MCP authoring guidance aligned with runtime capabilities', () => {
    for (const prompt of [buildPackCreationPrompt(), formatModuleDesignSpecForPrompt()]) {
      for (const term of ['molds', 'local-bundle', 'remote-url', 'builtin', 'czero-plugin-bridge-v1',
        'notifications:send', '/notify', 'delayMs', 'scheduleId', 'slots.dataBus', 'sourceType',
        'historyGap', 'parentEventId', 'pendingDataBusTasks', 'my-space/plugins/state.json']) {
        expect(prompt).toContain(term);
      }
    }
  });
});
