import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { PermissionsBitField } from 'discord.js';
import { closeDatabase, openDatabase } from '../src/lib/core/database.js';
import { GuildRetentionStore, RETENTION_MS } from '../src/lib/core/guildRetention.js';
import {
  JoinRolesStore,
  analyzeJoinRoles,
  hasMembershipScreening,
} from '../src/lib/joinRoles/index.js';

const GUILD_A = '111111111111111111';
const GUILD_B = '333333333333333333';

async function withDatabase(run) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'fable-join-roles-'));
  const db = await openDatabase(dir);
  try {
    await run(db);
  } finally {
    closeDatabase(db);
    await rm(dir, { recursive: true, force: true });
  }
}

function fakeGuild() {
  const admin = {
    id: 'role-admin',
    name: 'Admin',
    managed: false,
    position: 6,
    hexColor: '#ff0000',
    permissions: new PermissionsBitField([PermissionsBitField.Flags.Administrator]),
  };
  const member = {
    id: 'role-member',
    name: 'Member',
    managed: false,
    position: 2,
    hexColor: '#00ff00',
    permissions: new PermissionsBitField([]),
  };
  const tooHigh = {
    id: 'role-high',
    name: 'Too High',
    managed: false,
    position: 20,
    hexColor: '#000000',
    permissions: new PermissionsBitField([PermissionsBitField.Flags.KickMembers]),
  };
  return {
    id: GUILD_A,
    features: ['MEMBER_VERIFICATION_GATE_ENABLED'],
    roles: { cache: new Map([admin, member, tooHigh].map((role) => [role.id, role])) },
    members: {
      me: {
        permissions: new PermissionsBitField([PermissionsBitField.Flags.ManageRoles]),
        roles: { highest: { position: 10 } },
      },
    },
  };
}

test('stores join rules per server and removes them with server retention', async () => {
  await withDatabase(async (db) => {
    const store = new JoinRolesStore(db);
    assert.deepEqual(store.get(GUILD_A), {
      guildId: GUILD_A,
      enabled: false,
      rules: [],
      waitForScreening: true,
      recheck: { enabled: true, intervalMinutes: 5, lastRecheckAt: null },
    });

    await store.update({
      guildId: GUILD_A,
      enabled: true,
      waitForScreening: false,
      recheck: { enabled: false, intervalMinutes: 30 },
      rules: [
        { roleIds: ['role-member', 'role-member', 'role-admin'] },
        { id: 'rule-two', enabled: false, roleIds: ['role-member'], waitSeconds: 12 },
      ],
    });
    const saved = store.get(GUILD_A);
    assert.equal(saved.enabled, true);
    assert.equal(saved.waitForScreening, false);
    assert.deepEqual(saved.recheck, {
      enabled: false,
      intervalMinutes: 30,
      lastRecheckAt: null,
    });
    assert.deepEqual(saved.rules, [
      { id: 'rule-1', enabled: true, roleIds: ['role-member', 'role-admin'], waitSeconds: 5 },
      { id: 'rule-two', enabled: false, roleIds: ['role-member'], waitSeconds: 12 },
    ]);
    assert.deepEqual(store.listGuildIds(), [GUILD_A]);

    const reopened = new JoinRolesStore(db);
    await reopened.load();
    assert.equal(reopened.get(GUILD_A).enabled, true);
    assert.deepEqual(reopened.get(GUILD_A).rules, saved.rules);
    assert.deepEqual(reopened.get(GUILD_A).recheck, saved.recheck);

    assert.equal(store.get(GUILD_B).enabled, false);
    const retention = new GuildRetentionStore(db);
    await retention.markLeft(GUILD_A);
    const removed = await retention.purgeExpired(
      (guildId) => store.removeForGuild(guildId),
      Date.now() + RETENTION_MS + 1000,
    );
    assert.equal(removed, 1);
    assert.deepEqual(store.listGuildIds(), []);
  });
});

