import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { once } from 'node:events';
import test from 'node:test';
import { ChannelType, PermissionsBitField } from 'discord.js';
import { createApiServer } from '../src/api.js';
import { DEFAULT_VOICE_NAME_TEMPLATE } from '../src/lib/voiceChannels/index.js';

const SECRET = 'test-session-secret';
const GUILD_ID = '1';
const CATEGORY_ID = '222222222222222222';
const HUB_ID = '666666666666666666';

function sessionToken(guilds) {
  const payload = {
    sub: 'user-1',
    username: 'admin',
    guilds,
    exp: Math.floor(Date.now() / 1000) + 60,
  };
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signature = createHmac('sha256', SECRET).update(`v1.${encoded}`).digest('base64url');
  return `v1.${encoded}.${signature}`;
}

async function withServer(run) {
  let state = {
    guildId: GUILD_ID,
    enabled: false,
    categoryId: '',
    triggerChannelId: '',
    nameTemplate: DEFAULT_VOICE_NAME_TEMPLATE,
    maxChannels: 0,
    counter: 0,
    updatedAt: null,
  };
  let sessions = [];
  const category = { id: CATEGORY_ID, name: 'Voice', type: ChannelType.GuildCategory };
  const hub = { id: HUB_ID, name: 'Create Room', type: ChannelType.GuildVoice };
  let lastChannelOptions = null;
  const guild = {
    id: GUILD_ID,
    name: 'One',
    channels: {
      cache: new Map([
        [CATEGORY_ID, category],
        [HUB_ID, hub],
      ]),
      create: async (options) => {
        lastChannelOptions = options;
        const created = {
          id: '777777777777777777',
          name: options.name,
          type: options.type,
        };
        guild.channels.cache.set(created.id, created);
        return created;
      },
    },
    members: {
      me: {
        permissions: new PermissionsBitField([
          PermissionsBitField.Flags.ManageChannels,
          PermissionsBitField.Flags.MoveMembers,
        ]),
      },
    },
  };
  const context = {
    client: {
      isReady: () => true,
      guilds: { cache: new Map([[GUILD_ID, guild]]) },
      application: null,
      user: { id: 'bot' },
      channels: { fetch: async () => null },
    },
    config: {
      owners: [],
      dashboard: { token: '', sessionSecret: SECRET, dir: '' },
    },
    voiceChannels: {
      get: () => ({ ...state }),
      update: async (_guildId, input) => {
        state = { ...state, ...input, updatedAt: new Date().toISOString() };
        return { ...state };
      },
      getSession: () => null,
      countSessions: () => sessions.length,
    },
    voiceChannelManager: {
      activeCount: () => sessions.length,
    },
    version: 'test',
  };

  const server = createApiServer(context);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  try {
    await run(
      `http://127.0.0.1:${port}`,
      () => state,
      (value) => {
        sessions = value;
      },
      () => lastChannelOptions,
    );
  } finally {
    server.close();
    await once(server, 'close');
  }
}

async function request(base, token, path, options = {}) {
  return fetch(`${base}${path}`, {
    ...options,
    headers: {
      ...(options.headers || {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
  });
}

test('voice channel settings require a session and the matching guild', async () => {
  await withServer(async (base) => {
    const anonymous = await request(base, null, '/api/guilds/1/voice-channels');
    assert.equal(anonymous.status, 401);

    const foreign = await request(base, sessionToken(['2']), '/api/guilds/1/voice-channels');
    assert.equal(foreign.status, 403);
  });
});

test('voice channel settings expose capabilities and count active channels', async () => {
  await withServer(async (base, _getState, setSessions) => {
    setSessions([{ channelId: '333' }]);
    const response = await request(base, sessionToken(['1']), '/api/guilds/1/voice-channels');
    assert.equal(response.status, 200);
    const payload = (await response.json()).voiceChannels;
    assert.equal(payload.enabled, false);
    assert.equal(payload.categoryId, '');
    assert.equal(payload.triggerChannelId, '');
    assert.equal(payload.nameTemplate, DEFAULT_VOICE_NAME_TEMPLATE);
    assert.equal(payload.activeCount, 1);
    assert.deepEqual(payload.hubChannels, [{ id: HUB_ID, name: 'Create Room', category: null }]);
    assert.deepEqual(payload.capabilities, {
      manageChannels: true,
      moveMembers: true,
    });
  });
});

test('saving voice channel settings keeps the category, template and limit', async () => {
  await withServer(async (base, getState) => {
    const response = await request(base, sessionToken(['1']), '/api/guilds/1/voice-channels', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        enabled: true,
        categoryId: CATEGORY_ID,
        triggerChannelId: HUB_ID,
        nameTemplate: 'Room {counter} for {username}',
        maxChannels: 10,
      }),
    });

    assert.equal(response.status, 200);
    const payload = (await response.json()).voiceChannels;
    assert.equal(payload.enabled, true);
    assert.equal(payload.categoryId, CATEGORY_ID);
    assert.equal(payload.triggerChannelId, HUB_ID);
    assert.equal(payload.nameTemplate, 'Room {counter} for {username}');
    assert.equal(payload.maxChannels, 10);
    assert.equal(getState().enabled, true);
    assert.equal(getState().categoryId, CATEGORY_ID);
    assert.equal(getState().triggerChannelId, HUB_ID);
  });
});

test('quick setup creates a voice channel for join-to-create', async () => {
  await withServer(async (base, _getState, _setSessions, getChannelOptions) => {
    const response = await request(base, sessionToken(['1']), '/api/guilds/1/channels', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Join to Create',
        type: 'voice',
        categoryId: CATEGORY_ID,
      }),
    });

    assert.equal(response.status, 200);
    assert.equal((await response.json()).channel.name, 'Join to Create');
    const options = getChannelOptions();
    assert.equal(options.name, 'Join to Create');
    assert.equal(options.type, ChannelType.GuildVoice);
    assert.equal(options.parent, CATEGORY_ID);
  });
});

test('voice channel settings reject missing categories and invalid limits', async () => {
  await withServer(async (base) => {
    const token = sessionToken(['1']);
    const missingCategory = await request(base, token, '/api/guilds/1/voice-channels', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true }),
    });
    assert.equal(missingCategory.status, 400);
    assert.match((await missingCategory.json()).error, /Pick a category/);

    const invalidLimit = await request(base, token, '/api/guilds/1/voice-channels', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ maxChannels: 100 }),
    });
    assert.equal(invalidLimit.status, 400);
    assert.match((await invalidLimit.json()).error, /maxChannels/);

    const invalidCategory = await request(base, token, '/api/guilds/1/voice-channels', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ categoryId: '999999999999999999' }),
    });
    assert.equal(invalidCategory.status, 400);
    assert.match((await invalidCategory.json()).error, /existing category/);

    const invalidHub = await request(base, token, '/api/guilds/1/voice-channels', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ triggerChannelId: CATEGORY_ID }),
    });
    assert.equal(invalidHub.status, 400);
    assert.match((await invalidHub.json()).error, /existing voice channel/);
  });
});
