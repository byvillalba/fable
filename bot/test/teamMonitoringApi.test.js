import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { AuditLogEvent, ChannelType, PermissionsBitField } from 'discord.js';
import { createApiServer } from '../src/api.js';
import { closeDatabase, openDatabase } from '../src/lib/core/database.js';
import { TeamStore } from '../src/lib/team/index.js';
import { TeamMonitoring } from '../src/lib/monitoring/index.js';

const SECRET = 'monitoring-test-secret';
const GUILD = '111111111111111111';
const OTHER_GUILD = '222222222222222222';
const ADMIN = '333333333333333333';
const MOD = '444444444444444444';
const MEMBER = '555555555555555555';
const BOT = '666666666666666666';
const TARGET = '777777777777777777';
const REVIEW = '888888888888888888';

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

function role(id, name, position) {
  return { id, name, hexColor: '#5865f2', position, managed: false };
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
  const dir = await mkdtemp(path.join(os.tmpdir(), 'fable-monitoring-api-'));
  const db = await openDatabase(dir);
  const team = await new TeamStore(db).load();
  await team.update({ guildId: GUILD, roleIds: [ADMIN, MOD] });

  const everyone = role(GUILD, '@everyone', 0);
  const admin = role(ADMIN, 'Admin', 30);
  const mod = role(MOD, 'Moderators', 20);
  const roles = new Map(
    [everyone, admin, mod].map((entry) => [entry.id, entry]),
  );
  const people = [
    member('human-1', 'Alice', [ADMIN]),
    member('human-2', 'Bob', [MOD]),
    member(BOT, 'Fable Test Bot', [ADMIN], true),
  ];
  const sent = [];
  const reviewChannel = {
    id: REVIEW,
    name: 'team-review',
    type: ChannelType.GuildText,
    isTextBased: () => true,
    send: async (payload) => {
      sent.push(payload);
      return { id: 'incident-message' };
    },
  };
  const guild = {
    id: GUILD,
    name: 'Monitoring Server',
    ownerId: '999999999999999999',
    iconURL: () => null,
    roles: { cache: roles, everyone },
    members: {
      cache: new Map(people.map((entry) => [entry.id, entry])),
      me: {
        permissions: new PermissionsBitField([
          PermissionsBitField.Flags.ViewAuditLog,
          PermissionsBitField.Flags.ManageMessages,
        ]),
      },
      fetch: async (id) => guild.members.cache.get(id) ?? null,
    },
    channels: {
      cache: new Map([[REVIEW, reviewChannel]]),
    },
  };
  const client = {
    isReady: () => true,
    guilds: { cache: new Map([[GUILD, guild]]) },
    channels: {
      fetch: async (id) => (id === REVIEW ? reviewChannel : null),
    },
    users: { cache: new Map() },
    user: { id: 'bot-user' },
    application: null,
  };
  const teamMonitoring = await new TeamMonitoring(db, client).load();
  const server = createApiServer({
    client,
    config: {
      owners: [],
      dashboard: { token: '', sessionSecret: SECRET, dir: '' },
    },
    team,
    teamMonitoring,
    version: 'test',
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;

  try {
    await run({ base, teamMonitoring, sent, people });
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

test('monitoring settings, junior flags and incident review work through the API', async () => {
  await withServer(async ({ base, teamMonitoring }) => {
    const token = sessionToken([GUILD]);
    const monitoringRoute = `/api/guilds/${GUILD}/monitoring`;
    const juniorRoute = `/api/guilds/${GUILD}/team/juniors`;
    const membersRoute = `/api/guilds/${GUILD}/team/members`;

    assert.equal((await request(base, null, monitoringRoute)).status, 401);
    assert.equal(
      (await request(base, sessionToken([OTHER_GUILD]), monitoringRoute)).status,
      403,
    );

    const initial = await request(base, token, monitoringRoute);
    assert.equal(initial.status, 200);
    const initialData = await initial.json();
    assert.equal(initialData.monitoring.enabled, false);
    assert.equal(initialData.monitoring.auditLog.available, true);
    assert.equal(initialData.monitoring.escalationAction, 'none');
    assert.equal(initialData.monitoring.escalationActions.length, 4);
    assert.equal(initialData.monitoring.pinning.available, true);
    assert.equal(initialData.monitoring.limits.length, 8);
    assert.equal(
      initialData.monitoring.limits.find((limit) => limit.action === 'ban').limit,
      2,
    );
    assert.equal(
      initialData.monitoring.limits.find((limit) => limit.action === 'channelDelete').limit,
      0,
    );
    assert.deepEqual(initialData.incidents, []);
    assert.deepEqual(initialData.juniors, []);

    const marked = await request(base, token, juniorRoute, {
      method: 'POST',
      body: JSON.stringify({ userId: 'human-1', roleId: ADMIN, junior: true }),
    });
    assert.equal(marked.status, 200);
    const members = await request(base, token, membersRoute);
    const memberData = await members.json();
    assert.equal(memberData.members[0].juniorRoleId, ADMIN);

    const saved = await request(base, token, monitoringRoute, {
      method: 'POST',
      body: JSON.stringify({
        enabled: true,
        reviewChannelId: REVIEW,
        autoJuniorOnAccept: true,
        escalationAction: 'kick',
        limits: { channelDelete: 7, roleChange: 0 },
      }),
    });
    assert.equal(saved.status, 200);
    const savedData = await saved.json();
    assert.equal(savedData.monitoring.enabled, true);
    assert.equal(savedData.monitoring.autoJuniorOnAccept, true);
    assert.equal(savedData.monitoring.reviewChannelId, REVIEW);
    assert.equal(savedData.monitoring.escalationAction, 'kick');
    assert.equal(
      savedData.monitoring.limits.find((limit) => limit.action === 'channelDelete').limit,
      7,
    );
    assert.equal(
      savedData.monitoring.limits.find((limit) => limit.action === 'roleChange').limit,
      0,
    );

    const invalidLimit = await request(base, token, monitoringRoute, {
      method: 'POST',
      body: JSON.stringify({ limits: { ban: -1 } }),
    });
    assert.equal(invalidLimit.status, 400);
    const unknownLimit = await request(base, token, monitoringRoute, {
      method: 'POST',
      body: JSON.stringify({ limits: { unknown: 1 } }),
    });
    assert.equal(unknownLimit.status, 400);
    const invalidEscalation = await request(base, token, monitoringRoute, {
      method: 'POST',
      body: JSON.stringify({ escalationAction: 'demote' }),
    });
    assert.equal(invalidEscalation.status, 400);

    const incident = teamMonitoring.createIncident({
      guildId: GUILD,
      userId: 'human-1',
      roleId: ADMIN,
      action: 'ban',
      count: 2,
      windowStart: new Date(Date.now() - 60_000).toISOString(),
      windowEnd: new Date().toISOString(),
      details: [],
    });
    assert.equal(incident.status, 'open');

    const withIncident = await (await request(base, token, monitoringRoute)).json();
    assert.equal(withIncident.incidents.length, 1);
    assert.equal(withIncident.incidents[0].actionLabel, 'Bans');
    assert.equal(withIncident.incidents[0].limit, 2);
    assert.equal(withIncident.juniors[0].roleName, 'Admin');

    const reviewed = await request(
      base,
      token,
      `${monitoringRoute}/incidents/${incident.id}`,
      { method: 'POST', body: JSON.stringify({ status: 'reviewed' }) },
    );
    assert.equal(reviewed.status, 200);
    const reviewedData = await reviewed.json();
    assert.equal(reviewedData.incidents[0].status, 'reviewed');

    const cleared = await request(base, token, juniorRoute, {
      method: 'POST',
      body: JSON.stringify({ userId: 'human-1', junior: false }),
    });
    assert.equal(cleared.status, 200);
    const after = await (await request(base, token, membersRoute)).json();
    assert.equal(after.members[0].juniorRoleId, null);
  });
});

test('a junior activity endpoint returns recent actions for that server only', async () => {
  await withServer(async ({ base, teamMonitoring }) => {
    const token = sessionToken([GUILD]);
    const activityRoute = `/api/guilds/${GUILD}/monitoring/juniors/human-1/activity`;

    assert.equal((await request(base, null, activityRoute)).status, 401);
    assert.equal(
      (await request(base, sessionToken([OTHER_GUILD]), activityRoute)).status,
      403,
    );
    assert.equal((await request(base, token, activityRoute)).status, 404);

    const marked = await request(base, token, `/api/guilds/${GUILD}/team/juniors`, {
      method: 'POST',
      body: JSON.stringify({ userId: 'human-1', roleId: ADMIN, junior: true }),
    });
    assert.equal(marked.status, 200);

    teamMonitoring.recordEvent({
      guildId: GUILD,
      userId: 'human-1',
      action: 'ban',
      targetId: TARGET,
      targetName: 'Spammer',
      auditEntryId: 'activity-ban',
      createdAt: new Date('2026-01-01T12:00:00.000Z').toISOString(),
    });
    teamMonitoring.recordEvent({
      guildId: GUILD,
      userId: 'human-1',
      action: 'messageDelete',
      count: 3,
      targetId: TARGET,
      targetName: 'Alice',
      channelId: REVIEW,
      auditEntryId: 'activity-messages',
      createdAt: new Date('2026-01-01T12:05:00.000Z').toISOString(),
    });
    teamMonitoring.recordEvent({
      guildId: GUILD,
      userId: 'human-2',
      action: 'kick',
      auditEntryId: 'other-member-action',
    });

    const response = await request(base, token, activityRoute);
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.limit, 20);
    assert.equal(body.actions.length, 2);
    assert.equal(body.actions[0].action, 'messageDelete');
    assert.equal(body.actions[0].actionLabel, 'Deleted messages');
    assert.equal(body.actions[0].count, 3);
    assert.equal(body.actions[0].channelName, 'team-review');
    assert.equal(body.actions[0].targetName, 'Alice');
    assert.equal(body.actions[1].action, 'ban');
    assert.equal(body.actions[1].targetName, 'Spammer');
  });
});
