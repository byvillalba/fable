import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import {
  AuditLogEvent,
  ChannelType,
  PermissionsBitField,
} from 'discord.js';
import { closeDatabase, openDatabase } from '../src/lib/core/database.js';
import {
  DEFAULT_ESCALATION_ACTION,
  DEFAULT_MONITORING_LIMITS,
  TeamMonitoring,
  classifyAuditEntry,
  normalizeEscalationAction,
} from '../src/lib/monitoring/index.js';

const GUILD = '111111111111111111';
const ROLE = '222222222222222222';
const USER = '333333333333333333';
const TARGET = '444444444444444444';
const REVIEW = '555555555555555555';

async function withDatabase(run) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'fable-team-monitoring-'));
  const db = await openDatabase(dir);
  try {
    await run(db);
  } finally {
    closeDatabase(db);
    await rm(dir, { recursive: true, force: true });
  }
}

function guildFixture() {
  const role = { id: ROLE, name: 'Moderator', hexColor: '#5865f2' };
  return {
    id: GUILD,
    name: 'Monitoring Server',
    ownerId: '999999999999999999',
    roles: { cache: new Map([[ROLE, role]]) },
    members: {
      cache: new Map(),
      me: {
        permissions: new PermissionsBitField([PermissionsBitField.Flags.ViewAuditLog]),
      },
    },
    channels: { cache: new Map() },
  };
}

function escalationMember() {
  const calls = { removedRoles: [], kicks: [], bans: [] };
  const member = {
    id: USER,
    user: { id: USER, username: 'mod', bot: false },
    moderatable: true,
    kickable: true,
    bannable: true,
    roles: {
      cache: new Map([[ROLE, { id: ROLE }]]),
      remove: async (roleIds, reason) => {
        const ids = Array.isArray(roleIds) ? roleIds : [roleIds];
        calls.removedRoles.push({ roleIds: ids, reason });
        for (const roleId of ids) member.roles.cache.delete(roleId);
      },
    },
    kick: async (reason) => {
      calls.kicks.push(reason);
    },
    ban: async (options) => {
      calls.bans.push(options);
    },
  };
  return { member, calls };
}

function banEntry(id) {
  return {
    id,
    action: AuditLogEvent.MemberBanAdd,
    executorId: USER,
    targetId: TARGET,
    target: { id: TARGET, username: 'target' },
    changes: [],
    extra: null,
  };
}

test('audit entries map to the monitored action groups', () => {
  assert.deepEqual(
    classifyAuditEntry({
      action: AuditLogEvent.MemberBanAdd,
      targetId: TARGET,
      target: { id: TARGET, username: 'target' },
      changes: [],
    }),
    {
      action: 'ban',
      count: 1,
      targetId: TARGET,
      targetName: 'target',
      channelId: '',
    },
  );

  assert.deepEqual(
    classifyAuditEntry({
      action: AuditLogEvent.MessageBulkDelete,
      targetId: 'channel-1',
      target: { id: 'channel-1', name: 'general' },
      changes: [],
      extra: { count: 12 },
    }),
    {
      action: 'messageDelete',
      count: 12,
      targetId: 'channel-1',
      targetName: 'general',
      channelId: 'channel-1',
    },
  );

  assert.equal(
    classifyAuditEntry({
      action: AuditLogEvent.MemberUpdate,
      targetId: TARGET,
      changes: [{ key: 'communication_disabled_until', new: null }],
    }),
    null,
  );
  assert.equal(
    classifyAuditEntry({
      action: AuditLogEvent.MemberUpdate,
      targetId: TARGET,
      target: { id: TARGET, username: 'target' },
      changes: [{ key: 'communication_disabled_until', new: '2026-01-01T00:00:00.000Z' }],
    }).action,
    'timeout',
  );

  assert.equal(
    classifyAuditEntry({
      action: AuditLogEvent.ChannelDelete,
      targetId: 'category-1',
      target: { id: 'category-1', name: 'Team', type: ChannelType.GuildCategory },
      changes: [],
    }).action,
    'categoryDelete',
  );
  assert.equal(
    classifyAuditEntry({
      action: AuditLogEvent.ChannelDelete,
      targetId: 'channel-1',
      target: { id: 'channel-1', name: 'general', type: ChannelType.GuildText },
      changes: [],
    }).action,
    'channelDelete',
  );
  assert.equal(
    classifyAuditEntry({
      action: AuditLogEvent.MemberRoleUpdate,
      targetId: TARGET,
      target: { id: TARGET, username: 'target' },
      changes: [],
    }).action,
    'roleChange',
  );
  assert.equal(
    classifyAuditEntry({
      action: AuditLogEvent.WebhookDelete,
      targetId: 'webhook-1',
      target: { id: 'webhook-1', name: 'hook' },
      changes: [],
    }).action,
    'critical',
  );
  assert.equal(
    classifyAuditEntry({ action: AuditLogEvent.GuildUpdate, changes: [] }).action,
    'critical',
  );
});

