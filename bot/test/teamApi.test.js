import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { closeDatabase, openDatabase } from '../src/lib/core/database.js';
import { TeamStore } from '../src/lib/team/index.js';
import { createApiServer } from '../src/api.js';

const SECRET = 'team-test-secret';
const GUILD = '111111111111111111';
const OTHER_GUILD = '222222222222222222';
const ADMIN = '333333333333333333';
const MOD = '444444444444444444';
const MANAGED = '555555555555555555';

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

function role(id, name, position, managed = false) {
  return { id, name, hexColor: '#5865f2', position, managed };
}

function member(id, name, roleIds, bot = false) {
  return {
    id,
    displayName: name,
    joinedAt: new Date('2026-01-02T10:00:00.000Z'),
    roles: { cache: new Map(roleIds.map((roleId) => [roleId, { id: roleId }])) },
    user: {
      id,
      username: name.toLowerCase().replace(/\s+/g, '.'),
      bot,
      displayAvatarURL: () => `https://cdn.example/${id}.png`,
    },
    displayAvatarURL: () => `https://cdn.example/${id}.png`,
  };
}

async function withServer(run) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'fable-team-api-'));
  const db = await openDatabase(dir);
  const team = await new TeamStore(db).load();

  const everyone = role(GUILD, '@everyone', 0);
  const admin = role(ADMIN, 'Admin', 30);
  const mod = role(MOD, 'Moderators', 20);
  const managed = role(MANAGED, 'Bot Role', 10, true);
  const roles = new Map(
    [everyone, admin, mod, managed].map((entry) => [entry.id, entry]),
  );
  const people = [
    member('human-1', 'Alice', [ADMIN, MOD]),
    member('human-2', 'Bob', [MOD]),
    member('human-3', 'Carol', [ADMIN]),
    member('human-4', 'No Team', []),
    member('bot-1', 'Team Bot', [ADMIN], true),
  ];
  let memberFetches = 0;
  const guild = {
    id: GUILD,
    name: 'Team Server',
    ownerId: 'human-4',
    roles: { cache: roles, everyone },
    members: {
      cache: new Map(people.map((entry) => [entry.id, entry])),
      fetch: async () => {
        memberFetches += 1;
        return guild.members.cache;
      },
    },
  };
  const client = {
    isReady: () => true,
    guilds: { cache: new Map([[GUILD, guild]]) },
    application: null,
    user: { id: 'bot' },
  };
  const server = createApiServer({
    client,
    config: {
      owners: [],
      dashboard: { token: '', sessionSecret: SECRET, dir: '' },
    },
    team,
    version: 'test',
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await run({ base, team, roles, guild, memberFetches: () => memberFetches });
  } finally {
    server.close();
    await once(server, 'close');
    closeDatabase(db);
    await rm(dir, { recursive: true, force: true });
  }
}

