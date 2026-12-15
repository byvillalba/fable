import assert from 'node:assert/strict';
import test from 'node:test';
import { getHealth } from '../src/routes/health.js';

test('the public health response carries uptime, ping and guilds', async () => {
  let response;
  const res = {
    writeHead() {},
    end(body) {
      response = JSON.parse(body);
    },
  };
  const context = {
    client: {
      isReady: () => true,
      ws: { ping: 42.6 },
      guilds: { cache: { size: 2 } },
      user: {
        displayAvatarURL: () => 'https://cdn.discordapp.com/avatars/1/avatar.png',
      },
    },
    version: '1.0.0',
  };

  await getHealth(context, {}, res, null, {});

  assert.equal(response.ok, true);
  assert.equal(response.ready, true);
  assert.equal(response.version, '1.0.0');
  assert.equal(response.ping, 43);
  assert.equal(response.guilds, 2);
  assert.equal(response.avatar, 'https://cdn.discordapp.com/avatars/1/avatar.png');
  assert.ok(Number.isInteger(response.uptime));
  assert.ok(response.uptime >= 0);
});
