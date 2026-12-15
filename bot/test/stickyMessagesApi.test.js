import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { once } from 'node:events';
import test from 'node:test';
import { ChannelType, PermissionsBitField } from 'discord.js';
import { createApiServer } from '../src/api.js';

const SECRET = 'test-session-secret';
const GUILD_ID = '1';
const FOREIGN_GUILD_ID = '2';
const MEMBER_ID = '111111111111111111';
const CHANNEL_ID = '333333333333333333';
const VOICE_CHANNEL_ID = '444444444444444444';
const PART = { mode: 'embed', content: 'Read the rules', embed: null, buttons: [], select: null };

function sessionToken(guilds, sub = MEMBER_ID) {
  const payload = { sub, username: 'tester', guilds, exp: Math.floor(Date.now() / 1000) + 60 };
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signature = createHmac('sha256', SECRET).update(`v1.${encoded}`).digest('base64url');
  return `v1.${encoded}.${signature}`;
}

async function withServer(run, { access = { restricted: false, roles: [], users: [] } } = {}) {
  let state = {
    guildId: GUILD_ID,
    enabled: false,
    channelId: '',
    messageId: '',
    part: null,
    updatedAt: null,
  };
  let allowed = true;
  let settingsChange = null;

  const permissions = {
    has: (flag) =>
      allowed &&
      [
        PermissionsBitField.Flags.ViewChannel,
        PermissionsBitField.Flags.SendMessages,
        PermissionsBitField.Flags.ManageMessages,
      ].includes(flag),
  };
  const channel = {
    id: CHANNEL_ID,
    name: 'rules',
    type: ChannelType.GuildText,
    permissionsFor: () => permissions,
  };
  const voiceChannel = {
    id: VOICE_CHANNEL_ID,
    name: 'Voice',
    type: ChannelType.GuildVoice,
    permissionsFor: () => permissions,
  };
  const guild = {
    id: GUILD_ID,
    name: 'One',
    ownerId: '999999999999999999',
    channels: {
      cache: new Map([
        [CHANNEL_ID, channel],
        [VOICE_CHANNEL_ID, voiceChannel],
      ]),
    },
    members: {
      cache: new Map(),
      me: { id: 'bot', permissions },
      fetch: async () => ({ id: MEMBER_ID, roles: { cache: new Map() }, permissions }),
    },
  };

  const context = {
    client: {
      isReady: () => true,
      guilds: { cache: new Map([[GUILD_ID, guild]]) },
      application: null,
      user: { id: 'bot' },
    },
    config: { owners: [], dashboard: { token: '', sessionSecret: SECRET, dir: '' } },
    settings: {
      get: (id) => ({ guildId: id, access }),
      listGuildIds: () => [GUILD_ID],
    },
    actions: { list: () => [], get: () => null },
    roleMenus: { get: () => null },
    stickyMessages: {
      get: () => ({ ...state }),
      update: async (_guildId, input) => {
        state = { ...state, ...input, updatedAt: new Date().toISOString() };
        return { ...state };
      },
    },
    stickyMessageManager: {
      handleSettingsChange: async (previous, next) => {
        settingsChange = { previous, next };
      },
    },
    version: 'test',
  };

  const server = createApiServer(context);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  try {
    await run(`http://127.0.0.1:${port}`, {
      getState: () => state,
      getSettingsChange: () => settingsChange,
      denyPermissions: () => {
        allowed = false;
      },
    });
  } finally {
    server.close();
    await once(server, 'close');
  }
}