test('monitoring settings and juniors stay per server and are removed with retention', async () => {
  await withDatabase(async (db) => {
    const monitoring = await new TeamMonitoring(db).load();
    assert.deepEqual(monitoring.getConfig(GUILD), {
      guildId: GUILD,
      enabled: false,
      reviewChannelId: '',
      autoJuniorOnAccept: false,
      escalationAction: DEFAULT_ESCALATION_ACTION,
      limits: { ...DEFAULT_MONITORING_LIMITS },
      updatedAt: null,
    });

    const saved = await monitoring.saveConfig({
      guildId: GUILD,
      enabled: true,
      reviewChannelId: REVIEW,
      autoJuniorOnAccept: true,
      escalationAction: 'ban',
      limits: { ban: 3, channelDelete: 0 },
    });
    assert.equal(saved.enabled, true);
    assert.equal(saved.reviewChannelId, REVIEW);
    assert.equal(saved.escalationAction, 'ban');
    assert.equal(saved.limits.ban, 3);
    assert.equal(saved.limits.kick, DEFAULT_MONITORING_LIMITS.kick);
    assert.equal(saved.limits.channelDelete, 0);

    await monitoring.setJunior({ guildId: GUILD, userId: USER, roleId: ROLE });
    assert.equal(monitoring.getJunior(GUILD, USER).roleId, ROLE);
    assert.equal(monitoring.listJuniors(GUILD).length, 1);

    const reloaded = await new TeamMonitoring(db).load();
    assert.equal(reloaded.getConfig(GUILD).autoJuniorOnAccept, true);
    assert.equal(reloaded.getConfig(GUILD).escalationAction, 'ban');
    assert.equal(reloaded.getConfig(GUILD).limits.ban, 3);
    assert.equal(reloaded.getConfig(GUILD).limits.channelDelete, 0);
    assert.equal(reloaded.getJunior(GUILD, USER).roleId, ROLE);
    assert.deepEqual(reloaded.listGuildIds(), [GUILD]);

    reloaded.removeForGuild(GUILD);
    assert.equal(reloaded.getConfig(GUILD).enabled, false);
    assert.equal(reloaded.getJunior(GUILD, USER), null);
    assert.deepEqual(reloaded.listGuildIds(), []);
  });
});

