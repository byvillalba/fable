import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ChannelType } from 'discord.js';
import { purgeGuildData, trackedGuildIds } from '../src/bot/jobs.js';
import {
  AutoDeleteManager,
  AutoDeleteStore,
  isAutoDeleteChannel,
  normalizeAutoDeleteSettings,
} from '../src/lib/autoDelete/index.js';
import { closeDatabase, openDatabase } from '../src/lib/core/database.js';

const GUILD = '111111111111111111';
const OTHER_GUILD = '222222222222222222';
const CHANNEL = '333333333333333333';
const OTHER_CHANNEL = '444444444444444444';

async function withDatabase(run) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'fable-auto-delete-'));
  const db = await openDatabase(dir);
  try {
    await run(db);
  } finally {
    closeDatabase(db);
    await rm(dir, { recursive: true, force: true });
  }
}

function fakeMessage({ guildId = GUILD, channelId = CHANNEL, bot = false } = {}) {
  const message = {
    id: '555555555555555555',
    guild: { id: guildId },
    channelId,
    author: { bot },
    deleted: false,
  };
  message.delete = async () => {
    message.deleted = true;
  };
  return message;
}

test('settings default to disabled and cut ids to the stored length', () => {
  const defaults = normalizeAutoDeleteSettings({});
  assert.equal(defaults.enabled, false);
  assert.equal(defaults.channelId, '');
  assert.equal(defaults.updatedAt, null);

  const cut = normalizeAutoDeleteSettings({
    guildId: `${'1'.repeat(40)}`,
    channelId: `${'2'.repeat(40)}`,
    enabled: 1,
  });
  assert.equal(cut.guildId.length, 32);
  assert.equal(cut.channelId.length, 32);
  assert.equal(cut.enabled, true);

  const kept = normalizeAutoDeleteSettings({ channelId: CHANNEL }, { enabled: true });
  assert.equal(kept.enabled, true);
  assert.equal(kept.channelId, CHANNEL);
});

test('only text and announcement channels can be cleaned', () => {
  assert.equal(isAutoDeleteChannel({ type: ChannelType.GuildText }), true);
  assert.equal(isAutoDeleteChannel({ type: ChannelType.GuildAnnouncement }), true);
  assert.equal(isAutoDeleteChannel({ type: ChannelType.GuildVoice }), false);
  assert.equal(isAutoDeleteChannel(null), false);
});

test('the store saves, loads and deletes the auto delete channel', async () => {
  await withDatabase(async (db) => {
    const store = new AutoDeleteStore(db);
    await store.load();
    assert.deepEqual(store.listGuildIds(), []);
    assert.equal(store.get(GUILD).enabled, false);

    await store.update(GUILD, { enabled: true, channelId: CHANNEL });

    const reloaded = new AutoDeleteStore(db);
    await reloaded.load();
    const config = reloaded.get(GUILD);
    assert.deepEqual(reloaded.listGuildIds(), [GUILD]);
    assert.equal(config.enabled, true);
    assert.equal(config.channelId, CHANNEL);
    assert.equal(typeof config.updatedAt, 'string');

    await reloaded.update(GUILD, { enabled: false });
    assert.equal(reloaded.get(GUILD).channelId, CHANNEL);

    await reloaded.removeForGuild(GUILD);
    assert.deepEqual(reloaded.listGuildIds(), []);
    assert.equal(reloaded.get(GUILD).channelId, '');

    const cleared = new AutoDeleteStore(db);
    await cleared.load();
    assert.deepEqual(cleared.listGuildIds(), []);
  });
});

test('the manager deletes human messages in the configured channel only', async () => {
  await withDatabase(async (db) => {
    const store = new AutoDeleteStore(db);
    await store.load();
    await store.update(GUILD, { enabled: true, channelId: CHANNEL });
    const manager = new AutoDeleteManager({ autoDelete: store });

    const human = fakeMessage();
    assert.equal(await manager.handleMessage(human), true);
    assert.equal(human.deleted, true);

    const bot = fakeMessage({ bot: true });
    assert.equal(await manager.handleMessage(bot), false);
    assert.equal(bot.deleted, false);

    const otherChannel = fakeMessage({ channelId: OTHER_CHANNEL });
    assert.equal(await manager.handleMessage(otherChannel), false);
    assert.equal(otherChannel.deleted, false);

    const otherGuild = fakeMessage({ guildId: OTHER_GUILD });
    assert.equal(await manager.handleMessage(otherGuild), false);
    assert.equal(otherGuild.deleted, false);

    await store.update(GUILD, { enabled: false });
    const disabled = fakeMessage();
    assert.equal(await manager.handleMessage(disabled), false);
    assert.equal(disabled.deleted, false);
  });
});

test('a failed deletion does not throw out of the manager', async () => {
  await withDatabase(async (db) => {
    const store = new AutoDeleteStore(db);
    await store.load();
    await store.update(GUILD, { enabled: true, channelId: CHANNEL });
    const manager = new AutoDeleteManager({ autoDelete: store });

    const message = fakeMessage();
    message.delete = async () => {
      throw new Error('Missing Permissions');
    };

    assert.equal(await manager.handleMessage(message), false);
  });
});

test('a deleted channel clears the saved auto delete channel', async () => {
  await withDatabase(async (db) => {
    const store = new AutoDeleteStore(db);
    await store.load();
    await store.update(GUILD, { enabled: true, channelId: CHANNEL });
    const manager = new AutoDeleteManager({ autoDelete: store });

    assert.equal(await manager.handleChannelDelete({ id: OTHER_CHANNEL, guildId: GUILD }), false);
    assert.equal(store.get(GUILD).channelId, CHANNEL);

    assert.equal(await manager.handleChannelDelete({ id: CHANNEL, guildId: GUILD }), true);
    assert.equal(store.get(GUILD).channelId, '');
    assert.equal(store.get(GUILD).enabled, true);
  });
});

const STORE_KEYS = [
  'welcome',
  'invites',
  'inviteStats',
  'settings',
  'moderation',
  'security',
  'voiceChannels',
  'dynamicSlowMode',
  'autoDelete',
  'stickyMessages',
  'warnings',
  'joinRoles',
  'actions',
  'messages',
  'roleMenus',
  'stats',
  'applications',
  'team',
  'teamMonitoring',
  'canvas',
];

function stubStores({ autoDeleteIds = [] } = {}) {
  const removed = [];
  const stores = {};
  for (const key of STORE_KEYS) {
    stores[key] = {
      listGuildIds: () => (key === 'autoDelete' ? autoDeleteIds : []),
      removeForGuild: async (guildId) => {
        removed.push(`${key}:${guildId}`);
      },
    };
  }
  stores.messages.listDrafts = () => [];
  stores.messages.listTemplates = () => [];
  stores.messages.listScheduled = () => [];
  return { stores, removed };
}

test('retention tracks and removes a server that only has auto delete data', async () => {
  const { stores, removed } = stubStores({ autoDeleteIds: [GUILD] });

  assert.deepEqual([...trackedGuildIds(stores)], [GUILD]);

  await purgeGuildData(stores, GUILD);
  assert.ok(removed.includes(`autoDelete:${GUILD}`));
});
