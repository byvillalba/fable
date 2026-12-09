import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ChannelType, InteractionContextType, MessageFlags } from 'discord.js';
import { closeDatabase, openDatabase } from '../src/lib/core/database.js';
import { GuildRetentionStore, RETENTION_MS } from '../src/lib/core/guildRetention.js';
import {
  DEFAULT_VOICE_NAME_TEMPLATE,
  VoiceChannelManager,
  VoiceChannelStore,
  renderVoiceChannelName,
} from '../src/lib/voiceChannels/index.js';

const GUILD = '111111111111111111';
const CATEGORY = '222222222222222222';
const HUB = '666666666666666666';
const CHANNEL = '333333333333333333';
const OTHER_CHANNEL = '444444444444444444';
const USER = '555555555555555555';
const OTHER_USER = '777777777777777777';
const THIRD_USER = '888888888888888888';
const FOURTH_USER = '999999999999999999';

async function withDatabase(run) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'fable-voice-'));
  const db = await openDatabase(dir);
  try {
    await run(db);
  } finally {
    closeDatabase(db);
    await rm(dir, { recursive: true, force: true });
  }
}

function fakeVoice(overrides = {}) {
  let settings = {
    guildId: GUILD,
    enabled: true,
    categoryId: CATEGORY,
    triggerChannelId: '',
    nameTemplate: DEFAULT_VOICE_NAME_TEMPLATE,
    maxChannels: 0,
    counter: 0,
    updatedAt: null,
    ...overrides.settings,
  };
  const sessions = new Map();
  for (const session of overrides.sessions ?? []) sessions.set(session.channelId, session);
  return {
    get: () => ({ ...settings }),
    nextCounter() {
      const numbers = [...sessions.values()]
        .filter((session) => session.guildId === settings.guildId)
        .map((session) => Number(session.number))
        .filter((number) => Number.isInteger(number) && number >= 1);
      const highest = numbers.length ? Math.max(...numbers) : 0;
      const counter = highest >= 99 ? 1 : highest + 1;
      settings = { ...settings, counter };
      return counter;
    },
    addSession(session) {
      sessions.set(session.channelId, session);
      return session;
    },
    getSession(channelId) {
      return sessions.get(channelId) ?? null;
    },
    sessionsForGuild(guildId) {
      return [...sessions.values()].filter((session) => session.guildId === guildId);
    },
    countSessions(guildId) {
      return this.sessionsForGuild(guildId).length;
    },
    removeSession(channelId) {
      sessions.delete(channelId);
    },
    listGuildIds() {
      return [...new Set([settings.guildId, ...[...sessions.values()].map((s) => s.guildId)])];
    },
    removeForGuild() {
      sessions.clear();
    },
    get settings() {
      return settings;
    },
  };
}

function channel(id = CHANNEL, members = 0) {
  return {
    id,
    guildId: GUILD,
    type: ChannelType.GuildVoice,
    members: { size: members },
    delete: async () => {},
  };
}

function category() {
  return { id: CATEGORY, type: ChannelType.GuildCategory, name: 'Voice' };
}

function guild(channelList = [category()]) {
  const cache = new Map(channelList.map((item) => [item.id, item]));
  let createdCount = 0;
  return {
    id: GUILD,
    name: 'Test Server',
    channels: {
      cache,
      create: async (options) => {
        createdCount += 1;
        const created = channel(`created-channel-${createdCount}`, 0);
        created.name = options.name;
        cache.set(created.id, created);
        return created;
      },
    },
  };
}

function interaction(guildArg, memberOverrides = {}, userOverrides = {}) {
  let reply = null;
  const user = { id: USER, username: 'alice', tag: 'alice#0001', ...userOverrides };
  const member = {
    id: user.id,
    displayName: user.username === 'alice' ? 'Alice' : user.username,
    ...userOverrides,
    voice: {
      channelId: 'old-voice',
      setChannel: async () => {},
    },
    ...memberOverrides,
  };
  return {
    guild: guildArg,
    member,
    user,
    inGuild: () => true,
    deferred: false,
    replied: false,
    reply: async (payload) => {
      reply = payload;
    },
    get replyPayload() {
      return reply;
    },
  };
}

