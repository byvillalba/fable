import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { once } from 'node:events';
import test from 'node:test';
import { PermissionsBitField } from 'discord.js';
import { createApiServer } from '../src/api.js';
import { MODULE_IDS } from '../src/lib/core/dashboardAccess.js';
import { renewTeamChannels } from '../src/lib/team/linkChannel.js';

const SECRET = 'test-session-secret';
const GUILD_ID = '123456789012345678';
const OWNER_ID = '111111111111111111';
const MEMBER_ID = '222222222222222222';
const ROLE_ID = '333333333333333333';
const OTHER_ROLE_ID = '444444444444444444';
const CHANNEL_ID = '555555555555555555';

function sessionToken(guilds, sub = MEMBER_ID) {
  const payload = { sub, username: 'tester', guilds, exp: Math.floor(Date.now() / 1000) + 60 };
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signature = createHmac('sha256', SECRET).update(`v1.${encoded}`).digest('base64url');
  return `v1.${encoded}.${signature}`;
}

function fakeMember(id, roleIds = [], manageServer = false) {
  return {
    id,
    roles: { cache: new Map(roleIds.map((roleId) => [roleId, { id: roleId }])) },
    permissions: {
      has: (flag) => manageServer && flag === PermissionsBitField.Flags.ManageGuild,
    },
  };
}

function createContext({ access, members = new Map() } = {}) {
  const state = {
    guildId: GUILD_ID,
    confirmBeforeSend: false,
    modules: { team: true, content: true },
    access: access ?? { restricted: false, roles: [], users: [] },
  };

  const guild = {
    id: GUILD_ID,
    name: 'One',
    ownerId: OWNER_ID,
    memberCount: 2,
    joinedAt: null,
    createdAt: null,
    iconURL: () => null,
    channels: { cache: new Map() },
    roles: { cache: new Map() },
    members: {
      cache: members,
      me: { id: 'bot' },
      fetch: async ({ user }) => {
        const member = members.get(user);
        if (!member) throw new Error('Unknown member');
        return member;
      },
    },
  };

  // One text channel the team-link message can be posted to.
  const messages = [];
  const channel = {
    id: CHANNEL_ID,
    name: 'team',
    type: 0,
    permissionsFor: () => ({ has: () => true }),
    send: async (payload) => {
      const message = {
        // Discord snowflake-shaped, so the stored message id survives normalization.
        id: String(900000000000000000n + BigInt(messages.length + 1)),
        payload,
        deleted: false,
        edit: async (next) => {
          message.payload = next;
          return message;
        },
        delete: async () => {
          message.deleted = true;
        },
      };
      messages.push(message);
      return message;
    },
    messages: {
      fetch: async (id) => messages.find((message) => message.id === id) ?? null,
    },
  };

  return {
    messages,
    state,
    client: {
      isReady: () => true,
      guilds: { cache: new Map([[GUILD_ID, guild]]) },
      channels: {
        cache: new Map([[CHANNEL_ID, channel]]),
        fetch: async () => channel,
      },
      application: null,
      user: { id: 'bot' },
    },
    config: { owners: [], dashboard: { token: '', sessionSecret: SECRET, dir: '' } },
    settings: {
      get: (id) => (id === GUILD_ID ? state : { guildId: id, access: { restricted: false, roles: [], users: [] } }),
      update: async (id, input) => {
        Object.assign(state, input, { guildId: id });
        return state;
      },
      listGuildIds: () => [GUILD_ID],
    },
    botOwners: { list: () => [] },
    version: 'test',
  };
}