test('keeps two rules with three roles and clamps the wait time', async () => {
  await withDatabase(async (db) => {
    const store = new JoinRolesStore(db);
    await store.update({
      guildId: GUILD_A,
      rules: [
        { id: 'a', roleIds: ['role-1', 'role-2', 'role-3', 'role-4'], waitSeconds: -5 },
        { id: 'b', roleIds: ['role-2'], waitSeconds: 99 },
        { id: 'c', roleIds: [], waitSeconds: 0 },
        { id: 'd', roleIds: ['role-3'], waitSeconds: 7 },
      ],
    });

    const rules = store.get(GUILD_A).rules;
    assert.equal(rules.length, 2);
    assert.deepEqual(rules[0].roleIds, ['role-1', 'role-2', 'role-3']);
    assert.equal(rules[0].waitSeconds, 0);
    assert.equal(rules[1].waitSeconds, 30);
  });
});

test('migrates the old single rule and does not restore it later', async () => {
  await withDatabase(async (db) => {
    db.prepare(
      `INSERT INTO guild_join_roles (guild_id, enabled, roles_json, wait_for_screening, updated_at)
       VALUES (?, 1, ?, 0, ?)`,
    ).run(GUILD_A, JSON.stringify(['role-member', 'role-admin']), new Date().toISOString());

    const store = new JoinRolesStore(db);
    await store.load();
    const migrated = store.get(GUILD_A);
    assert.equal(migrated.enabled, true);
    assert.equal(migrated.waitForScreening, false);
    assert.deepEqual(migrated.rules, [
      { id: 'rule-1', enabled: true, roleIds: ['role-member', 'role-admin'], waitSeconds: 5 },
    ]);

    await store.update({ guildId: GUILD_A, rules: [] });
    const reopened = new JoinRolesStore(db);
    await reopened.load();
    assert.deepEqual(reopened.get(GUILD_A).rules, []);
  });
});

test('stores the missed-join check and starts fresh when it is re-enabled', async () => {
  await withDatabase(async (db) => {
    const store = new JoinRolesStore(db);
    await store.update({
      guildId: GUILD_A,
      enabled: true,
      rules: [{ id: 'a', roleIds: ['role-member'], waitSeconds: 5 }],
      recheck: { enabled: true, intervalMinutes: 15 },
    });

    assert.deepEqual(store.get(GUILD_A).recheck, {
      enabled: true,
      intervalMinutes: 15,
      lastRecheckAt: null,
    });

    const marked = store.markRecheck(GUILD_A, new Date('2026-11-27T10:00:00.000Z'));
    assert.equal(marked, '2026-11-27T10:00:00.000Z');
    assert.equal(store.get(GUILD_A).recheck.lastRecheckAt, marked);

    await store.update({ guildId: GUILD_A, recheck: { enabled: false } });
    assert.equal(store.get(GUILD_A).recheck.enabled, false);
    assert.equal(store.get(GUILD_A).recheck.lastRecheckAt, marked);

    await store.update({ guildId: GUILD_A, recheck: { enabled: true } });
    assert.deepEqual(store.get(GUILD_A).recheck, {
      enabled: true,
      intervalMinutes: 15,
      lastRecheckAt: null,
    });

    const reopened = new JoinRolesStore(db);
    await reopened.load();
    assert.deepEqual(reopened.get(GUILD_A).recheck, {
      enabled: true,
      intervalMinutes: 15,
      lastRecheckAt: null,
    });
  });
});

test('analyzes dangerous permissions without blocking the roles', () => {
  const guild = fakeGuild();
  const result = analyzeJoinRoles(guild, ['role-admin', 'role-member', 'missing-role']);

  assert.equal(hasMembershipScreening(guild), true);
  assert.deepEqual(result.roles.map((role) => role.id), ['role-admin', 'role-member']);
  assert.deepEqual(result.invalidRoleIds, ['missing-role']);
  assert.deepEqual(result.roles[0].dangerousPermissions, ['Administrator']);
  assert.equal(result.roles[0].assignable, true);
  assert.ok(result.warnings.some((warning) => warning.includes('Administrator')));
  assert.deepEqual(result.roles[1].dangerousPermissions, []);

  const tooHigh = analyzeJoinRoles(guild, ['role-high']);
  assert.equal(tooHigh.roles[0].assignable, false);
  assert.ok(tooHigh.warnings.some((warning) => warning.includes('cannot assign')));
});
