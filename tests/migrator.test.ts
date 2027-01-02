import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  initSpace,
  migrateSpace,
  runMigratorCli,
  snapshotSpace
} from '../core/migrator/index.js';
import { CURRENT_SCHEMA_VERSION } from '../core/schema/index.js';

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

describe('core/migrator snapshotSpace', () => {
  it('excludes .backups/, .secrets/, kb/index.sqlite*, and *.tmp-* while keeping kb/sources/ and handles same-second collisions', async () => {
    const spaceDir = await makeTempDir('czero-snap-');
    await fs.mkdir(path.join(spaceDir, 'data', 'core-focus'), { recursive: true });
    await fs.mkdir(path.join(spaceDir, '.backups', 'old-backup'), { recursive: true });
    await fs.mkdir(path.join(spaceDir, '.secrets'), { recursive: true });
    await fs.mkdir(path.join(spaceDir, 'kb', 'sources', 'local-docs', '2026-12'), {
      recursive: true
    });
    await fs.writeFile(path.join(spaceDir, 'profile.json'), '{"nickname":"Alex"}');
    await fs.writeFile(
      path.join(spaceDir, 'data', 'core-focus', 'today.json'),
      '{"ok":true}'
    );
    await fs.writeFile(
      path.join(spaceDir, 'kb', 'sources', 'local-docs', '2026-12', 'doc-1.md'),
      '# Kept Canonical Source\n'
    );
    await fs.writeFile(
      path.join(spaceDir, '.secrets', 'email-imap.json'),
      '{"password":"PLAINTEXT-NEVER-BACKUP"}'
    );
    await fs.writeFile(path.join(spaceDir, 'kb', 'index.sqlite'), 'sqlite-bin');
    await fs.writeFile(path.join(spaceDir, 'kb', 'index.sqlite-wal'), 'wal-bin');
    await fs.writeFile(path.join(spaceDir, 'kb', 'index.sqlite-shm'), 'shm-bin');
    await fs.writeFile(
      path.join(spaceDir, '.backups', 'old-backup', 'stale.json'),
      '{"stale":true}'
    );
    await fs.writeFile(path.join(spaceDir, '.tmp-123-abc'), 'temp');
    await fs.writeFile(path.join(spaceDir, 'profile.json.tmp-999'), 'temp2');

    const snap1 = await snapshotSpace(spaceDir);
    const snap2 = await snapshotSpace(spaceDir);

    expect(snap1.fileCount).toBe(3);
    expect(snap2.fileCount).toBe(3);
    expect(snap1.backupDir).not.toBe(snap2.backupDir);
    expect(snap2.backupDir.endsWith('-1')).toBe(true);

    // Ensure .backups/, .secrets/, *.tmp-*, and kb/index.sqlite* were NOT copied
    const snap1Entries = await fs.readdir(snap1.backupDir);
    expect(snap1Entries).not.toContain('.backups');
    expect(snap1Entries).not.toContain('.secrets');
    expect(snap1Entries).not.toContain('.tmp-123-abc');
    expect(snap1Entries).not.toContain('profile.json.tmp-999');

    const snap1KbEntries = await fs.readdir(path.join(snap1.backupDir, 'kb'));
    expect(snap1KbEntries).toEqual(['sources']);
    const copiedDoc = await fs.readFile(
      path.join(snap1.backupDir, 'kb', 'sources', 'local-docs', '2026-12', 'doc-1.md'),
      'utf-8'
    );
    expect(copiedDoc).toContain('Kept Canonical Source');
  });

  it('throws on missing spaceDir', async () => {
    await expect(
      snapshotSpace(path.join(os.tmpdir(), 'does-not-exist-czero-12345'))
    ).rejects.toThrow();
  });

  it('supports fast upgrade scope (excluding kb/sources, assets, sync, chat-sessions, cursors, and credential files) while preserving core data', async () => {
    const spaceDir = await makeTempDir('czero-snap-upgrade-');
    await fs.mkdir(path.join(spaceDir, 'data', 'core-focus'), { recursive: true });
    await fs.mkdir(path.join(spaceDir, 'plugins', 'hobby-tea'), { recursive: true });
    await fs.mkdir(path.join(spaceDir, 'kb', 'sources', 'agent-logs', '2027-01'), {
      recursive: true
    });
    await fs.mkdir(path.join(spaceDir, 'assets', 'card-assets'), { recursive: true });
    await fs.mkdir(path.join(spaceDir, 'sync'), { recursive: true });
    await fs.mkdir(path.join(spaceDir, 'connectors'), { recursive: true });

    await fs.writeFile(path.join(spaceDir, 'profile.json'), '{"nickname":"Alex"}');
    await fs.writeFile(path.join(spaceDir, 'layout.json'), '{"enabledPacks":["core-focus"]}');
    await fs.writeFile(path.join(spaceDir, 'plugins', 'state.json'), '{"states":{}}');
    await fs.writeFile(path.join(spaceDir, 'plugins', 'hobby-tea', 'plugin.json'), '{"id":"hobby-tea"}');
    await fs.writeFile(path.join(spaceDir, 'data', 'core-focus', 'today.json'), '{"ok":true}');
    await fs.writeFile(path.join(spaceDir, 'connectors', 'configs.json'), '{"connectors":{}}');
    await fs.writeFile(path.join(spaceDir, 'connectors', 'cursors.json'), '{"huge":true}');
    await fs.writeFile(path.join(spaceDir, 'chat-sessions.json'), '[{"secret":"skip"}]');
    await fs.writeFile(path.join(spaceDir, 'sync', 'feishu-config.json'), '{"appId":"cli_x"}');
    await fs.writeFile(path.join(spaceDir, 'assets', 'card-assets', 'pic.jpg'), 'img');
    await fs.writeFile(
      path.join(spaceDir, 'kb', 'sources', 'agent-logs', '2027-01', 'log-1.md'),
      '# Agent log kept in place\n'
    );
    await fs.writeFile(path.join(spaceDir, '.env'), 'API_KEY=never-backup');
    await fs.writeFile(path.join(spaceDir, 'private.pem'), 'PRIVATE-KEY');

    const snap = await snapshotSpace(spaceDir, {
      scope: 'upgrade',
      skipUnreadableNonCritical: true
    });

    expect(snap.fileCount).toBe(6);
    const backedEntries = await fs.readdir(snap.backupDir);
    expect(backedEntries).toContain('profile.json');
    expect(backedEntries).toContain('layout.json');
    expect(backedEntries).toContain('plugins');
    expect(backedEntries).toContain('data');
    expect(backedEntries).toContain('connectors');
    expect(backedEntries).not.toContain('kb');
    expect(backedEntries).not.toContain('assets');
    expect(backedEntries).not.toContain('sync');
    expect(backedEntries).not.toContain('chat-sessions.json');
    expect(backedEntries).not.toContain('.env');
    expect(backedEntries).not.toContain('private.pem');

    const backedConnectors = await fs.readdir(path.join(snap.backupDir, 'connectors'));
    expect(backedConnectors).toEqual(['configs.json']);

    // Original kb/sources file remains 100% intact in place
    expect(
      await fs.readFile(
        path.join(spaceDir, 'kb', 'sources', 'agent-logs', '2027-01', 'log-1.md'),
        'utf-8'
      )
    ).toContain('Agent log kept in place');
  });

  it('skips host-security-broker blocked non-critical files when skipUnreadableNonCritical is enabled, while still failing on critical files with relative path', async () => {
    const spaceDir = await makeTempDir('czero-snap-broker-');
    await fs.mkdir(path.join(spaceDir, 'data', 'core-context-vault'), { recursive: true });
    await fs.writeFile(path.join(spaceDir, 'profile.json'), '{"nickname":"Alex"}');
    await fs.writeFile(path.join(spaceDir, 'layout.json'), '{"enabledPacks":["core-focus"]}');
    await fs.writeFile(
      path.join(spaceDir, 'data', 'core-context-vault', 'persona.md'),
      '# Sensitive note\n'
    );

    const realCopyFile = fs.copyFile.bind(fs);
    const copySpy = vi.spyOn(fs, 'copyFile').mockImplementation(async (src, dest, mode) => {
      if (String(src).endsWith('persona.md')) {
        throw new Error('Broker 文件操作被敏感读裁决阻止');
      }
      return realCopyFile(src, dest, mode);
    });

    try {
      const snap = await snapshotSpace(spaceDir, {
        scope: 'upgrade',
        skipUnreadableNonCritical: true
      });
      expect(snap.fileCount).toBe(2);
      expect(snap.skippedFiles).toEqual([
        {
          relPath: 'data/core-context-vault/persona.md',
          reason: 'Broker 文件操作被敏感读裁决阻止'
        }
      ]);
      // Critical files were backed up cleanly
      expect(await fs.readFile(path.join(snap.backupDir, 'profile.json'), 'utf-8')).toContain(
        'Alex'
      );
    } finally {
      copySpy.mockRestore();
    }

    // Blocking a critical file (`profile.json`) MUST still fail with actionable path info
    const criticalSpy = vi.spyOn(fs, 'copyFile').mockImplementation(async (src, dest, mode) => {
      if (String(src).endsWith('profile.json')) {
        throw new Error('Broker 文件操作被敏感读裁决阻止');
      }
      return realCopyFile(src, dest, mode);
    });

    try {
      await expect(
        snapshotSpace(spaceDir, {
          scope: 'upgrade',
          skipUnreadableNonCritical: true
        })
      ).rejects.toThrow(/profile\.json.*Broker 文件操作被敏感读裁决阻止/);
    } finally {
      criticalSpy.mockRestore();
    }
  });
});