function manager(guildArg, voice = fakeVoice(), options = {}) {
  const client = {
    user: { id: 'bot' },
    guilds: { cache: new Map([[GUILD, guildArg]]) },
    channels: { fetch: async () => null },
  };
  return { manager: new VoiceChannelManager({ client, voice, ...options }), voice, client };
}

function replyText(payload) {
  return JSON.stringify(payload?.components ?? []);
}

test('voice settings, counter and sessions persist per server', async () => {
  await withDatabase(async (db) => {
    const store = await new VoiceChannelStore(db).load();
    assert.deepEqual(store.get(GUILD), {
      guildId: GUILD,
      enabled: false,
      categoryId: '',
      triggerChannelId: '',
      nameTemplate: DEFAULT_VOICE_NAME_TEMPLATE,
      maxChannels: 0,
      counter: 0,
      updatedAt: null,
    });

    await store.update(GUILD, {
      enabled: true,
      categoryId: CATEGORY,
      triggerChannelId: HUB,
      nameTemplate: 'Room {counter} for {username}',
      maxChannels: 10,
    });
    assert.equal(store.nextCounter(GUILD), 1);
    assert.equal(store.nextCounter(GUILD), 1);
    store.addSession({
      channelId: CHANNEL,
      guildId: GUILD,
      ownerId: USER,
      number: 2,
    });
    assert.equal(store.nextCounter(GUILD), 3);

    const reopened = await new VoiceChannelStore(db).load();
    assert.equal(reopened.get(GUILD).enabled, true);
    assert.equal(reopened.get(GUILD).categoryId, CATEGORY);
    assert.equal(reopened.get(GUILD).triggerChannelId, HUB);
    assert.equal(reopened.get(GUILD).nameTemplate, 'Room {counter} for {username}');
    assert.equal(reopened.get(GUILD).maxChannels, 10);
    assert.equal(reopened.get(GUILD).counter, 3);
    assert.equal(reopened.countSessions(GUILD), 1);
    assert.equal(reopened.sessionsForGuild(GUILD)[0].channelId, CHANNEL);

    reopened.write({ ...reopened.get(GUILD), counter: 99 });
    assert.equal(reopened.nextCounter(GUILD), 3);
    reopened.removeSession(CHANNEL);
    assert.equal(reopened.nextCounter(GUILD), 1);

    await reopened.removeForGuild(GUILD);
    assert.equal(reopened.get(GUILD).enabled, false);
    assert.equal(reopened.get(GUILD).counter, 0);
    assert.deepEqual(reopened.sessionsForGuild(GUILD), []);
    assert.deepEqual(reopened.listGuildIds(), []);
  });
});

test('server retention deletes voice settings and sessions', async () => {
  await withDatabase(async (db) => {
    const store = await new VoiceChannelStore(db).load();
    await store.update(GUILD, {
      enabled: true,
      categoryId: CATEGORY,
      triggerChannelId: HUB,
      nameTemplate: DEFAULT_VOICE_NAME_TEMPLATE,
      maxChannels: 5,
    });
    store.addSession({ channelId: CHANNEL, guildId: GUILD, ownerId: USER, number: 1 });

    const retention = new GuildRetentionStore(db);
    await retention.markLeft(GUILD);
    const removed = await retention.purgeExpired(
      (guildId) => store.removeForGuild(guildId),
      Date.now() + RETENTION_MS + 1000,
    );

    assert.equal(removed, 1);
    assert.deepEqual(store.listGuildIds(), []);
    assert.equal(store.countSessions(GUILD), 0);
    assert.equal(store.get(GUILD).enabled, false);
  });
});