async function request(base, token, route, options = {}) {
  return fetch(`${base}${route}`, {
    ...options,
    headers: {
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
  });
}

test('team members fall back to the cache when Discord rate-limits a refresh', async () => {
  await withServer(async ({ base, guild }) => {
    const token = sessionToken([GUILD]);
    const route = `/api/guilds/${GUILD}/team`;
    const saved = await request(base, token, route, {
      method: 'POST',
      body: JSON.stringify({ roleIds: [ADMIN, MOD] }),
    });
    assert.equal(saved.status, 200);

    guild.members.fetch = async () => {
      throw new Error('Request with opcode 8 was rate limited.');
    };
    const membersResponse = await request(base, token, `${route}/members`);
    assert.equal(membersResponse.status, 200);
    const { members } = await membersResponse.json();
    // Three team members plus the server owner, who has no team role.
    assert.equal(members.length, 4);
    assert.equal(members.at(-1).isOwner, true);
  });
});

test('team roles save per server and the member list follows the saved roles', async () => {
  await withServer(async ({ base, memberFetches }) => {
    const route = `/api/guilds/${GUILD}/team`;
    const anonymous = await request(base, null, route);
    assert.equal(anonymous.status, 401);
    assert.equal(
      (await request(base, sessionToken([OTHER_GUILD]), route)).status,
      403,
    );

    const token = sessionToken([GUILD]);
    const empty = await request(base, token, route);
    assert.equal(empty.status, 200);
    assert.deepEqual((await empty.json()).team.roleIds, []);

    const invalidBody = (body) =>
      request(base, token, route, { method: 'POST', body: JSON.stringify(body) });
    assert.equal((await invalidBody({ roleIds: 'nope' })).status, 400);
    assert.equal((await invalidBody({ roleIds: ['999'] })).status, 400);
    assert.equal((await invalidBody({ roleIds: [GUILD] })).status, 400);
    assert.equal((await invalidBody({ roleIds: [MANAGED] })).status, 400);

    const saved = await invalidBody({ roleIds: [ADMIN, MOD, ADMIN] });
    assert.equal(saved.status, 200);
    const savedTeam = (await saved.json()).team;
    assert.deepEqual(savedTeam.roleIds, [ADMIN, MOD]);
    assert.ok(savedTeam.updatedAt);

    const fetched = await request(base, token, route);
    assert.deepEqual((await fetched.json()).team.roleIds, [ADMIN, MOD]);

    const membersResponse = await request(base, token, `${route}/members`);
    assert.equal(membersResponse.status, 200);
    const { members } = await membersResponse.json();
    assert.deepEqual(
      members.map((entry) => [entry.name, entry.roleIds]),
      [
        ['Alice', [ADMIN, MOD]],
        ['Carol', [ADMIN]],
        ['Bob', [MOD]],
        ['No Team', []],
      ],
    );
    assert.equal(members.at(-1).isOwner, true);
    assert.equal(members.at(-1).tier, 'junior');
    assert.equal(members[0].avatarUrl, 'https://cdn.example/human-1.png');
    assert.equal(members[0].username, 'alice');
    assert.equal(members[0].joinedAt, '2026-01-02T10:00:00.000Z');
    // One member lookup confirms Manage Server for the dashboard session; one
    // more loads the team list. Both are cached for the next request.
    assert.equal(memberFetches(), 2);

    const repeated = await request(base, token, `${route}/members`);
    assert.equal(repeated.status, 200);
    assert.equal(memberFetches(), 2);

    const cleared = await invalidBody({ roleIds: [] });
    assert.equal(cleared.status, 200);
    const clearedMembers = await request(base, token, `${route}/members`);
    const afterClear = await clearedMembers.json();
    assert.deepEqual(
      afterClear.members.map((entry) => [entry.name, entry.isOwner]),
      [['No Team', true]],
    );
    assert.equal(memberFetches(), 2);
  });
});

test('team categories save, auto-promote and can be assigned by hand', async () => {
  await withServer(async ({ base, team }) => {
    const token = sessionToken([GUILD]);
    const route = `/api/guilds/${GUILD}/team`;

    const badTiers = await request(base, token, route, {
      method: 'POST',
      body: JSON.stringify({ roleIds: [ADMIN, MOD], tiers: { categories: [] } }),
    });
    assert.equal(badTiers.status, 400);

    const tiers = {
      enabled: true,
      categories: [
        { id: 'junior', name: 'Rookie', color: '#F0B232', afterDays: 0 },
        { id: 'member', name: 'Core', color: '#5865F2', afterDays: 21 },
        { id: 'senior', name: 'Veteran', color: '#FFCC4D', afterDays: 100 },
      ],
    };
    const saved = await request(base, token, route, {
      method: 'POST',
      body: JSON.stringify({ roleIds: [ADMIN, MOD], tiers }),
    });
    assert.equal(saved.status, 200);
    const savedTeam = (await saved.json()).team;
    assert.deepEqual(savedTeam.tiers, {
      enabled: true,
      categories: [
        { id: 'junior', name: 'Rookie', color: '#f0b232', afterDays: 0 },
        { id: 'member', name: 'Core', color: '#5865f2', afterDays: 21 },
        { id: 'senior', name: 'Veteran', color: '#ffcc4d', afterDays: 100 },
      ],
    });

    const longAgo = new Date(Date.now() - 200 * 86_400_000).toISOString();
    await team.setMember({
      guildId: GUILD,
      userId: 'human-2',
      teamSince: longAgo,
      tierSince: longAgo,
    });

    const directory = await request(base, token, `${route}/members`);
    const { members } = await directory.json();
    const bob = members.find((entry) => entry.name === 'Bob');
    assert.equal(bob.tier, 'senior');
    assert.equal(bob.tierSetBy, 'auto');
    assert.equal(bob.teamSince, longAgo);
    assert.ok(bob.joinedAt);
    assert.equal(members.find((entry) => entry.name === 'Alice').tier, 'junior');

    const manual = await request(base, token, `${route}/members/human-1`, {
      method: 'POST',
      body: JSON.stringify({ tier: 'senior' }),
    });
    assert.equal(manual.status, 200);
    const alice = (await manual.json()).members.find((entry) => entry.name === 'Alice');
    assert.equal(alice.tier, 'senior');
    assert.equal(alice.tierSetBy, 'manual');

    const reset = await request(base, token, `${route}/members/human-1`, {
      method: 'POST',
      body: JSON.stringify({ tier: 'auto' }),
    });
    assert.equal(reset.status, 200);
    const resetAlice = (await reset.json()).members.find((entry) => entry.name === 'Alice');
    assert.equal(resetAlice.tier, 'junior');
    assert.equal(resetAlice.tierSetBy, 'auto');

    const owner = await request(base, token, `${route}/members/human-4`, {
      method: 'POST',
      body: JSON.stringify({ tier: 'senior' }),
    });
    assert.equal(owner.status, 400);

    const invalidTier = await request(base, token, `${route}/members/human-1`, {
      method: 'POST',
      body: JSON.stringify({ tier: 'owner' }),
    });
    assert.equal(invalidTier.status, 400);

    const noRole = await request(base, token, `${route}/members/bot-1`, {
      method: 'POST',
      body: JSON.stringify({ tier: 'senior' }),
    });
    assert.equal(noRole.status, 400);

    const disabled = await request(base, token, route, {
      method: 'POST',
      body: JSON.stringify({ roleIds: [ADMIN, MOD], tiers: { ...tiers, enabled: false } }),
    });
    assert.equal(disabled.status, 200);
    assert.equal((await disabled.json()).team.tiers.enabled, false);

    const manualWhileOff = await request(base, token, `${route}/members/human-1`, {
      method: 'POST',
      body: JSON.stringify({ tier: 'senior' }),
    });
    assert.equal(manualWhileOff.status, 400);
  });
});
