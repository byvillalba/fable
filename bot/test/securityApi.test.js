import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { once } from 'node:events';
import test from 'node:test';
import { PermissionsBitField } from 'discord.js';
import { createApiServer } from '../src/api.js';

const SECRET = 'test-session-secret';
const GUILD_ID = '1';
const CHANNEL_ID = '222222222222222222';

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
  const botPermissions = new PermissionsBitField([
    PermissionsBitField.Flags.ViewChannel,
    PermissionsBitField.Flags.SendMessages,
    PermissionsBitField.Flags.ReadMessageHistory,
    PermissionsBitField.Flags.KickMembers,
  ]);
  let state = {
    guildId: GUILD_ID,
    enabled: false,
    candyEnabled: false,
    candyChannelId: '',
    candyMessageId: '',
    spamAction: 'timeout',
    checks: {
      newAccount: true,
      firstMessageImages: true,
      duplicateMessages: true,
    },
    softbanCount: 0,
    updatedAt: null,
  };
  const channel = {
    id: CHANNEL_ID,
    guildId: GUILD_ID,
    isTextBased: () => true,
    permissionsFor: () => botPermissions,
    messages: { fetch: async () => null },
    send: async () => ({ id: '999' }),
  };
  const guild = {
    id: GUILD_ID,
    name: 'One',
    members: {
      me: {
        permissions: new PermissionsBitField([
          PermissionsBitField.Flags.BanMembers,
          PermissionsBitField.Flags.KickMembers,
          PermissionsBitField.Flags.ModerateMembers,
        ]),
      },
    },
  };
  let synced = null;
  const context = {
    client: {
      isReady: () => true,
      guilds: { cache: new Map([[GUILD_ID, guild]]) },
      application: null,
      user: { id: 'bot' },
      channels: { fetch: async (id) => (id === CHANNEL_ID ? channel : null) },
    },
    config: {
      owners: [],
      dashboard: { token: '', sessionSecret: SECRET, dir: '' },
    },
    security: {
      get: () => ({ ...state }),
      update: async (_guildId, input) => {
        state = {
          ...state,
          ...input,
          candyMessageId:
            input.candyChannelId !== undefined && input.candyChannelId !== state.candyChannelId
              ? ''
              : state.candyMessageId,
          updatedAt: new Date().toISOString(),
        };
        return { ...state };
      },
    },
    securityEnforcer: {
      syncCandyPanel: async (guildArg, previous) => {
        synced = { guild: guildArg.id, previous: { ...previous } };
        return { ok: true, message: '' };
      },
    },
    version: 'test',
  };

  const server = createApiServer(context);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  try {
    await run(`http://127.0.0.1:${port}`, () => state, () => synced);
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

test('security settings require a session and the matching guild', async () => {
  await withServer(async (base) => {
    const anonymous = await request(base, null, '/api/guilds/1/security');
    assert.equal(anonymous.status, 401);

    const foreign = await request(base, sessionToken(['2']), '/api/guilds/1/security');
    assert.equal(foreign.status, 403);
  });
});

test('security settings expose the bot capabilities and save the trap channel', async () => {
  await withServer(async (base, getState, getSynced) => {
    const token = sessionToken(['1']);
    const initial = await request(base, token, '/api/guilds/1/security');
    assert.equal(initial.status, 200);
    const initialPayload = (await initial.json()).security;
    assert.equal(initialPayload.candyEnabled, false);
    assert.deepEqual(initialPayload.capabilities, {
      banMembers: true,
      kickMembers: true,
      moderateMembers: true,
    });

    const saved = await request(base, token, '/api/guilds/1/security', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        enabled: true,
        candyEnabled: true,
        candyChannelId: CHANNEL_ID,
        spamAction: 'kick',
        checks: {
          newAccount: false,
          firstMessageImages: true,
          duplicateMessages: false,
        },
      }),
    });
    assert.equal(saved.status, 200);
    const payload = await saved.json();
    assert.equal(payload.security.candyEnabled, true);
    assert.equal(payload.security.candyChannelId, CHANNEL_ID);
    assert.equal(payload.security.enabled, true);
    assert.equal(payload.security.spamAction, 'kick');
    assert.deepEqual(payload.security.checks, {
      newAccount: false,
      firstMessageImages: true,
      duplicateMessages: false,
    });
    assert.equal(payload.warning, null);
    assert.equal(getState().candyChannelId, CHANNEL_ID);
    assert.equal(getState().spamAction, 'kick');
    assert.equal(getSynced().guild, GUILD_ID);
    assert.equal(getSynced().previous.candyEnabled, false);
  });
});

test('invalid spam actions and check values are rejected', async () => {
  await withServer(async (base) => {
    const token = sessionToken(['1']);
    const invalidAction = await request(base, token, '/api/guilds/1/security', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ spamAction: 'warn' }),
    });
    assert.equal(invalidAction.status, 400);
    assert.match((await invalidAction.json()).error, /spamAction/);

    const invalidCheck = await request(base, token, '/api/guilds/1/security', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ checks: { newAccount: 'yes' } }),
    });
    assert.equal(invalidCheck.status, 400);
    assert.match((await invalidCheck.json()).error, /checks\.newAccount/);
  });
});

test('enabling the trap channel without a channel is rejected', async () => {
  await withServer(async (base) => {
    const response = await request(base, sessionToken(['1']), '/api/guilds/1/security', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ candyEnabled: true }),
    });
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, /Pick a channel/);
  });
});