describe('core/migrator migrateSpace', () => {
  it('migrates 1.0.0 -> 2.0.0 losslessly, creates v2 dirs (0700 .secrets), preserves extra fields/custom-packs/data, and is idempotent', async () => {
    const spaceDir = await makeTempDir('czero-migrate-');
    await fs.mkdir(path.join(spaceDir, 'custom-packs'), { recursive: true });
    await fs.mkdir(path.join(spaceDir, 'data', 'hobby-coffee'), { recursive: true });

    // Legacy 1.0.0 profile without greeting + unknown forward-compatible field
    await fs.writeFile(
      path.join(spaceDir, 'profile.json'),
      JSON.stringify(
        {
          schemaVersion: '1.0.0',
          nickname: '小墨',
          bio: '喜欢咖啡和猫',
          legacyUserNote: 'preserve-me-verbatim'
        },
        null,
        2
      )
    );

    // Legacy 1.0.0 layout with custom bentoCards & unknown field
    await fs.writeFile(
      path.join(spaceDir, 'layout.json'),
      JSON.stringify(
        {
          schemaVersion: '1.0.0',
          activeTheme: 'cozy-journal',
          enabledPacks: ['core-focus', 'hobby-coffee'],
          bentoCards: [
            {
              packId: 'hobby-coffee',
              cardId: 'beans',
              size: '2x1',
              order: 0,
              hidden: false
            }
          ],
          futureLayoutFlag: { enabled: true }
        },
        null,
        2
      )
    );

    // Valid custom pack & user data
    await fs.writeFile(
      path.join(spaceDir, 'custom-packs', 'hobby-coffee.json'),
      JSON.stringify(
        {
          id: 'hobby-coffee',
          name: '咖啡豆志',
          category: 'custom',
          icon: '☕',
          description: '我的手冲风味库',
          cards: [
            {
              id: 'beans',
              title: '豆单',
              mold: 'gallery-shelf',
              dataFile: 'beans.json',
              homeFeatured: true
            }
          ]
        },
        null,
        2
      )
    );
    const beanData = JSON.stringify({
      title: '豆单',
      columns: 2,
      items: [{ id: 'yirga', title: '耶加雪菲', status: '在喝' }]
    });
    await fs.writeFile(
      path.join(spaceDir, 'data', 'hobby-coffee', 'beans.json'),
      beanData
    );

    // Dry run must not mutate or create backups
    const dryResult = await migrateSpace(spaceDir, { dryRun: true });
    expect(dryResult.status).toBe('would-migrate');
    expect(dryResult.backupDir).toBeNull();
    const afterDry = await fs.readdir(spaceDir);
    expect(afterDry).not.toContain('.backups');

    // Execute real migration
    const migResult = await migrateSpace(spaceDir);
    expect(migResult.status).toBe('migrated');
    expect(migResult.toVersion).toBe(CURRENT_SCHEMA_VERSION);
    expect(migResult.backupDir).toBeTruthy();
    expect(migResult.customPacksValidated).toBe(1);

    const migratedProfile = JSON.parse(
      await fs.readFile(path.join(spaceDir, 'profile.json'), 'utf-8')
    );
    expect(migratedProfile.schemaVersion).toBe('2.0.0');
    expect(migratedProfile.greeting).toBe('你好，小墨');
    expect(migratedProfile.bio).toBe('喜欢咖啡和猫');
    expect(migratedProfile.legacyUserNote).toBe('preserve-me-verbatim');

    const migratedLayout = JSON.parse(
      await fs.readFile(path.join(spaceDir, 'layout.json'), 'utf-8')
    );
    expect(migratedLayout.schemaVersion).toBe('2.0.0');
    expect(migratedLayout.activeTheme).toBe('cozy-journal');
    expect(migratedLayout.colorMode).toBe('light');
    expect(migratedLayout.enabledPacks).toEqual(['core-focus', 'hobby-coffee']);
    expect(migratedLayout.bentoCards[0].packId).toBe('hobby-coffee');
    expect(migratedLayout.futureLayoutFlag).toEqual({ enabled: true });

    // v2 directories created with 0700 on .secrets
    for (const relDir of [
      path.join('kb', 'sources'),
      'connectors',
      '.secrets'
    ]) {
      const stat = await fs.stat(path.join(spaceDir, relDir));
      expect(stat.isDirectory()).toBe(true);
    }
    if (process.platform !== 'win32') {
      const secretsStat = await fs.stat(path.join(spaceDir, '.secrets'));
      expect(secretsStat.mode & 0o777).toBe(0o700);
    }

    // Data file untouched & legacy custom-pack migrated to canonical plugins/hobby-coffee/plugin.json
    expect(
      await fs.readFile(
        path.join(spaceDir, 'data', 'hobby-coffee', 'beans.json'),
        'utf-8'
      )
    ).toBe(beanData);

    const migratedPluginJson = JSON.parse(
      await fs.readFile(
        path.join(spaceDir, 'plugins', 'hobby-coffee', 'plugin.json'),
        'utf-8'
      )
    ) as { schemaVersion: string; id: string; category: string; slots: { bentoCards: unknown[] } };
    expect(migratedPluginJson.schemaVersion).toBe('2.0.0');
    expect(migratedPluginJson.id).toBe('hobby-coffee');
    expect(migratedPluginJson.category).toBe('custom');
    expect(migratedPluginJson.slots.bentoCards).toHaveLength(1);

    // Second run is idempotent
    const secondRun = await migrateSpace(spaceDir);
    expect(secondRun.status).toBe('up-to-date');
    expect(secondRun.backupDir).toBeTruthy();
    expect(secondRun.changes).toEqual([]);
  });

  it('migrates 1.1.0 -> 2.0.0 losslessly while excluding .secrets and kb/index.sqlite* from pre-migration backup', async () => {
    const spaceDir = await makeTempDir('czero-migrate-110-');
    await fs.mkdir(path.join(spaceDir, 'data', 'core-focus'), { recursive: true });
    await fs.mkdir(path.join(spaceDir, '.secrets'), { recursive: true });
    await fs.mkdir(path.join(spaceDir, 'kb'), { recursive: true });

    await fs.writeFile(
      path.join(spaceDir, 'profile.json'),
      JSON.stringify({
        schemaVersion: '1.1.0',
        nickname: '林晨',
        greeting: '早安，林晨',
        customTag: 'v1.1-extra'
      })
    );
    await fs.writeFile(
      path.join(spaceDir, 'layout.json'),
      JSON.stringify({
        schemaVersion: '1.1.0',
        activeTheme: 'czero-editorial',
        colorMode: 'dark',
        enabledPacks: ['core-focus']
      })
    );
    await fs.writeFile(
      path.join(spaceDir, '.secrets', 'email-imap.json'),
      JSON.stringify({ password: 'TOP-SECRET-AUTH-CODE' })
    );
    await fs.writeFile(path.join(spaceDir, 'kb', 'index.sqlite-wal'), 'wal-data');

    const res = await migrateSpace(spaceDir);
    expect(res.status).toBe('migrated');
    expect(res.toVersion).toBe('2.0.0');
    expect(res.backupDir).toBeTruthy();
    expect(res.changes.some((c) => c.includes('1.1.0 -> 2.0.0'))).toBe(true);

    const profile = JSON.parse(await fs.readFile(path.join(spaceDir, 'profile.json'), 'utf-8'));
    const layout = JSON.parse(await fs.readFile(path.join(spaceDir, 'layout.json'), 'utf-8'));
    expect(profile.schemaVersion).toBe('2.0.0');
    expect(profile.customTag).toBe('v1.1-extra');
    expect(layout.schemaVersion).toBe('2.0.0');
    expect(layout.colorMode).toBe('dark');

    // Pre-migration backup MUST NOT contain .secrets or index.sqlite-wal
    const backupEntries = await fs.readdir(res.backupDir!);
    expect(backupEntries).not.toContain('.secrets');
    const backupKbEntries = await fs.readdir(path.join(res.backupDir!, 'kb'));
    expect(backupKbEntries).not.toContain('index.sqlite-wal');

    // Original .secrets file remains intact with 0700 dir permissions
    const preservedSecret = await fs.readFile(
      path.join(spaceDir, '.secrets', 'email-imap.json'),
      'utf-8'
    );
    expect(preservedSecret).toContain('TOP-SECRET-AUTH-CODE');
    if (process.platform !== 'win32') {
      const secretsStat = await fs.stat(path.join(spaceDir, '.secrets'));
      expect(secretsStat.mode & 0o777).toBe(0o700);
    }
  });

  it('aborts migration before mutating if a custom pack manifest is invalid', async () => {
    const spaceDir = await makeTempDir('czero-badpack-');
    await fs.mkdir(path.join(spaceDir, 'custom-packs'), { recursive: true });
    await fs.writeFile(
      path.join(spaceDir, 'profile.json'),
      JSON.stringify({ schemaVersion: '1.0.0', nickname: 'Test' })
    );
    await fs.writeFile(
      path.join(spaceDir, 'layout.json'),
      JSON.stringify({ schemaVersion: '1.0.0', enabledPacks: ['core-focus'] })
    );
    await fs.writeFile(
      path.join(spaceDir, 'custom-packs', 'broken.json'),
      JSON.stringify({ id: 'broken', name: 'Broken', cards: [] })
    );

    await expect(migrateSpace(spaceDir)).rejects.toThrow(/Invalid custom pack/);
    const profileAfter = JSON.parse(
      await fs.readFile(path.join(spaceDir, 'profile.json'), 'utf-8')
    );
    expect(profileAfter.schemaVersion).toBe('1.0.0');
  });

  it('fails clearly when spaceDir is missing', async () => {
    const missing = path.join(os.tmpdir(), 'czero-missing-space-999');
    await expect(migrateSpace(missing)).rejects.toThrow(/init:space/);
    const exitCode = await runMigratorCli(['migrate', '--space-dir', missing]);
    expect(exitCode).toBe(1);
  });

  it('migrates legacy v1 plugins/registry.json and custom-packs/*.json on an already-2.0.0 space into plugins/<id>/plugin.json + plugins/state.json', async () => {
    const spaceDir = await makeTempDir('czero-migrate-reg-');
    await fs.mkdir(path.join(spaceDir, 'plugins'), { recursive: true });
    await fs.mkdir(path.join(spaceDir, 'custom-packs'), { recursive: true });
    await fs.writeFile(
      path.join(spaceDir, 'profile.json'),
      JSON.stringify({
        schemaVersion: '2.0.0',
        nickname: '小川',
        greeting: '你好，小川'
      })
    );
    await fs.writeFile(
      path.join(spaceDir, 'layout.json'),
      JSON.stringify({
        schemaVersion: '2.0.0',
        activeTheme: 'czero-editorial',
        colorMode: 'light',
        enabledPacks: ['core-focus', 'creator-studio']
      })
    );
    await fs.writeFile(
      path.join(spaceDir, 'plugins', 'registry.json'),
      JSON.stringify(
        {
          schemaVersion: '1.0.0',
          registered: {
            'creator-studio': {
              schemaVersion: '1.0.0',
              id: 'creator-studio',
              name: '自媒体运营台',
              version: '1.0.0',
              icon: 'cinema',
              accentToken: 'coral',
              description: '外部运营系统',
              slots: {
                nav: 'primary',
                workspace: { kind: 'remote-url', url: 'http://127.0.0.1:5200' },
                bentoCards: []
              }
            }
          },
          states: {
            'creator-studio': { enabled: true, useProxyOverride: true }
          }
        },
        null,
        2
      )
    );

    const mig = await migrateSpace(spaceDir);
    expect(mig.status).toBe('migrated');
    expect(mig.pluginsMigrated).toBe(1);

    const migratedManifest = JSON.parse(
      await fs.readFile(path.join(spaceDir, 'plugins', 'creator-studio', 'plugin.json'), 'utf-8')
    ) as { schemaVersion: string; id: string };
    expect(migratedManifest.schemaVersion).toBe('2.0.0');
    expect(migratedManifest.id).toBe('creator-studio');

    const migratedState = JSON.parse(
      await fs.readFile(path.join(spaceDir, 'plugins', 'state.json'), 'utf-8')
    ) as { states: Record<string, { useProxyOverride?: boolean }> };
    expect(migratedState.states['creator-studio']?.useProxyOverride).toBe(true);
    await expect(fs.access(path.join(spaceDir, 'plugins', 'registry.json'))).rejects.toThrow();

    const second = await migrateSpace(spaceDir);
    expect(second.status).toBe('up-to-date');
  });
});