test('two recorded bans create one review incident and review resolves it', async () => {
  await withDatabase(async (db) => {
    const sent = [];
    let edited = null;
    let pinned = 0;
    let unpinned = 0;
    const { member, calls } = escalationMember();
    const reviewChannel = {
      id: REVIEW,
      isTextBased: () => true,
      send: async (payload) => {
        sent.push(payload);
        return {
          id: 'incident-message',
          pin: async () => {
            pinned += 1;
          },
        };
      },
      messages: {
        fetch: async () => ({
          edit: async (payload) => {
            edited = payload;
          },
          unpin: async () => {
            unpinned += 1;
          },
        }),
      },
    };
    const client = {
      channels: {
        fetch: async (id) => (id === REVIEW ? reviewChannel : null),
      },
    };
    const monitoring = await new TeamMonitoring(db, client).load();
    const guild = guildFixture();
    guild.channels.cache.set(REVIEW, reviewChannel);
    guild.members.cache.set(USER, member);
    await monitoring.saveConfig({
      guildId: GUILD,
      enabled: true,
      reviewChannelId: REVIEW,
      autoJuniorOnAccept: false,
      escalationAction: 'remove_role',
    });
    await monitoring.setJunior({ guildId: GUILD, userId: USER, roleId: ROLE });

    assert.equal(await monitoring.handleAuditEntry(banEntry('audit-1'), guild), null);
    const incident = await monitoring.handleAuditEntry(banEntry('audit-2'), guild);
    assert.equal(incident.status, 'open');
    assert.equal(incident.count, 2);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].components.length, 1);
    assert.equal(pinned, 1);
    const sentPayload = sent[0].components[0].toJSON();
    assert.equal('embeds' in sent[0], false);
    assert.match(JSON.stringify(sentPayload), /Junior action limit reached/);
    assert.match(JSON.stringify(sentPayload), /Bans/);
    assert.match(JSON.stringify(sentPayload), /remove all team roles/i);

    const duplicate = await monitoring.handleAuditEntry(banEntry('audit-2'), guild);
    assert.equal(duplicate, null);
    assert.equal(monitoring.listIncidents(GUILD).length, 1);

    const escalated = await monitoring.handleAuditEntry(banEntry('audit-3'), guild);
    assert.equal(escalated.escalationAction, 'remove_role');
    assert.match(escalated.escalationResult, /Removed the team role/);
    assert.equal(calls.removedRoles.length, 1);
    assert.deepEqual(calls.removedRoles[0].roleIds, [ROLE]);
    assert.match(calls.removedRoles[0].reason, /limit exceeded \(3 in 15 minutes\)/);
    assert.match(JSON.stringify(edited.components[0].toJSON()), /Removed the team role/);
    assert.equal(pinned, 1);
    assert.equal(monitoring.listIncidents(GUILD).length, 1);

    const afterEscalation = await monitoring.handleAuditEntry(banEntry('audit-4'), guild);
    assert.equal(afterEscalation, null);
    assert.equal(calls.removedRoles.length, 1);

    const reviewed = await monitoring.reviewIncident({
      guild,
      incidentId: incident.id,
      status: 'reviewed',
      reviewerId: 'reviewer-1',
      reviewerName: 'Reviewer',
    });
    assert.equal(reviewed.status, 'reviewed');
    assert.equal(reviewed.reviewedBy, 'reviewer-1');
    const reviewedPayload = edited.components[0].toJSON();
    assert.equal(reviewedPayload.components.some((child) => child.type === 1), false);
    assert.match(JSON.stringify(reviewedPayload), /Reviewed by Reviewer/);
    assert.equal(unpinned, 1);
  });
});

test('adds editable review limits to an existing monitoring table', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'fable-team-monitoring-'));
  const file = path.join(dir, 'fable.sqlite');
  const legacy = new DatabaseSync(file);
  legacy.exec(
    'CREATE TABLE guild_team_monitoring (' +
      "guild_id TEXT PRIMARY KEY, enabled INTEGER NOT NULL DEFAULT 0, " +
      "review_channel_id TEXT NOT NULL DEFAULT '', " +
      "auto_junior_on_accept INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL)",
  );
  legacy.exec(
    'CREATE TABLE guild_team_incidents (' +
      "id INTEGER PRIMARY KEY AUTOINCREMENT, guild_id TEXT NOT NULL, " +
      "user_id TEXT NOT NULL, role_id TEXT NOT NULL DEFAULT '', action TEXT NOT NULL, " +
      "count INTEGER NOT NULL, window_start TEXT NOT NULL, window_end TEXT NOT NULL, " +
      "details_json TEXT NOT NULL DEFAULT '[]', status TEXT NOT NULL DEFAULT 'open', " +
      "reviewed_by TEXT, reviewed_at TEXT, channel_id TEXT NOT NULL DEFAULT '', " +
      "message_id TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL)",
  );
  legacy
    .prepare(
      'INSERT INTO guild_team_monitoring (guild_id, enabled, review_channel_id, auto_junior_on_accept, updated_at) VALUES (?, ?, ?, ?, ?)',
    )
    .run(GUILD, 1, REVIEW, 0, new Date().toISOString());
  legacy.close();

  const db = await openDatabase(dir);
  try {
    const columns = db
      .prepare('PRAGMA table_info(guild_team_monitoring)')
      .all()
      .map((column) => column.name);
    assert.ok(columns.includes('limits_json'));
    assert.ok(columns.includes('escalation_action'));
    const incidentColumns = db
      .prepare('PRAGMA table_info(guild_team_incidents)')
      .all()
      .map((column) => column.name);
    assert.ok(incidentColumns.includes('escalated_at'));
    assert.ok(incidentColumns.includes('escalation_action'));
    assert.ok(incidentColumns.includes('escalation_result'));

    const monitoring = await new TeamMonitoring(db).load();
    assert.equal(monitoring.getConfig(GUILD).enabled, true);
    assert.equal(monitoring.getConfig(GUILD).escalationAction, 'none');
    assert.deepEqual(monitoring.getConfig(GUILD).limits, {
      ...DEFAULT_MONITORING_LIMITS,
    });
  } finally {
    closeDatabase(db);
    await rm(dir, { recursive: true, force: true });
  }
});

