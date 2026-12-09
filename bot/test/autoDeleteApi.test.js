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
const CLEAN_CHANNEL_ID = '333333333333333333';
const VOICE_CHANNEL_ID = '444444444444444444';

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
    updatedAt: null,
  };
  let allowManageMessages = true;

  const permissions = {
    has: (flag) => allowManageMessages && flag === PermissionsBitField.Flags.ManageMessages,
  };
  const cleanChannel = {
    id: CLEAN_CHANNEL_ID,
    name: 'clean',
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
        [CLEAN_CHANNEL_ID, cleanChannel],
        [VOICE_CHANNEL_ID, voiceChannel],
      ]),
    },
    members: {
      cache: new Map(),
      me: { id: 'bot', permissions },
      // The session resolves the member; it never has Manage Server here.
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
    autoDelete: {
      get: () => ({ ...state }),
      update: async (_guildId, input) => {
        state = { ...state, ...input, updatedAt: new Date().toISOString() };
        return { ...state };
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
      denyManageMessages: () => {
        allowManageMessages = false;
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

test('auto delete settings need a session and the matching server', async () => {
  await withServer(async (base) => {
    assert.equal((await call(base, '/api/guilds/1/auto-delete')).status, 401);

    const foreign = await call(base, '/api/guilds/1/auto-delete', {
      token: sessionToken([FOREIGN_GUILD_ID]),
    });
    assert.equal(foreign.status, 403);
  });
});

test('auto delete settings expose the channel and the permission', async () => {
  await withServer(async (base) => {
    const response = await call(base, '/api/guilds/1/auto-delete', { token: sessionToken(['1']) });
    assert.equal(response.status, 200);

    const payload = (await response.json()).autoDelete;
    assert.equal(payload.guildId, GUILD_ID);
    assert.equal(payload.enabled, false);
    assert.equal(payload.channelId, '');
    assert.deepEqual(payload.capabilities, { manageMessages: true });
  });
});

test('saving auto delete keeps the channel and the switch', async () => {
  await withServer(async (base, { getState }) => {
    const response = await call(base, '/api/guilds/1/auto-delete', {
      token: sessionToken(['1']),
      method: 'POST',
      body: { enabled: true, channelId: CLEAN_CHANNEL_ID },
    });

    assert.equal(response.status, 200);
    const payload = (await response.json()).autoDelete;
    assert.equal(payload.enabled, true);
    assert.equal(payload.channelId, CLEAN_CHANNEL_ID);
    assert.equal(payload.capabilities.manageMessages, true);
    assert.equal(getState().enabled, true);
    assert.equal(getState().channelId, CLEAN_CHANNEL_ID);
  });
});

test('auto delete rejects a channel that is not a text channel', async () => {
  await withServer(async (base, { getState }) => {
    const response = await call(base, '/api/guilds/1/auto-delete', {
      token: sessionToken(['1']),
      method: 'POST',
      body: { enabled: true, channelId: VOICE_CHANNEL_ID },
    });

    assert.equal(response.status, 400);
    assert.match((await response.json()).error, /existing text channel/);
    assert.equal(getState().enabled, false);
  });
});

test('auto delete needs a channel before it can be enabled', async () => {
  await withServer(async (base) => {
    const response = await call(base, '/api/guilds/1/auto-delete', {
      token: sessionToken(['1']),
      method: 'POST',
      body: { enabled: true },
    });

    assert.equal(response.status, 400);
    assert.match((await response.json()).error, /Pick a channel/);
  });
});

test('auto delete rejects a channel where Fable cannot delete messages', async () => {
  await withServer(
    async (base, { denyManageMessages }) => {
      denyManageMessages();
      const response = await call(base, '/api/guilds/1/auto-delete', {
        token: sessionToken(['1']),
        method: 'POST',
        body: { enabled: true, channelId: CLEAN_CHANNEL_ID },
      });

      assert.equal(response.status, 400);
      assert.match((await response.json()).error, /Manage Messages/);
    },
  );
});

test('a member with another dashboard area cannot open auto delete', async () => {
  await withServer(
    async (base) => {
      const response = await call(base, '/api/guilds/1/auto-delete', { token: sessionToken([]) });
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