async function withServer(context, run) {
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

test('a server without rules keeps the Manage Server behaviour', async () => {
  await withServer(createContext(), async (base) => {
    const token = sessionToken([GUILD_ID]);
    const response = await call(base, `/api/guilds/${GUILD_ID}/settings`, { token });
    assert.equal(response.status, 200);

    const guilds = await call(base, '/api/guilds', { token });
    assert.equal(guilds.status, 200);
    assert.deepEqual(await guilds.json(), {
      guilds: [
        {
          id: GUILD_ID,
          name: 'One',
          iconUrl: null,
          memberCount: 2,
          channelCount: 0,
          roleCount: 0,
          ownerId: OWNER_ID,
          joinedAt: null,
          createdAt: null,
          modules: MODULE_IDS,
        },
      ],
    });
  });
});

test('restricted rules deny a server that is only in the session', async () => {
  const context = createContext({ access: { restricted: true, roles: [], users: [] } });
  await withServer(context, async (base) => {
    const token = sessionToken([GUILD_ID]);
    const response = await call(base, `/api/guilds/${GUILD_ID}/settings`, { token });
    assert.equal(response.status, 403);
  });
});

test('a user rule grants only the chosen area and works without Manage Server', async () => {
  const context = createContext({
    access: {
      restricted: true,
      roles: [],
      users: [{ userId: MEMBER_ID, modules: ['welcome'] }],
    },
  });

  await withServer(context, async (base) => {
    // No manageable guild in the session: the rule alone has to open the server.
    const token = sessionToken([]);

    const denied = await call(base, `/api/guilds/${GUILD_ID}/settings`, { token });
    assert.equal(denied.status, 403);

    const allowed = await call(base, `/api/guilds/${GUILD_ID}/access`, { token });
    assert.equal(allowed.status, 200);
    const payload = await allowed.json();
    assert.deepEqual(payload.me.modules, ['welcome']);
    assert.equal(payload.canManage, false);

    const guilds = await call(base, '/api/guilds', { token });
    const list = await guilds.json();
    assert.deepEqual(list.guilds.map((guild) => guild.id), [GUILD_ID]);
    assert.deepEqual(list.guilds[0].modules, ['welcome']);
  });
});

test('a role rule grants its areas to every member with that role', async () => {
  const members = new Map([[MEMBER_ID, fakeMember(MEMBER_ID, [ROLE_ID])]]);
  const context = createContext({
    access: {
      restricted: true,
      roles: [{ roleId: ROLE_ID, modules: ['moderation'] }],
      users: [],
    },
    members,
  });

  await withServer(context, async (base) => {
    const token = sessionToken([], MEMBER_ID);
    const access = await call(base, `/api/guilds/${GUILD_ID}/access`, { token });
    assert.deepEqual((await access.json()).me.modules, ['moderation']);
  });
});

test('a rule for one area cannot use another area or create channels', async () => {
  const context = createContext({
    access: {
      restricted: true,
      roles: [],
      users: [{ userId: MEMBER_ID, modules: ['welcome'] }],
    },
  });

  await withServer(context, async (base) => {
    const token = sessionToken([]);

    const channel = await call(base, `/api/guilds/${GUILD_ID}/channels`, {
      token,
      method: 'POST',
      body: { name: 'general' },
    });
    assert.equal(channel.status, 403);

    const settings = await call(base, `/api/guilds/${GUILD_ID}/settings`, { token });
    assert.equal(settings.status, 403);
  });
});

test('the access editor resolves a member with their server roles', async () => {
  const member = fakeMember(MEMBER_ID, [ROLE_ID]);
  member.displayName = 'Tester';
  member.user = {
    username: 'tester',
    displayAvatarURL: () => 'https://example.test/avatar.png',
  };
  member.displayAvatarURL = member.user.displayAvatarURL;
  const context = createContext({ members: new Map([[MEMBER_ID, member]]) });

  await withServer(context, async (base) => {
    const owner = sessionToken([GUILD_ID], OWNER_ID);
    const list = await call(base, `/api/guilds/${GUILD_ID}/members`, { token: owner });
    assert.equal(list.status, 200);
    const listed = (await list.json()).members[0];
    assert.equal(listed.name, 'Tester');
    assert.equal(listed.username, 'tester');
    assert.equal(listed.avatarUrl, 'https://example.test/avatar.png');
    assert.deepEqual(listed.roleIds, [ROLE_ID]);

    const lookup = await call(base, `/api/guilds/${GUILD_ID}/members/${MEMBER_ID}`, {
      token: owner,
    });
    assert.equal(lookup.status, 200);
    assert.deepEqual((await lookup.json()).member, listed);

    const denied = await call(base, `/api/guilds/${GUILD_ID}/members/${MEMBER_ID}`, {
      token: sessionToken([GUILD_ID], MEMBER_ID),
    });
    assert.equal(denied.status, 403);
  });
});

test('a narrow grant still reads the shared metadata its page needs', async () => {
  const context = createContext({
    access: {
      restricted: true,
      roles: [],
      users: [{ userId: MEMBER_ID, modules: ['applications'] }],
    },
  });

  await withServer(context, async (base) => {
    const token = sessionToken([]);

    const categories = await call(base, `/api/guilds/${GUILD_ID}/categories`, { token });
    assert.equal(categories.status, 200);
    assert.deepEqual(await categories.json(), { categories: [] });

    const members = await call(base, `/api/guilds/${GUILD_ID}/members`, { token });
    assert.equal(members.status, 403);
  });
});

test('only the server owner may change the access rules', async () => {
  const context = createContext();
  await withServer(context, async (base) => {
    const member = sessionToken([GUILD_ID], MEMBER_ID);
    const owner = sessionToken([GUILD_ID], OWNER_ID);

    const denied = await call(base, `/api/guilds/${GUILD_ID}/access`, {
      token: member,
      method: 'POST',
      body: { restricted: true },
    });
    assert.equal(denied.status, 403);

    const saved = await call(base, `/api/guilds/${GUILD_ID}/access`, {
      token: owner,
      method: 'POST',
      body: {
        restricted: true,
        roles: [{ roleId: ROLE_ID, modules: ['welcome', 'invites'] }],
        users: [],
      },
    });
    assert.equal(saved.status, 200);
    const payload = await saved.json();
    assert.equal(payload.access.restricted, true);
    assert.deepEqual(payload.access.roles, [
      { roleId: ROLE_ID, modules: ['welcome', 'invites'] },
    ]);
  });
});

test('an unknown dashboard area is rejected', async () => {
  const context = createContext();
  await withServer(context, async (base) => {
    const owner = sessionToken([GUILD_ID], OWNER_ID);
    const response = await call(base, `/api/guilds/${GUILD_ID}/access`, {
      token: owner,
      method: 'POST',
      body: { roles: [{ roleId: ROLE_ID, modules: ['not-a-module'] }] },
    });
    assert.equal(response.status, 400);
  });
});

test('the bot owner list needs an owner', async () => {
  const context = createContext();
  await withServer(context, async (base) => {
    const member = sessionToken([GUILD_ID], MEMBER_ID);
    const denied = await call(base, '/api/admin/owners', {
      token: member,
      method: 'POST',
      body: { userId: MEMBER_ID },
    });
    assert.equal(denied.status, 403);
  });
});

test('a primary owner cannot add a malformed id', async () => {
  const context = createContext();
  context.config.owners = [OWNER_ID];

  await withServer(context, async (base) => {
    const owner = sessionToken([GUILD_ID], OWNER_ID);
    const response = await call(base, '/api/admin/owners', {
      token: owner,
      method: 'POST',
      body: { userId: 'not-a-snowflake' },
    });
    assert.equal(response.status, 400);
  });
});

test('a co-owner reaches the admin dashboard but no customer server', async () => {
  const context = createContext();
  context.botOwners = { list: () => [MEMBER_ID] };

  await withServer(context, async (base) => {
    // The session carries no manageable guild, so only the access rules matter.
    const coOwner = sessionToken([], MEMBER_ID);

    const admin = await call(base, '/api/admin/owners', { token: coOwner });
    assert.equal(admin.status, 200);
    const payload = await admin.json();
    assert.deepEqual(payload.owners, [{ id: MEMBER_ID, source: 'dashboard' }]);
    assert.equal(payload.canManage, false);

    const server = await call(base, `/api/guilds/${GUILD_ID}/settings`, { token: coOwner });
    assert.equal(server.status, 403);
  });
});

test('the server owner can create, share and revoke a team link', async () => {
  const context = createContext();
  await withServer(context, async (base) => {
    const owner = sessionToken([GUILD_ID], OWNER_ID);
    const member = sessionToken([GUILD_ID], MEMBER_ID);

    const denied = await call(base, `/api/guilds/${GUILD_ID}/access/link`, {
      token: member,
      method: 'POST',
    });
    assert.equal(denied.status, 403);

    const created = await call(base, `/api/guilds/${GUILD_ID}/access/link`, {
      token: owner,
      method: 'POST',
      body: { days: 7 },
    });
    assert.equal(created.status, 200);
    const { teamLink } = await created.json();
    assert.match(teamLink.token, /^[A-Za-z0-9_-]{16,64}$/);
    assert.ok(teamLink.expiresAt > Date.now());

    // The join page may read the link without a dashboard session.
    const publicInfo = await call(base, `/api/team-link/${teamLink.token}`);
    assert.equal(publicInfo.status, 200);
    const info = await publicInfo.json();
    assert.equal(info.botId, 'fable');
    assert.equal(info.guild.id, GUILD_ID);
    assert.equal(info.guild.name, 'One');

    const revoked = await call(base, `/api/guilds/${GUILD_ID}/access/link`, {
      token: owner,
      method: 'DELETE',
    });
    assert.equal(revoked.status, 200);
    assert.equal(await revoked.json().then((body) => body.teamLink), null);
    assert.equal((await call(base, `/api/team-link/${teamLink.token}`)).status, 404);
  });
});

test('an expired team link is rejected', async () => {
  const token = 'abcdefghijklmnop1234';
  const context = createContext({
    access: {
      restricted: false,
      roles: [],
      users: [],
      teamLink: { token, createdAt: Date.now() - 5000, expiresAt: Date.now() - 1 },
    },
  });
  await withServer(context, async (base) => {
    assert.equal((await call(base, `/api/team-link/${token}`)).status, 404);
  });
});

test('saving the access rules keeps the team link', async () => {
  const token = 'abcdefghijklmnop1234';
  const context = createContext({
    access: {
      restricted: true,
      roles: [],
      users: [],
      teamLink: {
        token,
        createdAt: Date.now(),
        expiresAt: Date.now() + 24 * 60 * 60 * 1000,
      },
    },
  });
  await withServer(context, async (base) => {
    const owner = sessionToken([GUILD_ID], OWNER_ID);
    const saved = await call(base, `/api/guilds/${GUILD_ID}/access`, {
      token: owner,
      method: 'POST',
      body: {
        restricted: true,
        roles: [{ roleId: ROLE_ID, modules: ['welcome'] }],
        users: [],
      },
    });
    assert.equal(saved.status, 200);
    assert.equal((await saved.json()).access.teamLink.token, token);
  });
});

test('a rule with several roles grants its areas to each of them', async () => {
  const members = new Map([[MEMBER_ID, fakeMember(MEMBER_ID, [OTHER_ROLE_ID])]]);
  const context = createContext({
    members,
    access: {
      restricted: true,
      roles: [{ roleIds: [ROLE_ID, OTHER_ROLE_ID], modules: ['welcome'] }],
      users: [],
    },
  });

  await withServer(context, async (base) => {
    const token = sessionToken([]);
    const list = await call(base, '/api/guilds', { token });
    assert.equal(list.status, 200);
    const payload = await list.json();
    assert.equal(payload.guilds.length, 1);
    assert.deepEqual(payload.guilds[0].modules, ['welcome']);
  });
});

test('the team channel posts the link and updates the same message', async () => {
  const context = createContext();
  await withServer(context, async (base) => {
    const owner = sessionToken([GUILD_ID], OWNER_ID);

    const enabled = await call(base, `/api/guilds/${GUILD_ID}/access/channel`, {
      token: owner,
      method: 'PUT',
      body: {
        enabled: true,
        channelId: CHANNEL_ID,
        autoRenew: true,
        joinBase: 'http://127.0.0.1:5190',
      },
    });
    assert.equal(enabled.status, 200);
    const posted = await enabled.json();
    assert.equal(posted.teamChannel.enabled, true);
    assert.equal(posted.teamChannel.autoRenew, true);
    assert.equal(posted.teamChannel.channelId, CHANNEL_ID);
    assert.ok(posted.teamChannel.messageId);
    assert.match(posted.teamLink.token, /^[A-Za-z0-9_-]{16,64}$/);
    assert.equal(context.messages.length, 1);
    const messageText = JSON.stringify(context.messages[0].payload);
    assert.match(messageText, /Server team dashboard/);
    assert.ok(messageText.includes(`join=${encodeURIComponent(posted.teamLink.token)}`));

    // Saving the rules must not drop the channel or its message.
    const saved = await call(base, `/api/guilds/${GUILD_ID}/access`, {
      token: owner,
      method: 'POST',
      body: {
        restricted: true,
        roles: [{ roleIds: [ROLE_ID, OTHER_ROLE_ID], modules: ['welcome'] }],
        users: [],
      },
    });
    assert.equal(saved.status, 200);
    const savedAccess = (await saved.json()).access;
    assert.equal(savedAccess.teamChannel.messageId, posted.teamChannel.messageId);
    assert.equal(savedAccess.roles[0].roleIds.length, 2);

    // Rotating edits the posted message instead of sending a second one.
    const rotated = await call(base, `/api/guilds/${GUILD_ID}/access/link`, {
      token: owner,
      method: 'POST',
      body: { days: 30, joinBase: 'http://127.0.0.1:5190' },
    });
    assert.equal(rotated.status, 200);
    const next = await rotated.json();
    assert.notEqual(next.teamLink.token, posted.teamLink.token);
    assert.equal(context.messages.length, 1);
    assert.ok(JSON.stringify(context.messages[0].payload).includes(next.teamLink.token));

    // Turning it off removes the bot message.
    const disabled = await call(base, `/api/guilds/${GUILD_ID}/access/channel`, {
      token: owner,
      method: 'PUT',
      body: { enabled: false, channelId: CHANNEL_ID, autoRenew: false },
    });
    assert.equal(disabled.status, 200);
    assert.equal(context.messages[0].deleted, true);
    assert.equal((await disabled.json()).teamChannel.enabled, false);
  });
});

test('only the server owner can manage the team channel', async () => {
  const context = createContext();
  await withServer(context, async (base) => {
    const member = sessionToken([GUILD_ID], MEMBER_ID);
    const response = await call(base, `/api/guilds/${GUILD_ID}/access/channel`, {
      token: member,
      method: 'PUT',
      body: { enabled: true, channelId: CHANNEL_ID },
    });
    assert.equal(response.status, 403);
    assert.equal(context.messages.length, 0);
  });
});

test('an expiring team link is renewed and the message refreshed', async () => {
  const oldToken = 'abcdefghijklmnop1234';
  const context = createContext({
    access: {
      restricted: false,
      roles: [],
      users: [],
      teamLink: {
        token: oldToken,
        createdAt: Date.now() - 29 * 24 * 60 * 60 * 1000,
        expiresAt: Date.now() + 60 * 60 * 1000,
      },
      teamChannel: {
        enabled: true,
        channelId: CHANNEL_ID,
        messageId: null,
        autoRenew: true,
        joinBase: 'http://127.0.0.1:5190',
      },
    },
  });

  const renewed = await renewTeamChannels(context);
  assert.equal(renewed, 1);
  assert.notEqual(context.state.access.teamLink.token, oldToken);
  assert.ok(context.state.access.teamLink.expiresAt > Date.now());
  assert.equal(context.messages.length, 1);
  assert.ok(
    JSON.stringify(context.messages[0].payload).includes(context.state.access.teamLink.token),
  );
});