test('channel names render variables and remove unknown placeholders', () => {
  assert.equal(
    renderVoiceChannelName('Room {counter} - {username} ({displayname}) on {server}', {
      counter: 7,
      username: 'alice',
      displayName: 'Alice',
      serverName: 'Test Server',
    }),
    'Room 7 - alice (Alice) on Test Server',
  );
  assert.equal(
    renderVoiceChannelName('Room {unknown}   {counter}', {
      counter: 4,
    }),
    'Room 4',
  );
  assert.equal(renderVoiceChannelName('', {}), 'Voice Channel 1');
  assert.equal(renderVoiceChannelName('{counter}', { counter: 12 }), '12');
  assert.equal(renderVoiceChannelName('x'.repeat(150), {}).length, 100);
});

test('joining the join-to-create channel creates and moves a member', async () => {
  const hub = channel(HUB, 0);
  hub.name = 'Create Room';
  const guildArg = guild([category(), hub]);
  const voice = fakeVoice({ settings: { triggerChannelId: HUB } });
  const { manager: voiceManager } = manager(guildArg, voice);
  let movedTo = null;
  const member = {
    id: USER,
    displayName: 'Alice',
    guild: guildArg,
    user: { id: USER, username: 'alice', tag: 'alice#0001', bot: false },
    voice: {
      channelId: HUB,
      setChannel: async (nextChannel) => {
        movedTo = nextChannel;
        member.voice.channelId = nextChannel.id;
      },
    },
  };

  const changed = await voiceManager.handleVoiceStateUpdate(
    { channelId: null },
    { channelId: HUB, channel: hub, guild: guildArg, member, id: USER },
  );

  assert.equal(changed, true);
  assert.ok(movedTo);
  assert.equal(movedTo.name, 'Voice Channel 1');
  assert.equal(voice.countSessions(GUILD), 1);
  assert.equal(voice.sessionsForGuild(GUILD)[0].ownerId, USER);
});

test('a disabled voice module reply uses components', async () => {
  const guildArg = guild();
  const voice = fakeVoice({ settings: { enabled: false } });
  const { manager: voiceManager } = manager(guildArg, voice);
  const request = interaction(guildArg);

  const result = await voiceManager.createFromInteraction(request);

  assert.equal(result, null);
  assert.ok((request.replyPayload.flags & MessageFlags.IsComponentsV2) !== 0);
  assert.match(replyText(request.replyPayload), /Voice channels are turned off/);
});

test('a matching voice channel limit blocks creation with an error', async () => {
  const existing = channel(CHANNEL, 2);
  const guildArg = guild([category(), existing]);
  const voice = fakeVoice({
    settings: { maxChannels: 1 },
    sessions: [{ channelId: CHANNEL, guildId: GUILD, ownerId: OTHER_USER, number: 1 }],
  });
  const { manager: voiceManager } = manager(guildArg, voice);
  const request = interaction(guildArg);

  const result = await voiceManager.createFromInteraction(request);

  assert.equal(result, null);
  assert.ok((request.replyPayload.flags & MessageFlags.IsComponentsV2) !== 0);
  assert.ok((request.replyPayload.flags & MessageFlags.Ephemeral) !== 0);
  assert.match(replyText(request.replyPayload), /limit of 1 active channel has been reached/);
  assert.equal(voice.countSessions(GUILD), 1);
});

test('slash command resolves the voice state for an uncached member', async () => {
  const guildArg = guild();
  const voice = fakeVoice();
  const { manager: voiceManager } = manager(guildArg, voice);
  let movedTo = null;
  const cachedMember = {
    id: USER,
    displayName: 'Alice',
    guild: guildArg,
    user: { id: USER, username: 'alice', tag: 'alice#0001', bot: false },
    voice: {
      channelId: 'old-voice',
      setChannel: async (nextChannel) => {
        movedTo = nextChannel;
      },
    },
  };
  guildArg.members = {
    cache: new Map([[USER, cachedMember]]),
    fetch: async () => cachedMember,
  };
  guildArg.voiceStates = { cache: new Map([[USER, { channelId: 'old-voice' }]]) };

  const created = await voiceManager.createFromInteraction(interaction(guildArg, { voice: null }));

  assert.ok(created);
  assert.equal(movedTo, created);
  assert.equal(voice.countSessions(GUILD), 1);
});

