import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { once } from 'node:events';
import test from 'node:test';
import { createApiServer } from '../src/api.js';

const SECRET = 'test-session-secret';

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
  const guild = {
    id: '1',
    name: 'One',
    members: { me: { permissions: { has: () => true } } },
  };
  let config = {
    guildId: '1',
    enabled: false,
    channelId: '',
    mode: null,
    message: '',
    embed: null,
    buttons: [],
    select: null,
    nodes: [],
    trackingEnabled: true,
    retentionDays: 30,
    leaderboardPeriod: 'off',
  };
  let inviteCount = 4;
  const context = {
    client: {
      isReady: () => true,
      guilds: { cache: new Map([['1', guild]]) },
      application: null,
      user: { id: 'bot' },
    },
    config: {
      owners: [],
      dashboard: { token: '', sessionSecret: SECRET, dir: '' },
    },
    invites: {
      get: () => ({ ...config }),
      update: async (guildId, input) => {
        config = { ...config, ...input, guildId };
        return { ...config };
      },
    },
    inviteStats: {
      prune: () => 0,
      count: () => inviteCount,
      leaderboard: () => [],
      clear: () => {
        const deleted = inviteCount;
        inviteCount = 0;
        return deleted;
      },
    },
    inviteTracker: { refresh: async () => null },
    version: 'test',
  };

  const server = createApiServer(context);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  try {
    await run(`http://127.0.0.1:${port}`, () => config);
  } finally {
    server.close();
    await once(server, 'close');
  }
}

async function request(base, token, path, options = {}) {
  const headers = token ? { Authorization: `Bearer ${token}` } : {};
  return fetch(`${base}${path}`, {
    ...options,
    headers: { ...(options.headers || {}), ...headers },
  });
}

test('invite stats expose the stored count and require guild access', async () => {
  await withServer(async (base) => {
    const path = '/api/guilds/1/invites/stats';

    const anonymous = await request(base, null, path);
    assert.equal(anonymous.status, 401);

    const foreign = await request(base, sessionToken(['2']), path);
    assert.equal(foreign.status, 403);

    const own = await request(base, sessionToken(['1']), path);
    assert.equal(own.status, 200);
    assert.deepEqual(await own.json(), { inviteCount: 4 });
  });
});

test('invite counting can only be switched off after deleting all records', async () => {
  await withServer(async (base, getConfig) => {
    const token = sessionToken(['1']);
    const save = (body) =>
      request(base, token, '/api/guilds/1/invites', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });

    const blocked = await save({ trackingEnabled: false });
    assert.equal(blocked.status, 409);
    assert.match((await blocked.json()).error, /Delete all invite records/);
    assert.equal(getConfig().trackingEnabled, true);

    const unconfirmed = await request(base, token, '/api/guilds/1/invites/stats', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirm: 'delete' }),
    });
    assert.equal(unconfirmed.status, 400);

    const cleared = await request(base, token, '/api/guilds/1/invites/stats', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirm: 'DELETE ALL' }),
    });
    assert.equal(cleared.status, 200);
    assert.deepEqual(await cleared.json(), { deleted: 4 });

    const stats = await request(base, token, '/api/guilds/1/invites/stats');
    assert.deepEqual(await stats.json(), { inviteCount: 0 });

    const leaderboardEnabled = await save({ leaderboardPeriod: 'all' });
    assert.equal(leaderboardEnabled.status, 200);
    assert.equal((await leaderboardEnabled.json()).invites.leaderboardPeriod, 'all');

    const disabled = await save({ trackingEnabled: false, leaderboardPeriod: 'all' });
    assert.equal(disabled.status, 200);
    const disabledInvites = (await disabled.json()).invites;
    assert.equal(disabledInvites.trackingEnabled, false);
    assert.equal(disabledInvites.leaderboardPeriod, 'off');
    assert.equal(getConfig().trackingEnabled, false);
    assert.equal(getConfig().leaderboardPeriod, 'off');

    const leaderboard = await request(
      base,
      token,
      '/api/guilds/1/invites/leaderboard?period=all',
    );
    assert.equal(leaderboard.status, 200);
    assert.deepEqual(await leaderboard.json(), { period: 'off', leaderboard: [] });
  });
});
