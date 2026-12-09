import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { once } from 'node:events';
import test from 'node:test';
import { ChannelType, PermissionsBitField } from 'discord.js';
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

function channel(id, name, type, position) {
  return {
    id,
    name,
    type,
    position,
    // The bot may read every channel here; the preview needs their names.
    permissionsFor: () => new PermissionsBitField([PermissionsBitField.Flags.ViewChannel]),
  };
}

async function withServer(run) {
  const emojis = new Map([['e1', { id: 'e1', name: 'discord', animated: false }]]);
  const guild = {
    id: '1',
    name: 'One',
    channels: {
      cache: new Map(
        [
          channel('10', 'rules', ChannelType.GuildText, 1),
          channel('11', 'showcase', ChannelType.GuildAnnouncement, 2),
          channel('12', 'forum', ChannelType.GuildForum, 3),
          channel('13', 'voice', ChannelType.GuildVoice, 4),
        ].map((entry) => [entry.id, entry]),
      ),
    },
    roles: {
      cache: new Map(
        [
          { id: '1', name: '@everyone', managed: false, position: 0, hexColor: '#000000' },
          {
            id: 'r1',
            name: 'Fable',
            managed: false,
            position: 2,
            hexColor: '#ac8ffa',
            permissions: new PermissionsBitField([]),
          },
          {
            id: 'r2',
            name: 'Bot role',
            managed: true,
            position: 3,
            hexColor: '#ff0000',
            permissions: new PermissionsBitField([]),
          },
        ].map((role) => [role.id, role]),
      ),
    },
    members: {
      me: {
        permissions: new PermissionsBitField([PermissionsBitField.Flags.ManageRoles]),
        roles: { highest: { position: 10 } },
      },
      cache: new Map([
        [
          '111111111111111111',
          { id: '111111111111111111', displayName: 'Wolffe', user: { username: 'wolffe' } },
        ],
      ]),
      fetch: async (id) => {
        if (id !== '222222222222222222') throw new Error('Unknown Member');
        return { id, displayName: 'Fable', user: { username: 'fable' } };
      },
    },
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
  return fetch(`${base}/api/guilds/1/mentions`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
}

test('guild mentions require a session and belong to the session guild', async () => {
  await withServer(async (base) => {
    assert.equal((await request(base)).status, 401);
    assert.equal((await request(base, sessionToken(['2']))).status, 403);

    const own = await request(base, sessionToken(['1']));
    assert.equal(own.status, 200);
    const payload = await own.json();

    // Every visible channel, not only the ones the bot may post in.
    assert.deepEqual(payload.channels, [
      { id: '10', name: 'rules', type: 'text' },
      { id: '11', name: 'showcase', type: 'announcement' },
      { id: '12', name: 'forum', type: 'forum' },
      { id: '13', name: 'voice', type: 'voice' },
    ]);

    // @everyone and managed roles cannot be mentioned by a member.
    assert.deepEqual(
      payload.roles.map((role) => ({ id: role.id, name: role.name, color: role.color })),
      [{ id: 'r1', name: 'Fable', color: '#ac8ffa' }],
    );

    assert.deepEqual(payload.emojis, [
      {
        id: 'e1',
        name: 'discord',
        animated: false,
        url: 'https://cdn.discordapp.com/emojis/e1.png?size=64',
      },
    ]);
  });
});

test('mention member names resolve only the ids the draft asks for', async () => {
  await withServer(async (base) => {
    const ids = [
      '111111111111111111',
      '222222222222222222',
      '333333333333333333',
      'not-an-id',
    ].join(',');
    const response = await fetch(`${base}/api/guilds/1/mentions/members?ids=${ids}`, {
      headers: { Authorization: `Bearer ${sessionToken(['1'])}` },
    });
    assert.equal(response.status, 200);
    const payload = await response.json();

    // The cached member answers without a fetch, the fetched one comes from the
    // API and the unknown id simply drops out instead of failing the preview.
    assert.deepEqual(payload.members, [
      { id: '111111111111111111', name: 'Wolffe' },
      { id: '222222222222222222', name: 'Fable' },
    ]);

    assert.equal((await fetch(`${base}/api/guilds/1/mentions/members`)).status, 401);
  });
});
