import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CAT_CURSOR_PREFERENCES,
  deskPreferencesSchema,
  type CatCursorPreferences
} from '../core/schema/weather.js';
import { createWorkbenchServer } from '../core/server/app.js';
import { seedSpaceFromExampleIfNeeded } from '../core/server/workbench-loader.js';
import {
  createCatWorldState,
  hitTestCat,
  recordCatPointerMove,
  releaseCatGrab,
  startCatGrab,
  stepCatSimulation,
  triggerCatClick,
  triggerCatTreat,
  triggerCatWheel
} from '../core/web/src/components/cat-cursor/catPhysics.js';
import { CAT_COAT_SPECS } from '../core/web/src/components/cat-cursor/catTypes.js';

const SIM_CONFIG = {
  scale: 1,
  pointerMode: 'off' as const,
  napWhileTyping: true,
  interactivePlay: true,
  synergyBubbles: true
};

const DESKTOP_INPUT = {
  viewportWidth: 1280,
  viewportHeight: 800,
  isTyping: false,
  typingAvoidRect: null
};

describe('Cat Cursor schema & server persistence', () => {
  it('backfills catCursor defaults losslessly for legacy desk-preferences.json', () => {
    const parsed = deskPreferencesSchema.parse({
      sidebarChecklists: ['core-focus:today-top3'],
      updatedAt: '2026-12-30T10:00:00.000Z'
    });
    expect(parsed.sidebarChecklists).toEqual(['core-focus:today-top3']);
    expect(parsed.catCursor).toEqual(DEFAULT_CAT_CURSOR_PREFERENCES);
    expect(parsed.catCursor.enabled).toBe(true);
    expect(parsed.catCursor.soundEnabled).toBe(false);
  });

  it('persists partial catCursor patches via /api/desk-preferences without clobbering sidebarChecklists', async () => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'czero-cat-prefs-'));
    const repoRoot = process.cwd();
    await seedSpaceFromExampleIfNeeded(tempDir, repoRoot);

    const server = createWorkbenchServer({
      port: 0,
      spaceDir: tempDir,
      repoRoot,
      disableScheduler: true,
      disableWeatherBackground: true,
      disableFeishuSyncBackground: true,
      disableUpdaterBackground: true
    });
    const port = await server.start();
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      const r1 = await fetch(`${baseUrl}/api/desk-preferences`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sidebarChecklists: ['core-focus:today-top3'] })
      });
      expect(r1.status).toBe(200);

      const r2 = await fetch(`${baseUrl}/api/desk-preferences`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          catCursor: {
            coat: 'ragdoll',
            scale: 1.25,
            pointerMode: 'laser',
            soundEnabled: true
          }
        })
      });
      expect(r2.status).toBe(200);
      const patched = (await r2.json()) as {
        sidebarChecklists: string[];
        catCursor: CatCursorPreferences;
      };
      expect(patched.sidebarChecklists).toEqual(['core-focus:today-top3']);
      expect(patched.catCursor.coat).toBe('ragdoll');
      expect(patched.catCursor.scale).toBe(1.25);
      expect(patched.catCursor.pointerMode).toBe('laser');
      expect(patched.catCursor.soundEnabled).toBe(true);
      expect(patched.catCursor.enabled).toBe(true);

      // Subsequent sidebarChecklists patch preserves catCursor
      const r3 = await fetch(`${baseUrl}/api/desk-preferences`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sidebarChecklists: null })
      });
      expect(r3.status).toBe(200);
      const after = (await (await fetch(`${baseUrl}/api/desk-preferences`)).json()) as {
        sidebarChecklists: null;
        catCursor: CatCursorPreferences;
      };
      expect(after.sidebarChecklists).toBeNull();
      expect(after.catCursor.coat).toBe('ragdoll');
      expect(after.catCursor.pointerMode).toBe('laser');

      // Invalid scale rejected with 400
      const bad = await fetch(`${baseUrl}/api/desk-preferences`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ catCursor: { scale: 9.9 } })
      });
      expect(bad.status).toBe(400);
    } finally {
      await server.close();
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });
});