describe('core/migrator initSpace', () => {
  it('copies example seed, refuses overwrite without --force, and snapshots on --force', async () => {
    const exampleDir = await makeTempDir('czero-example-');
    const spaceDir = await makeTempDir('czero-init-target-');

    await fs.mkdir(path.join(exampleDir, 'data', 'core-focus'), { recursive: true });
    await fs.writeFile(
      path.join(exampleDir, 'profile.json'),
      JSON.stringify({ schemaVersion: '1.1.0', nickname: 'Demo', greeting: '你好，Demo' })
    );
    await fs.writeFile(
      path.join(exampleDir, 'layout.json'),
      JSON.stringify({ schemaVersion: '1.1.0', enabledPacks: ['core-focus'] })
    );
    await fs.writeFile(
      path.join(exampleDir, 'data', 'core-focus', 'note.md'),
      '# Demo\n'
    );

    const first = await initSpace(spaceDir, { exampleDir });
    expect(first.fileCount).toBe(3);
    expect(first.backupDir).toBeNull();

    // Refuses overwrite without --force
    await expect(initSpace(spaceDir, { exampleDir })).rejects.toThrow(/--force/);

    // Force creates backup before overwriting
    const forced = await initSpace(spaceDir, { exampleDir, force: true });
    expect(forced.backupDir).toBeTruthy();
  });

  it('fails cleanly when my-space.example is missing', async () => {
    const spaceDir = await makeTempDir('czero-init-missing-ex-');
    await expect(
      initSpace(spaceDir, {
        exampleDir: path.join(os.tmpdir(), 'missing-example-dir-999')
      })
    ).rejects.toThrow(/my-space\.example/);
  });
});
