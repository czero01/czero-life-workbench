import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  MOLD_CATALOG,
  MOLD_IDS,
  PackCardDefSchema,
  PackManifestSchema,
  SecurityError,
  SpaceOperationError,
  applyLayoutUpdate,
  atomicWriteFile,
  ensureMinimalSpace,
  listCatalog,
  parseMarkdownNoteFile,
  resolveRepoRoot,
  resolveSafeChild,
  safeFileNameSchema,
  safeIdSchema,
  serializeMarkdownNoteFile,
  validateMoldPayload,
  withSpaceLock
} from '../core/schema/index.js';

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

describe('core/schema molds & catalog', () => {
  it('validates all 8 MOLD_CATALOG example payloads', () => {
    expect(MOLD_CATALOG).toHaveLength(8);
    expect(MOLD_CATALOG.map((m) => m.id)).toEqual([...MOLD_IDS]);

    for (const entry of MOLD_CATALOG) {
      const result = validateMoldPayload(entry.id, entry.examplePayload);
      expect(result.success).toBe(true);
    }
  });

  it('rejects invalid payloads per mold and unknown mold IDs', () => {
    const badChecklist = validateMoldPayload('checklist-card', {
      groups: []
    });
    expect(badChecklist.success).toBe(false);

    const badProgress = validateMoldPayload('progress-ring', {
      label: 'Savings',
      current: 100,
      target: -5,
      unit: '元'
    });
    expect(badProgress.success).toBe(false);

    const badCountdown = validateMoldPayload('countdown-alert', {
      events: [{ id: 'evt-1', label: 'Trip', targetDate: '2026/12/31' }]
    });
    expect(badCountdown.success).toBe(false);

    const unknownMold = validateMoldPayload('nonexistent-mold', {});
    expect(unknownMold.success).toBe(false);
  });
});

describe('core/schema pack & .md extension enforcement', () => {
  it('allows .md dataFile only for markdown-note mold', () => {
    const validMd = PackCardDefSchema.safeParse({
      id: 'quick-note',
      title: 'Quick Note',
      mold: 'markdown-note',
      dataFile: 'quick-note.md'
    });
    expect(validMd.success).toBe(true);

    const validMdJson = PackCardDefSchema.safeParse({
      id: 'quick-note-json',
      title: 'Quick Note JSON',
      mold: 'markdown-note',
      dataFile: 'quick-note.json'
    });
    expect(validMdJson.success).toBe(true);

    const invalidMd = PackCardDefSchema.safeParse({
      id: 'bad-checklist',
      title: 'Checklist',
      mold: 'checklist-card',
      dataFile: 'checklist.md'
    });
    expect(invalidMd.success).toBe(false);
  });

  it('validates PackManifestSchema', () => {
    const parsed = PackManifestSchema.safeParse({
      id: 'hobby-coffee',
      name: '手冲咖啡风味志',
      category: 'custom',
      icon: '☕',
      accentToken: 'amber',
      description: '记录豆单、萃取曲线与风味评分',
      cards: [
        {
          id: 'bean-shelf',
          title: '豆单货架',
          mold: 'gallery-shelf',
          dataFile: 'bean-shelf.json',
          homeFeatured: true
        }
      ]
    });
    expect(parsed.success).toBe(true);
  });
});

