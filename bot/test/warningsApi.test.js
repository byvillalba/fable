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
  const guilds = new Map([
    ['1', { id: '1', name: 'One' }],
    ['2', { id: '2', name: 'Two' }],
  ]);
  const context = {
    client: {
      isReady: () => true,
      guilds: { cache: guilds },
      application: null,
      user: { id: 'bot' },
    },
    config: {
      owners: [],
      dashboard: { token: '', sessionSecret: SECRET, dir: '' },
    },
    moderation: {
      stateFor: () => ({
        enabled: true,
        warningsEnabled: true,
        warningRetentionDays: 30,
      }),
    },
    warnings: {
      counts: (guildId) => [
        {
          userId: guildId === '1' ? 'member-one' : 'member-two',
          name: guildId === '1' ? 'Member One' : 'Member Two',
          count: guildId === '1' ? 2 : 1,
        },
      ],
    },
    version: 'test',
  };
  const server = createApiServer(context);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  try {
    await run(`http://127.0.0.1:${port}`);
  } finally {
    server.close();
    await once(server, 'close');
  }
}

async function getWarnings(base, token, guildId = '1') {
  const headers = token ? { Authorization: `Bearer ${token}` } : {};
  return fetch(`${base}/api/guilds/${guildId}/moderation/warnings`, { headers });
}

test('warning counts require a session and are scoped to the session guild', async () => {
  await withServer(async (base) => {
    const anonymous = await getWarnings(base);
    assert.equal(anonymous.status, 401);

    const foreign = await getWarnings(base, sessionToken(['2']), '1');
    assert.equal(foreign.status, 403);

    const own = await getWarnings(base, sessionToken(['1']));
    assert.equal(own.status, 200);
    assert.deepEqual(await own.json(), {
      warnings: [{ userId: 'member-one', name: 'Member One', count: 2 }],
    });

    const other = await getWarnings(base, sessionToken(['2']), '2');
    assert.equal(other.status, 200);
    assert.deepEqual(await other.json(), {
      warnings: [{ userId: 'member-two', name: 'Member Two', count: 1 }],
    });
  });
});
