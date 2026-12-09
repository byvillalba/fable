import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { closeDatabase, openDatabase } from '../src/lib/core/database.js';
import {
  DynamicSlowModeStore,
  computeSlowModeSeconds,
  normalizeSlowModeSettings,
} from '../src/lib/dynamicSlowMode/index.js';

const GUILD = '111111111111111111';
const CHANNEL = '333333333333333333';

async function withDatabase(run) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'fable-slow-mode-'));
  const db = await openDatabase(dir);
  try {
    await run(db);
  } finally {
    closeDatabase(db);
    await rm(dir, { recursive: true, force: true });
  }
}

test('slow mode scales between the quiet and busy values', () => {
  const range = { quietSeconds: 2, busySeconds: 6, quietRate: 3, busyRate: 12 };

  assert.equal(computeSlowModeSeconds({ ...range, rate: 0 }), 2);
  assert.equal(computeSlowModeSeconds({ ...range, rate: 3 }), 2);
  assert.equal(computeSlowModeSeconds({ ...range, rate: 7.5 }), 4);
  assert.equal(computeSlowModeSeconds({ ...range, rate: 12 }), 6);
  assert.equal(computeSlowModeSeconds({ ...range, rate: 60 }), 6);
  assert.equal(computeSlowModeSeconds({ ...range, rate: Number.NaN }), 2);
});

test('settings are clamped and keep the busy value above the quiet one', () => {
  const normalized = normalizeSlowModeSettings({
    quietSeconds: 900,
    busySeconds: 1,
    quietRate: 200,
    busyRate: 0,
    windowMinutes: 0,
  });

  assert.equal(normalized.quietSeconds, 600);
  assert.equal(normalized.busySeconds, 600);
  assert.equal(normalized.quietRate, 119);
  assert.equal(normalized.busyRate, 120);
  assert.equal(normalized.windowMinutes, 1);

  const ordered = normalizeSlowModeSettings({ quietSeconds: 5, busySeconds: 3 });
  assert.equal(ordered.quietSeconds, 5);
  assert.equal(ordered.busySeconds, 5);

  const defaults = normalizeSlowModeSettings({});
  assert.equal(defaults.enabled, false);
  assert.equal(defaults.quietSeconds, 2);
  assert.equal(defaults.busySeconds, 6);
  assert.equal(defaults.windowMinutes, 5);
});

test('the store saves, loads and deletes the dynamic slow mode settings', async () => {
  await withDatabase(async (db) => {
    const store = new DynamicSlowModeStore(db);
    await store.load();
    assert.deepEqual(store.listGuildIds(), []);
    assert.equal(store.get(GUILD).enabled, false);

    await store.update(GUILD, {
      enabled: true,
      channelId: CHANNEL,
      quietSeconds: 2,
      busySeconds: 6,
      quietRate: 3,
      busyRate: 12,
      windowMinutes: 5,
    });

    const reloaded = new DynamicSlowModeStore(db);
    await reloaded.load();
    const config = reloaded.get(GUILD);
    assert.deepEqual(reloaded.listGuildIds(), [GUILD]);
    assert.equal(config.enabled, true);
    assert.equal(config.channelId, CHANNEL);
    assert.equal(config.quietSeconds, 2);
    assert.equal(config.busySeconds, 6);
    assert.equal(config.windowMinutes, 5);

    await reloaded.update(GUILD, {
      appliedSeconds: 6,
      previousSeconds: 4,
      lastAppliedAt: '2026-01-01T00:00:00.000Z',
    });
    const tracked = reloaded.get(GUILD);
    assert.equal(tracked.appliedSeconds, 6);
    assert.equal(tracked.previousSeconds, 4);
    assert.equal(tracked.channelId, CHANNEL);

    await reloaded.removeForGuild(GUILD);
    assert.deepEqual(reloaded.listGuildIds(), []);
    assert.equal(reloaded.get(GUILD).channelId, '');

    const cleared = new DynamicSlowModeStore(db);
    await cleared.load();
    assert.deepEqual(cleared.listGuildIds(), []);
  });
});
