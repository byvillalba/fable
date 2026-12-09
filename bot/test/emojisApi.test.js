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
  const emojis = new Map([
    ['e2', { id: 'e2', name: 'zepp', animated: false }],
    ['e1', { id: 'e1', name: 'Animated', animated: true }],
  ]);
  const guild = {
    id: '1',
    name: 'One',
    emojis: { cache: emojis, fetch: async () => emojis },
  };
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

async function request(base, token) {
  return fetch(`${base}/api/guilds/1/emojis`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
}

test('guild emojis require a session and belong to the session guild', async () => {
  await withServer(async (base) => {
    const anonymous = await request(base);
    assert.equal(anonymous.status, 401);

    const foreign = await request(base, sessionToken(['2']));
    assert.equal(foreign.status, 403);

    const own = await request(base, sessionToken(['1']));
    assert.equal(own.status, 200);
    const payload = await own.json();
    assert.deepEqual(
      payload.emojis.map((emoji) => emoji.name),
      ['Animated', 'zepp'],
    );
    assert.deepEqual(payload.emojis[0], {
      id: 'e1',
      name: 'Animated',
      animated: true,
      url: 'https://cdn.discordapp.com/emojis/e1.gif?size=64',
    });
    assert.equal(
      payload.emojis[1].url,
      'https://cdn.discordapp.com/emojis/e2.png?size=64',
    );
  });
});
