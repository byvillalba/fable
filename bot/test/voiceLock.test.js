import assert from 'node:assert/strict';
import test from 'node:test';
import { VoiceChannelManager } from '../src/lib/voiceChannels/manager.js';

const GUILD_ID = '111111111111111111';
const OWNER_ID = '222222222222222222';
const GUEST_ID = '333333333333333333';
const CHANNEL_ID = '444444444444444444';

/** A store with one tracked channel. */
function fakeVoice({ ownerId = OWNER_ID, locked = false, autoLocked = false, userLimit = 0 } = {}) {
  const sessions = new Map([
    [
      CHANNEL_ID,
      { channelId: CHANNEL_ID, guildId: GUILD_ID, ownerId, number: 1, locked, autoLocked, userLimit },
    ],
  ]);
  return {
    sessions,
    get: () => ({ enabled: true }),
    getSession: (id) => (sessions.has(id) ? { ...sessions.get(id) } : null),
    updateSession: (id, patch) => {
      if (!sessions.has(id)) return null;
      sessions.set(id, { ...sessions.get(id), ...patch });
      return { ...sessions.get(id) };
    },
    sessionsForGuild: () => [...sessions.values()],
    countSessions: () => sessions.size,
  };
}

function fakeChannel() {
  const channel = {
    id: CHANNEL_ID,
    guildId: GUILD_ID,
    type: 2,
    edits: [],
    limit: null,
    permissionOverwrites: {
      edit: async (role, overwrite, options) => {
        channel.edits.push({ role, overwrite, options });
      },
    },
    setUserLimit: async (value) => {
      channel.limit = value;
      return channel;
    },
    delete: async () => {},
  };
  return channel;
}

/** A guild with a voice state per user id. */
function guildWith(channel, states) {
  const cache = new Map(Object.entries(states).map(([id, channelId]) => [id, { id, channelId }]));
  return {
    id: GUILD_ID,
    roles: { everyone: { id: GUILD_ID } },
    channels: { cache: new Map([[channel.id, channel]]) },
    voiceStates: { cache },
    members: { cache: new Map() },
  };
}

function interactionFor(guild) {
  const replies = [];
  return {
    guild,
    user: { id: OWNER_ID },
    replies,
    reply: async (payload) => {
      replies.push(payload);
      return payload;
    },
    replied: false,
    deferred: false,
  };
}

/** The text of one reply, whatever shape the panel helper used. */
function replyText(payload) {
  return JSON.stringify(payload);
}

function managerWith(voice) {
  return new VoiceChannelManager({
    client: { channels: { cache: new Map(), fetch: async () => null } },
    voice,
  });
}

test('lock denies Connect to everyone and marks the channel locked', async () => {
  const channel = fakeChannel();
  const voice = fakeVoice();
  const manager = managerWith(voice);
  const interaction = interactionFor(guildWith(channel, { [OWNER_ID]: CHANNEL_ID }));

  await manager.setLockFromInteraction(interaction, true);

  assert.equal(channel.edits.length, 1);
  assert.equal(channel.edits[0].overwrite.Connect, false);
  const session = voice.getSession(CHANNEL_ID);
  assert.equal(session.locked, true);
  assert.equal(session.autoLocked, false);
  assert.match(replyText(interaction.replies[0]), /locked/);
});

test('unlock clears the deny again', async () => {
  const channel = fakeChannel();
  const voice = fakeVoice({ locked: true });
  const manager = managerWith(voice);
  const interaction = interactionFor(guildWith(channel, { [OWNER_ID]: CHANNEL_ID }));

  await manager.setLockFromInteraction(interaction, false);

  assert.equal(channel.edits[0].overwrite.Connect, null);
  assert.equal(voice.getSession(CHANNEL_ID).locked, false);
});

test('only the owner of the channel may change it', async () => {
  const channel = fakeChannel();
  const voice = fakeVoice({ ownerId: GUEST_ID });
  const manager = managerWith(voice);
  const interaction = interactionFor(guildWith(channel, { [OWNER_ID]: CHANNEL_ID }));

  await manager.setLockFromInteraction(interaction, true);

  assert.equal(channel.edits.length, 0);
  assert.match(replyText(interaction.replies[0]), /Only the owner/);
});

test('a member outside a temporary channel gets a notice', async () => {
  const channel = fakeChannel();
  const voice = fakeVoice();
  const manager = managerWith(voice);
  const interaction = interactionFor(guildWith(channel, { [OWNER_ID]: null }));

  await manager.setLockFromInteraction(interaction, true);

  assert.equal(channel.edits.length, 0);
  assert.match(replyText(interaction.replies[0]), /Join your own temporary voice channel/);
});

test('the limit is saved and a full channel locks itself', async () => {
  const channel = fakeChannel();
  const voice = fakeVoice();
  const manager = managerWith(voice);
  const guild = guildWith(channel, { [OWNER_ID]: CHANNEL_ID, [GUEST_ID]: CHANNEL_ID });
  const interaction = interactionFor(guild);

  await manager.setLimitFromInteraction(interaction, 2);

  assert.equal(channel.limit, 2);
  const session = voice.getSession(CHANNEL_ID);
  assert.equal(session.userLimit, 2);
  assert.equal(session.locked, true);
  assert.equal(session.autoLocked, true);
});

test('the channel opens again after a member leaves', async () => {
  const channel = fakeChannel();
  const voice = fakeVoice({ locked: true, autoLocked: true, userLimit: 2 });
  const manager = managerWith(voice);
  const guild = guildWith(channel, { [OWNER_ID]: CHANNEL_ID });

  const changed = await manager.handleVoiceStateUpdate(
    { id: GUEST_ID, channelId: CHANNEL_ID, channel, guild },
    { id: GUEST_ID, channelId: null, guild },
  );

  assert.equal(changed, true);
  assert.equal(voice.getSession(CHANNEL_ID).locked, false);
});

test('a manual lock survives a member leaving', async () => {
  const channel = fakeChannel();
  const voice = fakeVoice({ locked: true, autoLocked: false, userLimit: 2 });
  const manager = managerWith(voice);
  const guild = guildWith(channel, { [OWNER_ID]: CHANNEL_ID });

  await manager.handleVoiceStateUpdate(
    { id: GUEST_ID, channelId: CHANNEL_ID, channel, guild },
    { id: GUEST_ID, channelId: null, guild },
  );

  assert.equal(voice.getSession(CHANNEL_ID).locked, true);
  assert.equal(channel.edits.length, 0);
});