test('remove team role escalation removes every team role the member has', async () => {
  await withDatabase(async (db) => {
    const extraRole = '555555555555555555';
    const { member, calls } = escalationMember();
    member.roles.cache.set(extraRole, { id: extraRole });
    const guild = guildFixture();
    guild.roles.cache.set(extraRole, { id: extraRole, name: 'Supporter', hexColor: '#123456' });
    guild.members.cache.set(USER, member);
    const team = { get: () => ({ roleIds: [ROLE, extraRole, '666666666666666666'] }) };
    const monitoring = await new TeamMonitoring(db, null, team).load();

    const result = await monitoring.applyEscalation(
      guild,
      { userId: USER, roleId: ROLE, action: 'ban' },
      'remove_role',
      3,
    );

    assert.equal(result.ok, true);
    assert.match(result.message, /Removed 2 team roles/);
    assert.equal(calls.removedRoles.length, 1);
    assert.deepEqual(calls.removedRoles[0].roleIds, [ROLE, extraRole]);
    assert.equal(member.roles.cache.has(ROLE), false);
    assert.equal(member.roles.cache.has(extraRole), false);
  });
});

test('escalation action names are validated', () => {
  assert.equal(normalizeEscalationAction(undefined), 'none');
  assert.equal(normalizeEscalationAction('kick'), 'kick');
  assert.equal(normalizeEscalationAction('timeout'), 'none');
  assert.throws(() => normalizeEscalationAction('demote'), /Unknown escalation action/);
});

test('each escalation action calls the matching Discord action', async () => {
  await withDatabase(async (db) => {
    const recorded = [];
    const moderation = {
      recordAction: (...args) => recorded.push(args),
    };
    const monitoring = await new TeamMonitoring(db, null, null, moderation).load();
    const guild = guildFixture();
    const { member, calls } = escalationMember();
    guild.members.cache.set(USER, member);
    const incident = {
      id: 1,
      guildId: GUILD,
      userId: USER,
      roleId: ROLE,
      action: 'messageDelete',
      count: 10,
    };

    const role = await monitoring.applyEscalation(guild, incident, 'remove_role', 11);
    assert.equal(role.ok, true);
    assert.deepEqual(calls.removedRoles[0].roleIds, [ROLE]);

    const kick = await monitoring.applyEscalation(guild, incident, 'kick', 11);
    assert.equal(kick.ok, true);
    assert.equal(calls.kicks.length, 1);

    const ban = await monitoring.applyEscalation(guild, incident, 'ban', 11);
    assert.equal(ban.ok, true);
    assert.equal(calls.bans.length, 1);
    assert.match(calls.bans[0].reason, /limit exceeded \(11 in 15 minutes\)/);
    assert.deepEqual(recorded, [
      [GUILD, 'kick'],
      [GUILD, 'ban'],
    ]);
  });
});

