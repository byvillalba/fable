import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ChannelType } from 'discord.js';
import { purgeGuildData, trackedGuildIds } from '../src/bot/jobs.js';
import { closeDatabase, openDatabase } from '../src/lib/core/database.js';
import {
  StickyMessageManager,
  StickyMessageStore,
  isStickyMessageChannel,
  normalizeStickyMessageSettings,
} from '../src/lib/stickyMessages/index.js';

const GUILD = '111111111111111111';
const OTHER_GUILD = '222222222222222222';
const CHANNEL = '333333333333333333';
const OTHER_CHANNEL = '444444444444444444';
const BOT_ID = '555555555555555555';
const PART = { mode: 'embed', content: 'Server rules', embed: null, buttons: [], select: null };

async function withDatabase(run) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'fable-sticky-'));
  const db = await openDatabase(dir);
  try {
    await run(db);
  } finally {
    closeDatabase(db);
    await rm(dir, { recursive: true, force: true });
  }
}

function fakeMessage({ guildId = GUILD, channelId = CHANNEL, authorId = 'user', bot = false } = {}) {
  return {
    id: 'message',
    guild: { id: guildId },
    channelId,
    author: { id: authorId, bot },
  };
}

function fakeClient() {
  const calls = { deleted: [], sent: [] };
  let counter = 0;
  const channel = {
    id: CHANNEL,
    guildId: GUILD,
    isTextBased: () => true,
    permissionsFor: () => ({ has: () => true }),
    messages: {
      delete: async (messageId) => {
        calls.deleted.push(messageId);
      },
    },
    send: async (payload) => {
      calls.sent.push(payload);
      counter += 1;
      return { id: `posted-${counter}`, url: `https://discord.test/${counter}` };
    },
  };
  const guild = {
    id: GUILD,
    channels: { cache: new Map([[CHANNEL, channel]]) },
  };
  const client = {
    user: { id: BOT_ID },
    channels: { fetch: async (channelId) => (channelId === CHANNEL ? channel : null) },
    guilds: { cache: new Map([[GUILD, guild]]) },
  };
  const dependencies = {
    actions: { markSent: async () => {} },
    applications: { startWindowForAction: () => {} },
    roleMenus: { get: () => null },
    stats: { addMessagesSent: () => {} },
  };
  return { client, dependencies, calls };
}

test('sticky settings default to disabled and keep the message part', () => {
  const defaults = normalizeStickyMessageSettings({});
  assert.equal(defaults.enabled, false);
  assert.equal(defaults.channelId, '');
  assert.equal(defaults.messageId, '');
  assert.equal(defaults.part, null);
  assert.equal(defaults.updatedAt, null);

  const kept = normalizeStickyMessageSettings({ channelId: CHANNEL }, { enabled: true, part: PART });
  assert.equal(kept.enabled, true);
  assert.equal(kept.channelId, CHANNEL);
  assert.deepEqual(kept.part, PART);

  const cut = normalizeStickyMessageSettings({
    guildId: '1'.repeat(40),
    channelId: '2'.repeat(40),
    messageId: '3'.repeat(40),
    enabled: 1,
  });
  assert.equal(cut.guildId.length, 32);
  assert.equal(cut.channelId.length, 32);
  assert.equal(cut.messageId.length, 32);
  assert.equal(cut.enabled, true);

  // Stored parts are copied, so changing the returned object never edits the store.
  const source = { mode: 'components', nodes: [] };
  const copy = normalizeStickyMessageSettings({ part: source });
  copy.part.nodes.push({ type: 'content', content: 'Changed' });
  assert.deepEqual(source.nodes, []);
});

test('only text and announcement channels can hold a sticky message', () => {
  assert.equal(isStickyMessageChannel({ type: ChannelType.GuildText }), true);
  assert.equal(isStickyMessageChannel({ type: ChannelType.GuildAnnouncement }), true);
  assert.equal(isStickyMessageChannel({ type: ChannelType.GuildVoice }), false);
  assert.equal(isStickyMessageChannel(null), false);
});

test('the store saves, loads, updates and deletes a sticky message', async () => {
  await withDatabase(async (db) => {
    const store = new StickyMessageStore(db);
    await store.load();
    assert.deepEqual(store.listGuildIds(), []);
    assert.equal(store.get(GUILD).enabled, false);

    await store.update(GUILD, { enabled: true, channelId: CHANNEL, part: PART });

    const reloaded = new StickyMessageStore(db);
    await reloaded.load();
    const config = reloaded.get(GUILD);
    assert.deepEqual(reloaded.listGuildIds(), [GUILD]);
    assert.equal(config.enabled, true);
    assert.equal(config.channelId, CHANNEL);
    assert.deepEqual(config.part, PART);
    assert.equal(typeof config.updatedAt, 'string');

    await reloaded.setMessage(GUILD, 'message-1');
    assert.equal(reloaded.get(GUILD).messageId, 'message-1');
    assert.equal(reloaded.get(GUILD).channelId, CHANNEL);

    await reloaded.update(GUILD, { enabled: false });
    assert.equal(reloaded.get(GUILD).part.content, 'Server rules');

    await reloaded.removeForGuild(GUILD);
    assert.deepEqual(reloaded.listGuildIds(), []);
    assert.equal(reloaded.get(GUILD).channelId, '');

    const cleared = new StickyMessageStore(db);
    await cleared.load();
    assert.deepEqual(cleared.listGuildIds(), []);
  });
});

