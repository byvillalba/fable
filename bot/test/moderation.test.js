import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { closeDatabase, openDatabase } from '../src/lib/core/database.js';
import { GuildRetentionStore, RETENTION_MS } from '../src/lib/core/guildRetention.js';
import {
  DELETE_MESSAGE_CHOICES,
  ModerationStore,
  formatDuration,
} from '../src/lib/moderation/index.js';

const GUILD_A = '111111111111111111';
const GUILD_B = '333333333333333333';
const CHANNEL_A = '222222222222222222';
const CHANNEL_B = '444444444444444444';

async function withDatabase(run) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'fable-moderation-'));
  const db = await openDatabase(dir);
  try {
    await run(db);
  } finally {
    closeDatabase(db);
    await rm(dir, { recursive: true, force: true });
  }
}

test('keeps a moderation log channel per server', async () => {
  await withDatabase(async (db) => {
    const store = new ModerationStore(db);
    await store.load();
    await store.setLogChannel(GUILD_A, CHANNEL_A);
    await store.setLogChannel(GUILD_B, CHANNEL_B);

    assert.equal(store.getLogChannelId(GUILD_A), CHANNEL_A);
    assert.equal(store.getLogChannelId(GUILD_B), CHANNEL_B);
    assert.deepEqual(store.listGuildIds().sort(), [GUILD_A, GUILD_B]);

    const reopened = new ModerationStore(db);
    await reopened.load();
    assert.equal(reopened.getLogChannelId(GUILD_A), CHANNEL_A);
  });
});

test('moderation is enabled by default and can be switched off', async () => {
  await withDatabase(async (db) => {
    const store = new ModerationStore(db);
    await store.load();
    assert.deepEqual(store.stateFor(GUILD_A), {
      guildId: GUILD_A,
      enabled: true,
      channelId: '',
      reportChannelId: '',
      warningsEnabled: true,
      warningRetentionDays: 30,
    });

    await store.setEnabled(GUILD_A, false);
    await store.setLogChannel(GUILD_A, CHANNEL_A);
    assert.equal(store.isEnabled(GUILD_A), false);
    assert.equal(store.getLogChannelId(GUILD_A), CHANNEL_A);

    await store.update({
      guildId: GUILD_A,
      enabled: false,
      channelId: CHANNEL_A,
      warningsEnabled: false,
      warningRetentionDays: 90,
    });
    assert.equal(store.isWarningsEnabled(GUILD_A), false);
    assert.equal(store.stateFor(GUILD_A).warningRetentionDays, 90);

    const reopened = new ModerationStore(db);
    await reopened.load();
    assert.equal(reopened.isEnabled(GUILD_A), false);
  });
});

test('adds the enabled column to an existing moderation table', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'fable-moderation-'));
  const file = path.join(dir, 'fable.sqlite');

  const legacy = new DatabaseSync(file);
  legacy.exec(
    'CREATE TABLE guild_moderation (' +
      'guild_id TEXT PRIMARY KEY, log_channel_id TEXT NOT NULL, updated_at TEXT NOT NULL)',
  );
  legacy
    .prepare('INSERT INTO guild_moderation (guild_id, log_channel_id, updated_at) VALUES (?, ?, ?)')
    .run(GUILD_A, CHANNEL_A, new Date().toISOString());
  legacy.close();

  const db = await openDatabase(dir);
  try {
    const store = new ModerationStore(db);
    await store.load();
    assert.deepEqual(store.stateFor(GUILD_A), {
      guildId: GUILD_A,
      enabled: true,
      channelId: CHANNEL_A,
      reportChannelId: '',
      warningsEnabled: true,
      warningRetentionDays: 30,
    });
  } finally {
    closeDatabase(db);
    await rm(dir, { recursive: true, force: true });
  }
});

test('updates and clears a moderation log channel', async () => {
  await withDatabase(async (db) => {
    const store = new ModerationStore(db);
    await store.load();
    await store.setLogChannel(GUILD_A, CHANNEL_A);
    await store.setLogChannel(GUILD_A, CHANNEL_B);
    assert.equal(store.getLogChannelId(GUILD_A), CHANNEL_B);

    await store.clearLogChannel(GUILD_A);
    assert.equal(store.getLogChannelId(GUILD_A), '');
    // The enabled flag stays part of the server's settings.
    assert.equal(store.isEnabled(GUILD_A), true);
    assert.deepEqual(store.listGuildIds(), [GUILD_A]);
  });
});

test('retention removes a moderation log channel after 30 days', async () => {
  await withDatabase(async (db) => {
    const moderation = new ModerationStore(db);
    await moderation.load();
    const retention = new GuildRetentionStore(db);

    await moderation.setLogChannel(GUILD_A, CHANNEL_A);
    await retention.markLeft(GUILD_A);

    const removed = await retention.purgeExpired(
      (guildId) => moderation.removeForGuild(guildId),
      Date.now() + RETENTION_MS + 1000,
    );

    assert.equal(removed, 1);
    assert.equal(moderation.getLogChannelId(GUILD_A), '');
    assert.equal(db.prepare('SELECT guild_id FROM guild_retention').all().length, 0);
  });
});

test('ban message deletion choices stay inside the Discord limit', () => {
  for (const choice of DELETE_MESSAGE_CHOICES) {
    assert.ok(choice.value >= 60, `${choice.name} must delete at least one minute`);
    assert.ok(choice.value <= 604800, `${choice.name} must stay within 7 days`);
  }
});

test('formatDuration uses whole units', () => {
  assert.equal(formatDuration(60), '1 minute');
  assert.equal(formatDuration(599), '10 minutes');
  assert.equal(formatDuration(3600), '1 hour');
  assert.equal(formatDuration(86400), '1 day');
  assert.equal(formatDuration(604800), '7 days');
  assert.equal(formatDuration(0), '0 seconds');
});
