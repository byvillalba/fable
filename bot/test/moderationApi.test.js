import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { once } from 'node:events';
import test from 'node:test';
import { PermissionsBitField } from 'discord.js';
import { createApiServer } from '../src/api.js';

const SECRET = 'test-session-secret';
const GUILD_ID = '1';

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

function permissions(...flags) {
  return new PermissionsBitField(flags);
}

function role(id, name, position, flags) {
  return {
    id,
    name,
    position,
    managed: false,
    hexColor: '#000000',
    permissions: permissions(...flags),
  };
}

function member(id, name, flags, bot = false, roles = []) {
  return {
    id,
    displayName: name,
    permissions: permissions(...flags),
    roles: { cache: new Map(roles.map((entry) => [entry.id, entry])) },
    user: {
      id,
      username: name.toLowerCase().replace(/\s+/g, '.'),
      bot,
      displayAvatarURL: () => `https://cdn.example/${id}.png`,
    },
  };
}

async function withServer(run) {
  const everyone = role(GUILD_ID, '@everyone', 0, []);
  const adminRole = role('role-admin', 'Admin', 40, [PermissionsBitField.Flags.Administrator]);
  const banRole = role('role-ban', 'Ban Team', 30, [PermissionsBitField.Flags.BanMembers]);
  const kickRole = role('role-kick', 'Kick Team', 20, [PermissionsBitField.Flags.KickMembers]);
  const modRole = role('role-mod', 'Moderators', 10, [PermissionsBitField.Flags.ModerateMembers]);

  const people = [
    member('human-owner', 'Owner Human', [], false, [everyone]),
    member('human-admin', 'Human Admin', [PermissionsBitField.Flags.Administrator], false, [
      everyone,
      adminRole,
    ]),
    member('human-ban', 'Ban Human', [PermissionsBitField.Flags.BanMembers], false, [
      everyone,
      banRole,
    ]),
    member('human-kick', 'Kick Human', [PermissionsBitField.Flags.KickMembers], false, [
      everyone,
      kickRole,
    ]),
    member('human-mod', 'Mod Human', [PermissionsBitField.Flags.ModerateMembers], false, [
      everyone,
      modRole,
    ]),
    member('human-plain', 'Plain Human', [], false, [everyone]),
    member('bot-admin', 'Admin Bot', [PermissionsBitField.Flags.Administrator], true, [
      everyone,
      adminRole,
    ]),
    member('bot-mod', 'Mod Bot', [PermissionsBitField.Flags.ModerateMembers], true, [
      everyone,
      modRole,
    ]),
  ];

  const guild = {
    id: GUILD_ID,
    name: 'One',
    ownerId: 'human-owner',
    roles: {
      cache: new Map(
        [everyone, adminRole, banRole, kickRole, modRole].map((entry) => [entry.id, entry]),
      ),
    },
    members: {
      cache: new Map(people.map((entry) => [entry.id, entry])),
      fetch: async () => new Map(people.map((entry) => [entry.id, entry])),
    },
  };

  let warningRows = [
    { userId: 'human-ban', name: 'Ban Human', count: 2 },
    { userId: 'human-kick', name: 'Kick Human', count: 1 },
  ];
  let moderationState = {
    guildId: GUILD_ID,
    enabled: true,
    channelId: '',
    warningsEnabled: true,
    warningRetentionDays: 30,
  };

  const context = {
    client: {
      isReady: () => true,
      guilds: { cache: new Map([[GUILD_ID, guild]]) },
      application: null,
      user: { id: 'bot' },
    },
    config: {
      owners: [],
      dashboard: { token: '', sessionSecret: SECRET, dir: '' },
    },
    moderation: {
      stateFor: () => ({ ...moderationState }),
      update: async (next) => {
        moderationState = { ...moderationState, ...next };
        return moderationState;
      },
    },
    warnings: {
      counts: () => warningRows,
      prune: () => 0,
      removeForGuild: () => {
        const deleted = warningRows.length;
        warningRows = [];
        return deleted;
      },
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

async function request(base, token, path, options = {}) {
  const headers = token ? { Authorization: `Bearer ${token}` } : {};
  return fetch(`${base}${path}`, {
    ...options,
    headers: { ...(options.headers || {}), ...headers },
  });
}

test('moderation access lists roles and optionally members and bots', async () => {
  await withServer(async (base) => {
    const anonymous = await request(base, null, '/api/guilds/1/moderation/access');
    assert.equal(anonymous.status, 401);

    const foreign = await request(
      base,
      sessionToken(['2']),
      '/api/guilds/1/moderation/access',
    );
    assert.equal(foreign.status, 403);

    const token = sessionToken(['1']);
    const rolesOnly = await request(base, token, '/api/guilds/1/moderation/access');
    assert.equal(rolesOnly.status, 200);
    const rolesPayload = (await rolesOnly.json()).access;
    assert.equal(rolesPayload.membersLoaded, false);
    assert.deepEqual(
      rolesPayload.commands.map((command) => [
        command.command,
        command.permissionName,
        command.roles.map((entry) => entry.name),
      ]),
      [
        ['ban', 'Ban Members', ['Admin', 'Ban Team']],
        ['kick', 'Kick Members', ['Admin', 'Kick Team']],
        ['timeout', 'Moderate Members', ['Admin', 'Moderators']],
        ['untimeout', 'Moderate Members', ['Admin', 'Moderators']],
        ['warn', 'Moderate Members', ['Admin', 'Moderators']],
      ],
    );
    assert.equal(rolesPayload.commands[0].members, undefined);

    const withMembers = await request(
      base,
      token,
      '/api/guilds/1/moderation/access?members=1',
    );
    assert.equal(withMembers.status, 200);
    const membersPayload = (await withMembers.json()).access;
    assert.equal(membersPayload.membersLoaded, true);
    const [ban, , timeout] = membersPayload.commands;
    assert.deepEqual(
      ban.members.map((entry) => entry.name),
      ['Owner Human', 'Human Admin', 'Ban Human'],
    );
    assert.deepEqual(ban.bots.map((entry) => entry.name), ['Admin Bot']);
    assert.equal(ban.memberCount, 3);
    assert.equal(ban.botCount, 1);
    assert.deepEqual(
      timeout.members.map((entry) => entry.name),
      ['Owner Human', 'Human Admin', 'Mod Human'],
    );

    const banHuman = ban.members.find((entry) => entry.id === 'human-ban');
    assert.equal(banHuman.reason, 'role');
    assert.deepEqual(banHuman.roles.map((entry) => entry.name), ['Ban Team']);

    const humanAdmin = ban.members.find((entry) => entry.id === 'human-admin');
    assert.equal(humanAdmin.reason, 'administrator');
    assert.deepEqual(humanAdmin.roles.map((entry) => entry.name), ['Admin']);

    const owner = ban.members.find((entry) => entry.id === 'human-owner');
    assert.equal(owner.reason, 'owner');
    assert.deepEqual(owner.roles, []);

    assert.equal(ban.bots[0].reason, 'administrator');
    assert.deepEqual(ban.bots[0].roles.map((entry) => entry.name), ['Admin']);
    assert.deepEqual(
      timeout.bots.map((entry) => entry.name),
      ['Admin Bot', 'Mod Bot'],
    );
  });
});

test('warnings can only be switched off after deleting all records', async () => {
  await withServer(async (base) => {
    const token = sessionToken(['1']);
    const save = (body) =>
      request(base, token, '/api/guilds/1/moderation', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });

    const blocked = await save({ warningsEnabled: false });
    assert.equal(blocked.status, 409);
    assert.match((await blocked.json()).error, /Delete all warning records/);

    const unconfirmed = await request(base, token, '/api/guilds/1/moderation/warnings', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirm: 'delete' }),
    });
    assert.equal(unconfirmed.status, 400);

    const cleared = await request(base, token, '/api/guilds/1/moderation/warnings', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirm: 'DELETE ALL' }),
    });
    assert.equal(cleared.status, 200);
    assert.deepEqual(await cleared.json(), { deleted: 2, warnings: [] });

    const disabled = await save({ warningsEnabled: false });
    assert.equal(disabled.status, 200);
    assert.equal((await disabled.json()).moderation.warningsEnabled, false);
  });
});

test('warning deletion requires a session and guild access', async () => {
  await withServer(async (base) => {
    const path = '/api/guilds/1/moderation/warnings';
    const options = {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirm: 'DELETE ALL' }),
    };

    const anonymous = await request(base, null, path, options);
    assert.equal(anonymous.status, 401);

    const foreign = await request(base, sessionToken(['2']), path, options);
    assert.equal(foreign.status, 403);
  });
});