test('creating a channel tracks it, uses the counter and moves the creator', async () => {
  const guildArg = guild();
  const voice = fakeVoice();
  const { manager: voiceManager } = manager(guildArg, voice);
  let movedTo = null;
  const request = interaction(guildArg, {
    voice: {
      channelId: 'old-voice',
      setChannel: async (nextChannel) => {
        movedTo = nextChannel;
      },
    },
  });

  const created = await voiceManager.createFromInteraction(request);

  assert.ok(created);
  assert.equal(created.name, 'Voice Channel 1');
  assert.equal(movedTo, created);
  assert.equal(voice.countSessions(GUILD), 1);
  assert.equal(voice.sessionsForGuild(GUILD)[0].ownerId, USER);
  assert.ok((request.replyPayload.flags & MessageFlags.IsComponentsV2) !== 0);
  assert.match(replyText(request.replyPayload), /Your voice channel is ready/);
  assert.match(replyText(request.replyPayload), /30 seconds/);
});

test('a user can only own one temporary channel across both creation paths', async () => {
  const hub = channel(HUB, 0);
  hub.name = 'Create Room';
  const guildArg = guild([category(), hub]);
  const voice = fakeVoice({ settings: { triggerChannelId: HUB } });
  const { manager: voiceManager } = manager(guildArg, voice);

  const created = await voiceManager.createFromInteraction(interaction(guildArg));
  assert.ok(created);
  assert.equal(voice.countSessions(GUILD), 1);

  const secondRequest = interaction(guildArg);
  const second = await voiceManager.createFromInteraction(secondRequest);
  assert.equal(second, null);
  assert.equal(voice.countSessions(GUILD), 1);
  assert.match(replyText(secondRequest.replyPayload), /already have a temporary voice channel/);

  let dm = null;
  const hubMember = {
    id: USER,
    displayName: 'Alice',
    guild: guildArg,
    user: { id: USER, username: 'alice', tag: 'alice#0001', bot: false },
    voice: { channelId: HUB, setChannel: async () => {} },
    send: async (payload) => {
      dm = payload;
    },
  };
  const changed = await voiceManager.handleVoiceStateUpdate(
    { channelId: null },
    { channelId: HUB, channel: hub, guild: guildArg, member: hubMember, id: USER },
  );
  assert.equal(changed, true);
  assert.equal(voice.countSessions(GUILD), 1);
  assert.match(replyText(dm), /already have a temporary voice channel/);

  await voiceManager.handleChannelDelete(created);
  const afterDelete = await voiceManager.createFromInteraction(interaction(guildArg));
  assert.ok(afterDelete);
  assert.equal(voice.countSessions(GUILD), 1);
});

test('an empty new channel is deleted after the grace period', async () => {
  const guildArg = guild();
  const voice = fakeVoice();
  const { manager: voiceManager } = manager(guildArg, voice, { emptyGraceMs: 20 });
  const request = interaction(guildArg, { voice: null });

  const created = await voiceManager.createFromInteraction(request);
  assert.ok(created);
  assert.equal(voice.countSessions(GUILD), 1);

  let deleted = 0;
  created.delete = async () => {
    deleted += 1;
  };
  await new Promise((resolve) => setTimeout(resolve, 60));

  assert.equal(deleted, 1);
  assert.equal(voice.countSessions(GUILD), 0);
});