describe('Cat Cursor procedural physics engine', () => {
  it('exposes all 12 distinct feline coat specifications', () => {
    expect(CAT_COAT_SPECS).toHaveLength(12);
    const ids = new Set(CAT_COAT_SPECS.map((c) => c.id));
    expect(ids.size).toBe(12);
    expect(ids.has('black')).toBe(true);
    expect(ids.has('ragdoll')).toBe(true);
    expect(ids.has('calico')).toBe(true);
    expect(ids.has('siamese')).toBe(true);
  });

  it('chases cursor smoothly, triggers paw slaps on clicks, and rolls into furball on wheel', () => {
    const world = createCatWorldState(1280, 800);
    const startX = world.x;

    recordCatPointerMove(world, 300, 400, 1.0, SIM_CONFIG);
    for (let i = 0; i < 20; i++) {
      stepCatSimulation(world, DESKTOP_INPUT, SIM_CONFIG, 0.016);
    }
    expect(world.x).toBeLessThan(startX - 20);
    expect(['walk', 'run']).toContain(world.clip);

    world.soundQueue = [];
    triggerCatClick(world, world.x + 12, world.y, 0, 1);
    expect(world.clip).toBe('leftPaw');
    expect(world.impacts.length).toBeGreaterThan(0);
    expect(world.soundQueue).toContain('pat');

    triggerCatClick(world, world.x + 12, world.y, 1, 1);
    expect(world.clip).toBe('bothPaws');
    expect(world.soundQueue).toContain('pats');

    triggerCatWheel(world, 240, 0);
    expect(world.clip).toBe('roll');
    for (let i = 0; i < 8; i++) {
      stepCatSimulation(world, DESKTOP_INPUT, SIM_CONFIG, 0.03);
    }
    expect(world.rollBlend).toBeGreaterThan(0.5);
    for (let i = 0; i < 90; i++) {
      stepCatSimulation(world, DESKTOP_INPUT, SIM_CONFIG, 0.03);
    }
    expect(world.clip).toBe('sit');
  });

  it('keeps the larger silhouette clear of the pointer at both edges and finishes corner chases', () => {
    for (const scale of [0.6, 1, 1.6]) {
      const config = { ...SIM_CONFIG, scale };
      const world = createCatWorldState();
      for (const x of [0, 1279]) {
        recordCatPointerMove(world, x, 0, world.time, config);
        for (let i = 0; i < 120; i++) stepCatSimulation(world, DESKTOP_INPUT, config, 1 / 60);
        expect(world.clip).toBe('sit');
        expect(world.y).toBeGreaterThanOrEqual(60 * scale);
        expect(Math.sign(world.yaw)).toBe(x === 0 ? -1 : 1);
        expect(hitTestCat(world, x, 0, scale)).toBe(false);
        expect(hitTestCat(world, world.x, world.y - 36 * scale, scale)).toBe(true);
      }
      world.x = 180;
      world.y = 128;
      triggerCatClick(world, 0, 0, 0, scale);
      expect(world.pendingClickTarget).toBeTruthy();
      for (let i = 0; i < 100; i++) stepCatSimulation(world, DESKTOP_INPUT, config, 1 / 60);
      expect(world.pendingClickTarget).toBeNull();
      expect(world.soundQueue).toContain('pat');
      triggerCatTreat(world, 0, 0, 1280, 800);
      for (let i = 0; i < 140; i++) stepCatSimulation(world, DESKTOP_INPUT, config, 1 / 60);
      expect(world.treat).toBeNull();
      expect(world.soundQueue).toContain('treat');
    }
  });

  it('restarts repeated paw strikes and starts a new roll upright after recovery', () => {
    const world = createCatWorldState();
    triggerCatClick(world, world.x - 30, world.y, 0, 1);
    stepCatSimulation(world, DESKTOP_INPUT, SIM_CONFIG, 0.04);
    triggerCatClick(world, world.x - 30, world.y, 0, 1);
    expect(world.clipTime).toBe(0);
    triggerCatWheel(world, 160);
    for (let i = 0; i < 120; i++) stepCatSimulation(world, DESKTOP_INPUT, SIM_CONFIG, 1 / 60);
    triggerCatWheel(world, -80);
    expect(world.rollAngle).toBe(0);
    expect(world.rollSpeed).toBeLessThan(0);
  });

  it('naps away from overlapping text inputs while typing and wakes on deliberate movement', () => {
    const world = createCatWorldState(1280, 800);
    world.x = 500;
    world.y = 400;

    const typingInput = {
      viewportWidth: 1280,
      viewportHeight: 800,
      isTyping: true,
      typingAvoidRect: { left: 420, top: 360, right: 620, bottom: 440 }
    };

    for (let i = 0; i < 80; i++) {
      stepCatSimulation(world, typingInput, SIM_CONFIG, 0.03);
    }
    expect(world.clip).toBe('sleep');
    const stillInside =
      world.x > 420 && world.x < 620 && world.y > 360 && world.y < 440;
    expect(stillInside).toBe(false);

    recordCatPointerMove(world, world.sleepOriginX + 3, world.sleepOriginY + 2, 5.0, SIM_CONFIG);
    expect(world.clip).toBe('sleep');

    recordCatPointerMove(world, world.sleepOriginX + 45, world.sleepOriginY + 12, 5.2, SIM_CONFIG);
    expect(world.clip).toBe('wakeUp');
  });

  it('supports fish treat chase/eat and grab-and-toss physics', () => {
    const world = createCatWorldState(1280, 800);
    world.x = 400;
    world.y = 400;

    triggerCatTreat(world, 490, 400, 1280, 800);
    expect(world.clip).toBe('chaseTreat');
    let ate = false;
    for (let i = 0; i < 80; i++) {
      stepCatSimulation(world, DESKTOP_INPUT, SIM_CONFIG, 0.025);
      if (world.clip === 'eatTreat') ate = true;
    }
    expect(ate).toBe(true);
    expect(world.affection).toBeGreaterThanOrEqual(2);

    startCatGrab(world, world.x, world.y);
    expect(world.clip).toBe('grabbed');
    releaseCatGrab(world, 620, -240);
    expect(world.clip).toBe('thrown');
    for (let i = 0; i < 120; i++) {
      stepCatSimulation(world, DESKTOP_INPUT, SIM_CONFIG, 0.025);
    }
    expect(world.clip).toBe('sit');
    expect(world.zHeight).toBe(0);
    expect(world.x).toBeGreaterThanOrEqual(34);
    expect(world.x).toBeLessThanOrEqual(1280 - 34);
  });
});
