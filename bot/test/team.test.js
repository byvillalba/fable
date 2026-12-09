import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { closeDatabase, openDatabase } from '../src/lib/core/database.js';
import { GuildRetentionStore } from '../src/lib/core/guildRetention.js';
import { TeamStore } from '../src/lib/team/index.js';

const GUILD_A = '111111111111111111';
const GUILD_B = '222222222222222222';

test('team roles stay per server and are removed with server retention', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'fable-team-'));
  const db = await openDatabase(dir);
  try {
    const store = await new TeamStore(db).load();
    assert.deepEqual(store.get(GUILD_A), {
      guildId: GUILD_A,
      roleIds: [],
      updatedAt: null,
    });

    const first = await store.update({
      guildId: GUILD_A,
      roleIds: ['role-admin', 'role-mod', 'role-admin', ''],
    });
    assert.deepEqual(first.roleIds, ['role-admin', 'role-mod']);
    assert.ok(first.updatedAt);

    await store.update({ guildId: GUILD_B, roleIds: ['role-other'] });
    assert.deepEqual(store.get(GUILD_B).roleIds, ['role-other']);
    assert.equal(store.listGuildIds().length, 2);

    const retention = new GuildRetentionStore(db);
    await retention.markLeft(GUILD_A);
    const removed = await retention.purgeExpired(
      (guildId) => store.removeForGuild(guildId),
      Date.now() + 31 * 24 * 60 * 60 * 1000,
    );
    assert.equal(removed, 1);
    assert.deepEqual(store.get(GUILD_A), {
      guildId: GUILD_A,
      roleIds: [],
      updatedAt: null,
    });
    assert.deepEqual(store.get(GUILD_B).roleIds, ['role-other']);
  } finally {
    closeDatabase(db);
    await rm(dir, { recursive: true, force: true });
  }
});

test('team tiers and member records are stored per server and cleared with retention', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'fable-team-tiers-'));
  const db = await openDatabase(dir);
  try {
    const store = await new TeamStore(db).load();
    assert.deepEqual(store.getConfig(GUILD_A).tiers, {
      enabled: true,
      categories: [
        { id: 'junior', name: 'Junior', color: '#f0b232', afterDays: 0 },
        { id: 'member', name: 'Team', color: '#5865f2', afterDays: 30 },
        { id: 'senior', name: 'Senior', color: '#ffcc4d', afterDays: 365 },
      ],
    });

    const saved = await store.saveConfig({
      guildId: GUILD_A,
      tiers: {
        enabled: true,
        categories: [
          { id: 'junior', name: 'Rookie', color: '#f0b232', afterDays: 0 },
          { id: 'member', name: 'Core', color: '#5865f2', afterDays: 21 },
          { id: 'senior', name: 'Veteran', color: '#ffcc4d', afterDays: 180 },
          { id: 'extra-1', name: 'Master', color: '#a78bfa', afterDays: 400 },
        ],
      },
    });
    assert.equal(saved.tiers.enabled, true);
    assert.deepEqual(
      saved.tiers.categories.map((category) => [category.id, category.name, category.afterDays]),
      [
        ['junior', 'Rookie', 0],
        ['member', 'Core', 21],
        ['senior', 'Veteran', 180],
        ['extra-1', 'Master', 400],
      ],
    );

    await store.ensureMembers({
      guildId: GUILD_A,
      users: [
        { id: 'user-1', roleId: 'role-mod' },
        { id: 'user-1', roleId: 'role-mod' },
      ],
    });
    const member = store.getMember(GUILD_A, 'user-1');
    assert.equal(member.tier, 'member');
    assert.equal(member.setBy, 'auto');
    assert.equal(member.roleId, 'role-mod');
    assert.ok(member.teamSince);

    const manual = await store.setMember({
      guildId: GUILD_A,
      userId: 'user-1',
      tier: 'senior',
      setBy: 'manual',
    });
    assert.equal(manual.tier, 'senior');
    assert.equal(manual.setBy, 'manual');
    assert.equal(manual.teamSince, member.teamSince);

    const reloaded = await new TeamStore(db).load();
    assert.equal(reloaded.getConfig(GUILD_A).tiers.categories[2].afterDays, 180);
    assert.equal(reloaded.getConfig(GUILD_A).tiers.categories[3].name, 'Master');
    assert.equal(reloaded.getMember(GUILD_A, 'user-1').tier, 'senior');
    assert.deepEqual(reloaded.listMembers(GUILD_A).map((entry) => entry.userId), ['user-1']);

    const retention = new GuildRetentionStore(db);
    await retention.markLeft(GUILD_A);
    await retention.purgeExpired(
      (guildId) => store.removeForGuild(guildId),
      Date.now() + 31 * 24 * 60 * 60 * 1000,
    );
    assert.deepEqual(store.getConfig(GUILD_A).tiers, {
      enabled: true,
      categories: [
        { id: 'junior', name: 'Junior', color: '#f0b232', afterDays: 0 },
        { id: 'member', name: 'Team', color: '#5865f2', afterDays: 30 },
        { id: 'senior', name: 'Senior', color: '#ffcc4d', afterDays: 365 },
      ],
    });
    assert.equal(store.getMember(GUILD_A, 'user-1'), null);
    assert.deepEqual(store.listMembers(GUILD_A), []);
  } finally {
    closeDatabase(db);
    await rm(dir, { recursive: true, force: true });
  }
});