test('the counter follows active channels and restarts at 1 when none remain', async () => {
  const guildArg = guild();
  const voice = fakeVoice();
  const { manager: voiceManager } = manager(guildArg, voice);

  const first = await voiceManager.createFromInteraction(interaction(guildArg));
  const second = await voiceManager.createFromInteraction(
    interaction(guildArg, {}, { id: OTHER_USER, username: 'bob' }),
  );
  const third = await voiceManager.createFromInteraction(
    interaction(guildArg, {}, { id: THIRD_USER, username: 'carol' }),
  );
  assert.equal(first.name, 'Voice Channel 1');
  assert.equal(second.name, 'Voice Channel 2');
  assert.equal(third.name, 'Voice Channel 3');

  // A gap does not get filled: the highest active number wins.
  await voiceManager.handleChannelDelete(second);
  const fourth = await voiceManager.createFromInteraction(
    interaction(guildArg, {}, { id: FOURTH_USER, username: 'dave' }),
  );
  assert.equal(fourth.name, 'Voice Channel 4');

  await voiceManager.handleChannelDelete(first);
  await voiceManager.handleChannelDelete(third);
  await voiceManager.handleChannelDelete(fourth);
  assert.equal(voice.countSessions(GUILD), 0);
  const afterEmpty = await voiceManager.createFromInteraction(interaction(guildArg));
  assert.equal(afterEmpty.name, 'Voice Channel 1');
});

test('a channel is deleted only after its last member leaves', async () => {
  let deleted = 0;
  const occupied = channel(CHANNEL, 1);
  occupied.delete = async () => {
    deleted += 1;
  };
  const guildArg = guild([category(), occupied]);
  const voice = fakeVoice({
    sessions: [{ channelId: CHANNEL, guildId: GUILD, ownerId: USER, number: 1 }],
  });
  const { manager: voiceManager } = manager(guildArg, voice);

  await voiceManager.handleVoiceStateUpdate(
    { channelId: CHANNEL, channel: occupied },
    { channelId: 'other' },
  );
  assert.equal(deleted, 0);
  assert.equal(voice.countSessions(GUILD), 1);

  const empty = channel(CHANNEL, 0);
  empty.delete = async () => {
    deleted += 1;
  };
  await voiceManager.handleVoiceStateUpdate(
    { channelId: CHANNEL, channel: empty },
    { channelId: null },
  );
  assert.equal(deleted, 1);
  assert.equal(voice.countSessions(GUILD), 0);
});

test('a stale member cache does not delay deleting the last voice member', async () => {
  let deleted = 0;
  const stale = channel(CHANNEL, 1);
  stale.delete = async () => {
    deleted += 1;
  };
  const guildArg = guild([category(), stale]);
  guildArg.voiceStates = { cache: new Map() };
  const voice = fakeVoice({
    sessions: [{ channelId: CHANNEL, guildId: GUILD, ownerId: USER, number: 1 }],
  });
  const { manager: voiceManager } = manager(guildArg, voice);

  const changed = await voiceManager.handleVoiceStateUpdate(
    { channelId: CHANNEL, channel: stale, guild: guildArg, id: USER },
    { channelId: null, guild: guildArg },
  );

  assert.equal(changed, true);
  assert.equal(deleted, 1);
  assert.equal(voice.countSessions(GUILD), 0);
});

test('deleting a tracked channel removes its session', async () => {
  const guildArg = guild();
  const voice = fakeVoice({
    sessions: [{ channelId: CHANNEL, guildId: GUILD, ownerId: USER, number: 1 }],
  });
  const { manager: voiceManager } = manager(guildArg, voice);

  assert.equal(await voiceManager.handleChannelDelete({ id: CHANNEL }), true);
  assert.equal(voice.countSessions(GUILD), 0);
});

test('the voice command is guild-only and public', async () => {
  const { default: command } = await import('../src/commands/voice.js');
  assert.equal(command.data.name, 'voice');
  assert.ok(command.data.toJSON().contexts?.includes(InteractionContextType.Guild));
});
