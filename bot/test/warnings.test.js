import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { closeDatabase, openDatabase } from '../src/lib/core/database.js';
import { GuildRetentionStore, RETENTION_MS } from '../src/lib/core/guildRetention.js';
import { WarningStore, warningExpiresAt } from '../src/lib/moderation/warnings.js';

const GUILD_A = '111111111111111111';
const GUILD_B = '333333333333333333';
const USER_A = '222222222222222222';
const USER_B = '444444444444444444';

async function withDatabase(run) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'fable-warnings-'));
  const db = await openDatabase(dir);
  try {
    await run(db);
  } finally {
    closeDatabase(db);
    await rm(dir, { recursive: true, force: true });
  }
}

test('stores warnings with their timestamps and aggregates active counts', async () => {
  await withDatabase(async (db) => {
    const store = new WarningStore(db);
    const now = new Date('2026-11-26T12:00:00.000Z');
    const old = new Date(now.getTime() - 31 * 24 * 60 * 60 * 1000);

    store.add(GUILD_A, {
      userId: USER_A,
      userName: 'Ana',
      moderatorId: 'mod-1',
      reason: 'Spam',
      createdAt: old,
    });
    const warning = store.add(GUILD_A, {
      userId: USER_A,
      userName: 'Ana',
      moderatorId: 'mod-1',
      reason: 'Rude',
      createdAt: now,
    });
    store.add(GUILD_A, {
      userId: USER_B,
      userName: 'Ben',
      moderatorId: 'mod-2',
      createdAt: now,
    });

    assert.equal(warning.userName, 'Ana');
    assert.equal(warning.reason, 'Rude');

    assert.equal(store.listForUser(GUILD_A, USER_A, null, now).length, 2);
    assert.deepEqual(store.counts(GUILD_A, 30, now), [
      { userId: USER_A, name: 'Ana', count: 1 },
      { userId: USER_B, name: 'Ben', count: 1 },
    ]);
    assert.equal(store.listForUser(GUILD_A, USER_A, 30, now).length, 1);
    assert.equal(
      warningExpiresAt(warning.createdAt, 30).toISOString(),
      '2026-12-26T12:00:00.000Z',
    );
    assert.equal(warningExpiresAt(warning.createdAt, null), null);
    assert.deepEqual(store.counts(GUILD_B, 30, now), []);
  });
});

test('retention removes old warnings but keeps them when set to never', async () => {
  await withDatabase(async (db) => {
    const store = new WarningStore(db);
    const now = new Date('2026-11-26T12:00:00.000Z');
    store.add(GUILD_A, {
      userId: USER_A,
      createdAt: new Date(now.getTime() - 8 * 24 * 60 * 60 * 1000),
    });
    store.add(GUILD_A, { userId: USER_A, createdAt: now });

    assert.equal(store.prune(GUILD_A, 7, now), 1);
    assert.equal(store.listForUser(GUILD_A, USER_A, 7, now).length, 1);
    assert.equal(store.prune(GUILD_A, null, now), 0);
    assert.equal(store.listForUser(GUILD_A, USER_A, null, now).length, 1);
  });
});

test('server retention deletes warning rows', async () => {
  await withDatabase(async (db) => {
    const store = new WarningStore(db);
    const retention = new GuildRetentionStore(db);
    await store.add(GUILD_A, { userId: USER_A, reason: 'Spam' });
    await retention.markLeft(GUILD_A);

    const removed = await retention.purgeExpired(
      (guildId) => store.removeForGuild(guildId),
      Date.now() + RETENTION_MS + 1000,
    );

    assert.equal(removed, 1);
    assert.deepEqual(store.listGuildIds(), []);
    assert.deepEqual(store.counts(GUILD_A, 30), []);
  });
});