describe('core/schema ID safety & path traversal protection', () => {
  it('rejects unsafe IDs and unsafe file names', () => {
    expect(safeIdSchema.safeParse('pack-fitness').success).toBe(true);
    expect(safeIdSchema.safeParse('../etc').success).toBe(false);
    expect(safeIdSchema.safeParse('UpperCase').success).toBe(false);
    expect(safeIdSchema.safeParse('-leading').success).toBe(false);
    expect(safeIdSchema.safeParse('trailing-').success).toBe(false);
    expect(safeIdSchema.safeParse('a/b').success).toBe(false);

    expect(safeFileNameSchema.safeParse('today-top3.json').success).toBe(true);
    expect(safeFileNameSchema.safeParse('quick-inbox.md').success).toBe(true);
    expect(safeFileNameSchema.safeParse('../secret.json').success).toBe(false);
    expect(safeFileNameSchema.safeParse('.hidden.json').success).toBe(false);
    expect(safeFileNameSchema.safeParse('sub/file.json').success).toBe(false);
    expect(safeFileNameSchema.safeParse('notes.txt').success).toBe(false);
  });

  it('throws SecurityError on path traversal in resolveSafeChild', () => {
    const base = path.resolve('/tmp/czero-test-base');
    expect(resolveSafeChild(base, 'data', 'pack-1', 'card.json')).toBe(
      path.join(base, 'data', 'pack-1', 'card.json')
    );

    expect(() => resolveSafeChild(base, '..', 'outside.json')).toThrow(
      SecurityError
    );
    expect(() => resolveSafeChild(base, '/etc/passwd')).toThrow(SecurityError);
    expect(() => resolveSafeChild(base, 'a', '..', '..', 'b')).toThrow(
      SecurityError
    );
    expect(() => resolveSafeChild(base, '')).toThrow(SecurityError);
  });
});

describe('core/schema markdown frontmatter round-trip', () => {
  it('round-trips frontmatter metadata and body deterministically', () => {
    const original = {
      title: '灵感速记: "咖啡与工作台"',
      content: '# 今日摘录\n\n- 尝试浅烘埃塞豆\n- 保持工作台清爽',
      tags: ['灵感', '咖啡'],
      mood: '专注',
      pinnedQuote: '少即是多',
      updatedAt: '2026-12-17T09:00:00.000Z'
    };

    const serialized = serializeMarkdownNoteFile(original);
    const parsed = parseMarkdownNoteFile(serialized);
    expect(parsed).toEqual(original);
    expect(serializeMarkdownNoteFile(parsed)).toBe(serialized);
  });

  it('parses plain markdown and YAML multiline tag lists', () => {
    const yamlList = [
      '---',
      'title: 周末复盘',
      'tags:',
      '  - 复盘',
      '  - 效率',
      '---',
      '',
      '本周完成了核心工作流搭建。'
    ].join('\n');

    const parsed = parseMarkdownNoteFile(yamlList);
    expect(parsed.title).toBe('周末复盘');
    expect(parsed.tags).toEqual(['复盘', '效率']);
    expect(parsed.content).toBe('本周完成了核心工作流搭建。');

    const plain = parseMarkdownNoteFile('只是一段纯文本随笔。', '随笔');
    expect(plain.title).toBe('随笔');
    expect(plain.content).toBe('只是一段纯文本随笔。');
  });
});