test('the manager reposts the sticky message and deletes the old one', async () => {
  await withDatabase(async (db) => {
    const store = new StickyMessageStore(db);
    await store.load();
    await store.update(GUILD, { enabled: true, channelId: CHANNEL, part: PART });
    const { client, dependencies, calls } = fakeClient();
    const manager = new StickyMessageManager({
      client,
      stickyMessages: store,
      ...dependencies,
    });

    assert.equal(await manager.handleMessage(fakeMessage()), true);
    assert.equal(calls.sent.length, 1);
    assert.equal(store.get(GUILD).messageId, 'posted-1');

    assert.equal(await manager.handleMessage(fakeMessage({ authorId: 'other-user' })), true);
    assert.deepEqual(calls.deleted, ['posted-1']);
    assert.equal(calls.sent.length, 2);
    assert.equal(store.get(GUILD).messageId, 'posted-2');

    // Fable's own message must not trigger another repost.
    assert.equal(await manager.handleMessage(fakeMessage({ authorId: BOT_ID, bot: true })), false);
    assert.equal(calls.sent.length, 2);

    // Another bot still moves the sticky message down.
    assert.equal(await manager.handleMessage(fakeMessage({ authorId: 'other-bot', bot: true })), true);
    assert.deepEqual(calls.deleted, ['posted-1', 'posted-2']);
    assert.equal(calls.sent.length, 3);
  });
});

test('the manager ignores other channels and a disabled module', async () => {
  await withDatabase(async (db) => {
    const store = new StickyMessageStore(db);
    await store.load();
    await store.update(GUILD, { enabled: true, channelId: CHANNEL, part: PART });
    const { client, dependencies, calls } = fakeClient();
    const manager = new StickyMessageManager({
      client,
      stickyMessages: store,
      ...dependencies,
    });

    assert.equal(await manager.handleMessage(fakeMessage({ channelId: OTHER_CHANNEL })), false);
    assert.equal(await manager.handleMessage(fakeMessage({ guildId: OTHER_GUILD })), false);
    assert.equal(calls.sent.length, 0);

    await store.update(GUILD, { enabled: false });
    assert.equal(await manager.handleMessage(fakeMessage()), false);
    assert.equal(calls.sent.length, 0);
  });
});

test('a failed post is logged and does not throw out of the manager', async () => {
  await withDatabase(async (db) => {
    const store = new StickyMessageStore(db);
    await store.load();
    await store.update(GUILD, { enabled: true, channelId: CHANNEL, part: PART });
    const { client, dependencies } = fakeClient();
    client.channels.fetch = async () => ({
      id: CHANNEL,
      guildId: GUILD,
      isTextBased: () => true,
      permissionsFor: () => ({ has: () => true }),
      send: async () => {
        throw new Error('Missing Permissions');
      },
      messages: { delete: async () => {} },
    });
    const manager = new StickyMessageManager({
      client,
      stickyMessages: store,
      ...dependencies,
    });

    assert.equal(await manager.handleMessage(fakeMessage()), true);
    assert.equal(store.get(GUILD).messageId, '');
  });
});

test('a settings change removes the old channel message and posts in the new channel', async () => {
  await withDatabase(async (db) => {
    const store = new StickyMessageStore(db);
    await store.load();
    await store.update(GUILD, { enabled: true, channelId: CHANNEL, part: PART, messageId: 'old' });
    const { client, dependencies, calls } = fakeClient();
    const manager = new StickyMessageManager({
      client,
      stickyMessages: store,
      ...dependencies,
    });

    const previous = store.get(GUILD);
    const next = await store.update(GUILD, {
      enabled: true,
      channelId: OTHER_CHANNEL,
      part: PART,
      messageId: '',
    });
    assert.equal(await manager.handleSettingsChange(previous, next), true);
    assert.deepEqual(calls.deleted, ['old']);
  });
});

test('a deleted channel clears the channel and the message id', async () => {
  await withDatabase(async (db) => {
    const store = new StickyMessageStore(db);
    await store.load();
    await store.update(GUILD, { enabled: true, channelId: CHANNEL, part: PART, messageId: 'old' });
    const manager = new StickyMessageManager({ stickyMessages: store, client: {} });

    assert.equal(await manager.handleChannelDelete({ id: OTHER_CHANNEL, guildId: GUILD }), false);
    assert.equal(store.get(GUILD).channelId, CHANNEL);

    assert.equal(await manager.handleChannelDelete({ id: CHANNEL, guildId: GUILD }), true);
    assert.equal(store.get(GUILD).channelId, '');
    assert.equal(store.get(GUILD).messageId, '');
    assert.equal(store.get(GUILD).enabled, true);
  });
});

test('a restart reposts every enabled sticky message', async () => {
  await withDatabase(async (db) => {
    const store = new StickyMessageStore(db);
    await store.load();
    await store.update(GUILD, { enabled: true, channelId: CHANNEL, part: PART, messageId: 'old' });
    const { client, dependencies, calls } = fakeClient();
    const manager = new StickyMessageManager({
      client,
      stickyMessages: store,
      ...dependencies,
    });

    assert.equal(await manager.refreshAll(), 1);
    assert.deepEqual(calls.deleted, ['old']);
    assert.equal(calls.sent.length, 1);
    assert.equal(store.get(GUILD).messageId, 'posted-1');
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

function stubStores({ stickyIds = [] } = {}) {
  const removed = [];
  const stores = {};
  for (const key of STORE_KEYS) {
    stores[key] = {
      listGuildIds: () => (key === 'stickyMessages' ? stickyIds : []),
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

test('retention tracks and removes a server that only has sticky message data', async () => {
  const { stores, removed } = stubStores({ stickyIds: [GUILD] });

  assert.deepEqual([...trackedGuildIds(stores)], [GUILD]);

  await purgeGuildData(stores, GUILD);
  assert.ok(removed.includes(`stickyMessages:${GUILD}`));
});