function call(base, path, { token, method = 'GET', body } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  return fetch(`${base}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

test('sticky settings need a session and the matching server', async () => {
  await withServer(async (base) => {
    assert.equal((await call(base, '/api/guilds/1/sticky-messages')).status, 401);

    const foreign = await call(base, '/api/guilds/1/sticky-messages', {
      token: sessionToken([FOREIGN_GUILD_ID]),
    });
    assert.equal(foreign.status, 403);
  });
});

test('sticky settings expose the channel, the message and the permissions', async () => {
  await withServer(async (base) => {
    const response = await call(base, '/api/guilds/1/sticky-messages', {
      token: sessionToken(['1']),
    });
    assert.equal(response.status, 200);

    const payload = (await response.json()).stickyMessages;
    assert.equal(payload.guildId, GUILD_ID);
    assert.equal(payload.enabled, false);
    assert.equal(payload.channelId, '');
    assert.equal(payload.messageId, '');
    assert.equal(payload.part, null);
    assert.deepEqual(payload.capabilities, { sendMessages: true, manageMessages: true });
  });
});

test('saving sticky settings keeps the channel, switch and message', async () => {
  await withServer(async (base, { getState, getSettingsChange }) => {
    const response = await call(base, '/api/guilds/1/sticky-messages', {
      token: sessionToken(['1']),
      method: 'POST',
      body: { enabled: true, channelId: CHANNEL_ID, part: PART },
    });

    assert.equal(response.status, 200);
    const payload = (await response.json()).stickyMessages;
    assert.equal(payload.enabled, true);
    assert.equal(payload.channelId, CHANNEL_ID);
    assert.deepEqual(payload.part, PART);

    const state = getState();
    assert.equal(state.enabled, true);
    assert.equal(state.channelId, CHANNEL_ID);
    assert.deepEqual(state.part, PART);
    assert.equal(getSettingsChange().next.channelId, CHANNEL_ID);
  });
});

test('sticky messages reject a channel that is not a text channel', async () => {
  await withServer(async (base, { getState }) => {
    const response = await call(base, '/api/guilds/1/sticky-messages', {
      token: sessionToken(['1']),
      method: 'POST',
      body: { enabled: true, channelId: VOICE_CHANNEL_ID, part: PART },
    });

    assert.equal(response.status, 400);
    assert.match((await response.json()).error, /existing text channel/);
    assert.equal(getState().channelId, '');
  });
});

test('sticky messages need a channel and a message before they can be enabled', async () => {
  await withServer(async (base) => {
    const noChannel = await call(base, '/api/guilds/1/sticky-messages', {
      token: sessionToken(['1']),
      method: 'POST',
      body: { enabled: true, part: PART },
    });
    assert.equal(noChannel.status, 400);
    assert.match((await noChannel.json()).error, /Pick a channel/);

    const noMessage = await call(base, '/api/guilds/1/sticky-messages', {
      token: sessionToken(['1']),
      method: 'POST',
      body: { enabled: true, channelId: CHANNEL_ID },
    });
    assert.equal(noMessage.status, 400);
    assert.match((await noMessage.json()).error, /Create a message/);
  });
});

test('an empty part is rejected before it is stored', async () => {
  await withServer(async (base) => {
    const response = await call(base, '/api/guilds/1/sticky-messages', {
      token: sessionToken(['1']),
      method: 'POST',
      body: { channelId: CHANNEL_ID, part: { mode: 'embed', content: '  ', embed: null } },
    });

    assert.equal(response.status, 400);
    assert.match((await response.json()).error, /Create a message/);
  });
});

test('sticky messages reject a channel where Fable cannot post or delete', async () => {
  await withServer(async (base, { denyPermissions }) => {
    denyPermissions();
    const response = await call(base, '/api/guilds/1/sticky-messages', {
      token: sessionToken(['1']),
      method: 'POST',
      body: { enabled: true, channelId: CHANNEL_ID, part: PART },
    });

    assert.equal(response.status, 400);
    assert.match((await response.json()).error, /Manage Messages/);
  });
});

test('a member with another dashboard area cannot open sticky messages', async () => {
  await withServer(
    async (base) => {
      const response = await call(base, '/api/guilds/1/sticky-messages', {
        token: sessionToken([]),
      });
      assert.equal(response.status, 403);
    },
    {
      access: {
        restricted: true,
        roles: [],
        users: [{ userId: MEMBER_ID, modules: ['welcome'] }],
      },
    },
  );
});