test('a dismissed warning is not escalated by the next action', async () => {
  await withDatabase(async (db) => {
    const monitoring = await new TeamMonitoring(db).load();
    const guild = guildFixture();
    const { member, calls } = escalationMember();
    guild.members.cache.set(USER, member);
    await monitoring.saveConfig({
      guildId: GUILD,
      enabled: true,
      escalationAction: 'ban',
      limits: { ban: 1 },
    });
    await monitoring.setJunior({ guildId: GUILD, userId: USER, roleId: ROLE });

    const warning = await monitoring.handleAuditEntry(banEntry('dismiss-1'), guild);
    assert.equal(warning.status, 'open');
    await monitoring.reviewIncident({
      guild,
      incidentId: warning.id,
      status: 'dismissed',
      reviewerId: 'reviewer-1',
      reviewerName: 'Reviewer',
    });

    const after = await monitoring.handleAuditEntry(banEntry('dismiss-2'), guild);
    assert.equal(after, null);
    assert.equal(calls.bans.length, 0);
    assert.equal(monitoring.getIncident(GUILD, warning.id).escalatedAt, null);
  });
});

test('a zero review limit opens an incident on the first action', async () => {
  await withDatabase(async (db) => {
    const monitoring = await new TeamMonitoring(db).load();
    const guild = guildFixture();
    await monitoring.saveConfig({
      guildId: GUILD,
      enabled: true,
      limits: { ban: 0 },
    });
    await monitoring.setJunior({ guildId: GUILD, userId: USER, roleId: ROLE });

    const incident = await monitoring.handleAuditEntry(banEntry('first-ban'), guild);
    assert.equal(incident.action, 'ban');
    assert.equal(incident.count, 1);
    assert.equal(incident.status, 'open');
  });
});

test('junior activity returns only that member\'s newest recorded actions', async () => {
  await withDatabase(async (db) => {
    const monitoring = await new TeamMonitoring(db).load();
    const base = Date.UTC(2026, 0, 1, 12, 0, 0);

    for (let index = 0; index < 25; index += 1) {
      monitoring.recordEvent({
        guildId: GUILD,
        userId: USER,
        action: 'ban',
        targetId: TARGET,
        targetName: `Target ${index}`,
        auditEntryId: `activity-${index}`,
        createdAt: new Date(base + index * 60_000).toISOString(),
      });
    }
    monitoring.recordEvent({
      guildId: GUILD,
      userId: 'another-user',
      action: 'kick',
      auditEntryId: 'another-user-action',
      createdAt: new Date(base + 30 * 60_000).toISOString(),
    });

    const recent = monitoring.listRecentEvents(GUILD, USER);
    assert.equal(recent.length, 20);
    assert.equal(recent[0].targetName, 'Target 24');
    assert.equal(recent.at(-1).targetName, 'Target 5');
    assert.equal(recent.some((event) => event.userId === 'another-user'), false);
    assert.equal(monitoring.listRecentEvents(GUILD, USER, 5).length, 5);

    await monitoring.saveConfig({ guildId: GUILD, enabled: true });
    await monitoring.setJunior({ guildId: GUILD, userId: USER, roleId: ROLE });
    await monitoring.recordFableAction({
      guild: guildFixture(),
      actorId: USER,
      action: 'kick',
      targetId: TARGET,
      targetName: 'Named target',
      auditEntryId: 'fable:test',
    });
    assert.equal(monitoring.listRecentEvents(GUILD, USER)[0].targetName, 'Named target');
  });
});

test('automatic junior assignment only runs when monitoring and the option are both on', async () => {
  await withDatabase(async (db) => {
    const monitoring = await new TeamMonitoring(db).load();
    const guild = guildFixture();

    assert.equal(
      await monitoring.assignFromApplication({ guild, userId: USER, roleId: ROLE }),
      null,
    );

    await monitoring.saveConfig({
      guildId: GUILD,
      enabled: true,
      autoJuniorOnAccept: false,
    });
    assert.equal(
      await monitoring.assignFromApplication({ guild, userId: USER, roleId: ROLE }),
      null,
    );

    await monitoring.saveConfig({ guildId: GUILD, autoJuniorOnAccept: true });
    const junior = await monitoring.assignFromApplication({
      guild,
      userId: USER,
      roleId: ROLE,
    });
    assert.equal(junior.roleId, ROLE);

    await monitoring.saveConfig({ guildId: GUILD, enabled: false });
    await monitoring.clearJunior(GUILD, USER);
    assert.equal(
      await monitoring.assignFromApplication({ guild, userId: USER, roleId: ROLE }),
      null,
    );
  });
});
