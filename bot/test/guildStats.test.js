import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { closeDatabase, openDatabase } from '../src/lib/core/database.js';
import { GuildStatsStore } from '../src/lib/core/guildStats.js';
import { ModerationStore } from '../src/lib/moderation/index.js';

const GUILD_A = '111111111111111111';
const GUILD_B = '333333333333333333';

async function withDatabase(run) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'fable-stats-'));
  const db = await openDatabase(dir);
  try {
    await run(db);
  } finally {
    closeDatabase(db);
    await rm(dir, { recursive: true, force: true });
  }
}

test('daily activity is zero-filled, counted per UTC day and removed with retention', async () => {
  await withDatabase(async (db) => {
    const stats = new GuildStatsStore(db);
    const now = new Date('2026-12-03T20:00:00Z');

    stats.addMessagesSent(GUILD_A, 2, new Date('2026-12-03T12:00:00Z'));
    stats.addActionRun(GUILD_A, 1, new Date('2026-12-03T12:05:00Z'));

    const daily = stats.daily(GUILD_A, 3, now);
    assert.deepEqual(
      daily.map((row) => row.day),
      ['2026-12-01', '2026-12-02', '2026-12-03'],
    );
    assert.deepEqual(daily[0], { day: '2026-12-01', messagesSent: 0, actionRuns: 0 });
    assert.deepEqual(daily[1], { day: '2026-12-02', messagesSent: 0, actionRuns: 0 });
    assert.deepEqual(daily[2], { day: '2026-12-03', messagesSent: 2, actionRuns: 1 });
    assert.deepEqual(stats.forGuild(GUILD_A), { messagesSent: 2, actionRuns: 1 });

    assert.equal(stats.daily(GUILD_B, 1, now)[0].messagesSent, 0);
    stats.removeForGuild(GUILD_A);
    assert.equal(
      stats.daily(GUILD_A, 3, now).every((row) => !row.messagesSent && !row.actionRuns),
      true,
    );
    assert.deepEqual(stats.forGuild(GUILD_A), { messagesSent: 0, actionRuns: 0 });
    assert.equal(stats.listGuildIds().includes(GUILD_A), false);
  });
});

test('moderation actions are summed for the window and deleted with retention', async () => {
  await withDatabase(async (db) => {
    const moderation = new ModerationStore(db);
    await moderation.load();
    const now = new Date('2026-12-03T20:00:00Z');
    const at = new Date('2026-12-03T12:00:00Z');

    assert.equal(moderation.recordAction(GUILD_A, 'timeout', at), true);
    assert.equal(moderation.recordAction(GUILD_A, 'kick', at), true);
    assert.equal(moderation.recordAction(GUILD_A, 'kick', at), true);
    assert.equal(moderation.recordAction(GUILD_A, 'ban', at), true);
    assert.equal(moderation.recordAction(GUILD_A, 'warn', at), false);

    const summary = moderation.actionSummary(GUILD_A, 30, now);
    assert.deepEqual(summary, {
      timeouts: 1,
      kicks: 2,
      bans: 1,
      total: 4,
      windowDays: 30,
    });
    assert.equal(moderation.listGuildIds().includes(GUILD_A), true);

    const reopened = new ModerationStore(db);
    await reopened.load();
    assert.deepEqual(reopened.actionSummary(GUILD_A, 30, now), summary);

    await moderation.removeForGuild(GUILD_A);
    assert.deepEqual(moderation.actionSummary(GUILD_A, 30, now), {
      timeouts: 0,
      kicks: 0,
      bans: 0,
      total: 0,
      windowDays: 30,
    });
    assert.equal(moderation.listGuildIds().includes(GUILD_A), false);
  });
});