describe('core/schema resolveRepoRoot, atomicWriteFile & space-ops', () => {
  it('resolves repository root accurately and honors CZERO_ROOT', () => {
    const repoRoot = resolveRepoRoot();
    expect(path.basename(repoRoot)).toBe('czero-life-workbench');

    const prev = process.env.CZERO_ROOT;
    process.env.CZERO_ROOT = repoRoot;
    try {
      expect(resolveRepoRoot()).toBe(repoRoot);
    } finally {
      if (prev === undefined) {
        delete process.env.CZERO_ROOT;
      } else {
        process.env.CZERO_ROOT = prev;
      }
    }
  });

  it('writes files atomically without leaving temp files', async () => {
    const dir = await makeTempDir('czero-atomic-');
    const target = path.join(dir, 'nested', 'test.json');
    await atomicWriteFile(target, '{"ok":true}\n');
    const content = await fs.readFile(target, 'utf-8');
    expect(content).toBe('{"ok":true}\n');

    const entries = await fs.readdir(path.dirname(target));
    expect(entries).toEqual(['test.json']);
  });

  it('executes space-ops with zero-pollution validation', async () => {
    const fakeRepo = await makeTempDir('czero-repo-');
    const spaceDir = await makeTempDir('czero-space-');

    // Create minimal pack + theme fixtures in fakeRepo
    await fs.mkdir(path.join(fakeRepo, 'packs', 'core-focus', 'defaults'), {
      recursive: true
    });
    await fs.writeFile(
      path.join(fakeRepo, 'packs', 'core-focus', 'manifest.json'),
      JSON.stringify({
        id: 'core-focus',
        name: '今日主焦',
        category: 'core',
        icon: '🎯',
        accentToken: 'coral',
        description: '今日核心任务',
        cards: [
          {
            id: 'today-top3',
            title: 'Top 3',
            mold: 'checklist-card',
            dataFile: 'today-top3.json',
            defaultSize: '2x1',
            homeFeatured: true
          }
        ]
      })
    );
    await fs.writeFile(
      path.join(fakeRepo, 'packs', 'core-focus', 'defaults', 'today-top3.json'),
      JSON.stringify({
        title: '今日 Top 3',
        groups: [
          {
            id: 'top3',
            label: '核心任务',
            items: [{ id: 't1', text: '测试任务', checked: false }]
          }
        ]
      })
    );

    await fs.mkdir(path.join(fakeRepo, 'themes', 'czero-editorial'), {
      recursive: true
    });
    await fs.writeFile(
      path.join(fakeRepo, 'themes', 'czero-editorial', 'theme.json'),
      JSON.stringify({
        id: 'czero-editorial',
        name: 'Editorial',
        description: 'Warm paper studio theme',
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

    // Invalid theme must reject BEFORE writing anything to spaceDir
    await expect(
      applyLayoutUpdate(fakeRepo, spaceDir, { activeTheme: 'nonexistent-theme' })
    ).rejects.toThrow(SpaceOperationError);
    expect(await fs.readdir(spaceDir)).toEqual([]);

    // Valid update seeds minimal space + pack defaults
    const updated = await applyLayoutUpdate(fakeRepo, spaceDir, {
      enabledPacks: ['core-focus', 'core-focus'],
      colorMode: 'dark'
    });
    expect(updated.layout.enabledPacks).toEqual(['core-focus']);
    expect(updated.layout.colorMode).toBe('dark');
    expect(updated.seededFiles).toContain(path.join('data', 'core-focus', 'today-top3.json'));

    const catalog = await listCatalog(fakeRepo, spaceDir, 'all');
    expect(catalog.molds).toHaveLength(8);
    expect(catalog.packs?.map((p) => p.id)).toEqual(['core-focus']);
    expect(catalog.themes?.map((t) => t.id)).toEqual(['czero-editorial']);

    const ensured = await ensureMinimalSpace(fakeRepo, spaceDir);
    expect(ensured.created).toBe(false);
  });

  it('serializes concurrent withSpaceLock callers, allows reentrancy, and releases on error', async () => {
    const spaceA = await makeTempDir('czero-lock-a-');
    const spaceB = await makeTempDir('czero-lock-b-');
    const events: string[] = [];

    const task1 = withSpaceLock(spaceA, async () => {
      events.push('t1-start');
      await new Promise((r) => setTimeout(r, 20));
      const nested = await withSpaceLock(spaceA, async () => {
        events.push('t1-reentrant');
        return 'ok';
      });
      expect(nested).toBe('ok');
      events.push('t1-end');
    });

    const task2 = withSpaceLock(spaceA, async () => {
      events.push('t2-start');
      throw new Error('boom');
    }).catch(() => {
      events.push('t2-caught');
    });

    const task3 = withSpaceLock(spaceA, async () => {
      events.push('t3-start');
      events.push('t3-end');
    });

    const taskB = withSpaceLock(spaceB, async () => {
      events.push('tb-run');
    });

    await Promise.all([task1, task2, task3, taskB]);

    expect(events.indexOf('t1-end')).toBeLessThan(events.indexOf('t2-start'));
    expect(events.indexOf('t2-start')).toBeLessThan(events.indexOf('t3-start'));
    expect(events).toContain('t2-caught');
    expect(events).toContain('t1-reentrant');
    expect(events).toContain('tb-run');
  });
});
