import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { closeDatabase, openDatabase, writeAppState } from '../src/lib/core/database.js';
import { ActionStore } from '../src/lib/actions/index.js';
import {
  InviteStatsStore,
  InviteStore,
  renderInviteEmbed,
  renderInviteNodes,
} from '../src/lib/invites/index.js';
import { SettingsStore } from '../src/lib/settings/index.js';
import { WelcomeStore } from '../src/lib/welcome/index.js';

const GUILD_A = '111111111111111111';
const GUILD_B = '333333333333333333';
const CHANNEL_A = '222222222222222222';

async function withDatabase(run) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'fable-guild-'));
  const db = await openDatabase(dir);
  try {
    await run(db);
  } finally {
    closeDatabase(db);
    await rm(dir, { recursive: true, force: true });
  }
}

test('welcome messages are stored per server', async () => {
  await withDatabase(async (db) => {
    const store = new WelcomeStore(db);
    await store.load();

    assert.equal(store.hasMessage(GUILD_A), false);
    await store.update(GUILD_A, { mode: 'embed', message: 'Welcome to A', enabled: true });

    assert.equal(store.get(GUILD_A).message, 'Welcome to A');
    assert.equal(store.hasMessage(GUILD_A), true);
    assert.equal(store.hasMessage(GUILD_B), false);

    const reopened = new WelcomeStore(db);
    await reopened.load();
    assert.equal(reopened.get(GUILD_A).message, 'Welcome to A');
    assert.equal(reopened.hasMessage(GUILD_B), false);
  });
});

test('the old bot-wide welcome message stays as fallback', async () => {
  await withDatabase(async (db) => {
    writeAppState(db, 'welcome', {
      enabled: true,
      mode: 'embed',
      message: 'Old welcome',
      embed: null,
      nodes: [],
      buttons: [],
      select: null,
    });

    const store = new WelcomeStore(db);
    await store.load();
    assert.equal(store.get(GUILD_A).message, 'Old welcome');

    await store.clear(GUILD_A);
    assert.equal(store.hasMessage(GUILD_A), false);
    assert.equal(store.get(GUILD_B).message, 'Old welcome');
  });
});

test('invite settings are stored per server', async () => {
  await withDatabase(async (db) => {
    const store = new InviteStore(db);
    await store.load();

    assert.equal(store.get(GUILD_B).enabled, false);
    await store.update(GUILD_A, {
      enabled: true,
      channelId: CHANNEL_A,
      message: '{user} joined',
    });

    assert.equal(store.get(GUILD_A).enabled, true);
    assert.equal(store.get(GUILD_A).guildId, GUILD_A);
    assert.equal(store.get(GUILD_B).enabled, false);

    await store.removeForGuild(GUILD_A);
    assert.equal(store.get(GUILD_A).enabled, false);
    assert.deepEqual(store.listGuildIds(), []);
  });
});

test('invite log messages can be embeds or components', async () => {
  const member = {
    id: '444444444444444444',
    user: { username: 'newmember' },
    guild: { name: 'Test Server', memberCount: 42 },
  };
  const invite = { code: 'aBc123', inviter: { id: '5', username: 'ana', globalName: 'Ana' } };

  await withDatabase(async (db) => {
    const store = new InviteStore(db);
    await store.load();

    await store.update(GUILD_A, {
      channelId: CHANNEL_A,
      mode: 'embed',
      message: '{user} joined',
      embed: {
        title: 'Welcome to {server}',
        description: 'Invited by {inviterName} · {inviteCount} invites',
        color: '#112233',
      },
      buttons: [],
      select: null,
      nodes: [],
    });

    assert.equal(store.get(GUILD_A).mode, 'embed');
    assert.equal(store.hasMessage(GUILD_A), true);
    const embed = renderInviteEmbed(store.get(GUILD_A).embed, member, invite, 12);
    assert.equal(embed.title, 'Welcome to Test Server');
    assert.equal(embed.description, 'Invited by Ana · 12 invites');

    await store.update(GUILD_A, {
      mode: 'components',
      message: '',
      embed: null,
      buttons: [],
      select: null,
      nodes: [
        {
          type: 'container',
          accentColor: '',
          spoiler: false,
          items: [{ type: 'content', content: '{user} joined **{server}**', button: null }],
        },
      ],
    });

    assert.equal(store.get(GUILD_A).mode, 'components');
    const nodes = renderInviteNodes(store.get(GUILD_A).nodes, member, invite);
    assert.equal(nodes[0].items[0].content, `<@${member.id}> joined **Test Server**`);

    await store.clearMessage(GUILD_A);
    assert.equal(store.hasMessage(GUILD_A), false);
    assert.equal(store.get(GUILD_A).mode, null);
    assert.equal(store.get(GUILD_A).enabled, false);
    assert.equal(store.get(GUILD_A).channelId, CHANNEL_A);
  });
});

test('invite counts are aggregated per inviter and day', async () => {
  await withDatabase(async (db) => {
    const stats = new InviteStatsStore(db);
    const today = new Date();
    const yesterday = new Date(today.getTime() - 24 * 60 * 60 * 1000);
    const old = new Date(today.getTime() - 40 * 24 * 60 * 60 * 1000);

    const ana = { id: 'inviter-a', globalName: 'Ana' };
    const ben = { id: 'inviter-b', username: 'ben' };

    stats.record(GUILD_A, ana, { id: 'member-1' }, today);
    stats.record(GUILD_A, ana, { id: 'member-2' }, today);
    stats.record(GUILD_A, ben, { id: 'member-3' }, yesterday);
    stats.record(GUILD_A, ben, { id: 'member-4' }, old);

    assert.equal(stats.count(GUILD_A), 4);

    assert.deepEqual(stats.leaderboard(GUILD_A, 'day'), [
      { userId: 'inviter-a', name: 'Ana', invites: 2 },
    ]);
    assert.deepEqual(stats.leaderboard(GUILD_A, 'week'), [
      { userId: 'inviter-a', name: 'Ana', invites: 2 },
      { userId: 'inviter-b', name: 'ben', invites: 1 },
    ]);
    assert.deepEqual(stats.leaderboard(GUILD_A, 'all'), [
      { userId: 'inviter-a', name: 'Ana', invites: 2 },
      { userId: 'inviter-b', name: 'ben', invites: 2 },
    ]);

    stats.prune(GUILD_A, 7);
    assert.equal(stats.count(GUILD_A), 3);
    assert.deepEqual(stats.leaderboard(GUILD_A, 'all'), [
      { userId: 'inviter-a', name: 'Ana', invites: 2 },
      { userId: 'inviter-b', name: 'ben', invites: 1 },
    ]);

    assert.equal(stats.clear(GUILD_A), 2);
    assert.equal(stats.count(GUILD_A), 0);
    assert.deepEqual(stats.leaderboard(GUILD_A, 'all'), []);
  });
});

test('a member who joins again is not counted twice', async () => {
  await withDatabase(async (db) => {
    const stats = new InviteStatsStore(db);
    const ana = { id: 'inviter-a', globalName: 'Ana' };
    const member = { id: 'member-1' };

    assert.equal(stats.record(GUILD_A, ana, member), 1);
    assert.equal(stats.record(GUILD_A, ana, member), 0);
    assert.equal(stats.record(GUILD_A, ana, member), 0);

    assert.equal(stats.count(GUILD_A), 1);
    assert.deepEqual(stats.leaderboard(GUILD_A, 'all'), [
      { userId: 'inviter-a', name: 'Ana', invites: 1 },
    ]);

    // Another server counts its own first join of the same user.
    assert.equal(stats.record(GUILD_B, ana, member), 1);
    assert.equal(stats.count(GUILD_B), 1);

    // Deleting all records also clears the memory, so the next join counts.
    assert.equal(stats.clear(GUILD_A), 1);
    assert.equal(stats.count(GUILD_A), 0);
    assert.equal(stats.record(GUILD_A, ana, member), 1);
    assert.equal(stats.count(GUILD_A), 1);
  });
});

test('member rows survive pruning and are removed with the server data', async () => {
  await withDatabase(async (db) => {
    const stats = new InviteStatsStore(db);
    const old = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000);

    stats.record(GUILD_A, { id: 'inviter-a' }, { id: 'member-1' }, old);
    stats.prune(GUILD_A, 7);

    assert.equal(stats.count(GUILD_A), 0);
    assert.deepEqual(stats.listGuildIds(), [GUILD_A]);
    assert.equal(stats.record(GUILD_A, { id: 'inviter-a' }, { id: 'member-1' }), 0);

    stats.removeForGuild(GUILD_A);
    assert.deepEqual(stats.listGuildIds(), []);
  });
});

test('disabling invite counting turns the leaderboard off', async () => {
  await withDatabase(async (db) => {
    const store = new InviteStore(db);
    await store.load();

    await store.update(GUILD_A, {
      channelId: CHANNEL_A,
      mode: 'embed',
      message: '{user} joined',
      trackingEnabled: true,
      leaderboardPeriod: 'month',
    });
    await store.update(GUILD_A, {
      trackingEnabled: false,
      leaderboardPeriod: 'all',
    });

    assert.equal(store.get(GUILD_A).trackingEnabled, false);
    assert.equal(store.get(GUILD_A).leaderboardPeriod, 'off');
  });
});

test('invite tracking settings survive message deletion', async () => {
  await withDatabase(async (db) => {
    const store = new InviteStore(db);
    await store.load();

    await store.update(GUILD_A, {
      channelId: CHANNEL_A,
      mode: 'embed',
      message: '{user} joined',
      trackingEnabled: true,
      retentionDays: 90,
      leaderboardPeriod: 'month',
    });
    assert.equal(store.get(GUILD_A).trackingEnabled, true);
    assert.equal(store.get(GUILD_A).retentionDays, 90);
    assert.equal(store.get(GUILD_A).leaderboardPeriod, 'month');

    await store.clearMessage(GUILD_A);
    assert.equal(store.get(GUILD_A).trackingEnabled, true);
    assert.equal(store.get(GUILD_A).retentionDays, 90);
    assert.equal(store.get(GUILD_A).leaderboardPeriod, 'month');
  });
});

test('general settings are stored per server', async () => {
  await withDatabase(async (db) => {
    const store = new SettingsStore(db);
    await store.load();

    await store.update(GUILD_A, { confirmBeforeSend: true, modules: { team: false } });
    assert.equal(store.get(GUILD_A).confirmBeforeSend, true);
    assert.deepEqual(store.get(GUILD_A).modules, { team: false, content: true });
    assert.equal('channelId' in store.get(GUILD_A), false);
    assert.equal(store.get(GUILD_B).confirmBeforeSend, false);
    assert.deepEqual(store.get(GUILD_B).modules, { team: true, content: true });

    const reopened = new SettingsStore(db);
    await reopened.load();
    assert.deepEqual(reopened.get(GUILD_A).modules, { team: false, content: true });
  });
});

test('the /setup settings default to the Manage Server rule', async () => {
  await withDatabase(async (db) => {
    const store = new SettingsStore(db);
    await store.load();

    assert.deepEqual(store.get(GUILD_A).setup, { enabled: true, roleIds: [] });

    await store.update(GUILD_A, { setup: { enabled: false, roleIds: ['111', GUILD_B, GUILD_B, ''] } });
    assert.deepEqual(store.get(GUILD_A).setup, { enabled: false, roleIds: [GUILD_B] });
    assert.deepEqual(store.get(GUILD_B).setup, { enabled: true, roleIds: [] });

    const reopened = new SettingsStore(db);
    await reopened.load();
    assert.deepEqual(reopened.get(GUILD_A).setup, { enabled: false, roleIds: [GUILD_B] });
  });
});

test('an old settings row without setup keeps the default', async () => {
  await withDatabase(async (db) => {
    writeAppState(db, `settings:${GUILD_A}`, {
      guildId: GUILD_A,
      confirmBeforeSend: true,
      modules: { team: false, content: true },
    });

    const store = new SettingsStore(db);
    await store.load();

    assert.equal(store.get(GUILD_A).confirmBeforeSend, true);
    assert.deepEqual(store.get(GUILD_A).modules, { team: false, content: true });
    assert.deepEqual(store.get(GUILD_A).setup, { enabled: true, roleIds: [] });
  });
});

test('at most ten roles may use the /setup command', async () => {
  await withDatabase(async (db) => {
    const store = new SettingsStore(db);
    await store.load();

    const roleIds = Array.from({ length: 14 }, (_, index) => String(200000000000000000n + BigInt(index)));
    await store.update(GUILD_A, { setup: { roleIds } });

    assert.equal(store.get(GUILD_A).setup.roleIds.length, 10);
    assert.deepEqual(store.get(GUILD_A).setup.roleIds, roleIds.slice(0, 10));
  });
});

test('retention removes the team link and team channel with the settings', async () => {
  await withDatabase(async (db) => {
    const store = new SettingsStore(db);
    await store.load();

    await store.update(GUILD_A, {
      access: {
        restricted: true,
        roles: [],
        users: [],
        teamLink: {
          token: 'abcdefghijklmnop1234',
          createdAt: Date.now(),
          expiresAt: Date.now() + 24 * 60 * 60 * 1000,
        },
        teamChannel: {
          enabled: true,
          channelId: CHANNEL_A,
          messageId: '999999999999999999',
          autoRenew: true,
          joinBase: 'https://connect.example.com',
        },
      },
    });
    assert.equal(store.get(GUILD_A).access.teamChannel.enabled, true);

    await store.removeForGuild(GUILD_A);
    const removed = store.get(GUILD_A).access;
    assert.equal(removed.teamLink, null);
    assert.equal(removed.teamChannel.enabled, false);
    assert.equal(removed.teamChannel.channelId, null);
    assert.equal(removed.teamChannel.messageId, null);
  });
});

test('actions are only listed for their own server', async () => {
  await withDatabase(async (db) => {
    const store = new ActionStore(db);
    await store.load();

    const action = await store.create(GUILD_A, {
      name: 'Rules',
      type: 'message',
      message: { content: 'Read the rules', embed: null },
    });
    assert.equal(action.guildId, GUILD_A);
    assert.equal(store.list(GUILD_A).length, 1);
    assert.equal(store.list(GUILD_B).length, 0);
    assert.equal(store.belongsTo(action.id, GUILD_A), true);
    assert.equal(store.belongsTo(action.id, GUILD_B), false);

    await store.removeForGuild(GUILD_A);
    assert.equal(store.list(GUILD_A).length, 0);
  });
});

test('the mention reaction is stored per server and survives a reload', async () => {
  await withDatabase(async (db) => {
    const store = new SettingsStore(db);
    await store.load();

    assert.deepEqual(store.get(GUILD_A).mentionReaction, {
      enabled: false,
      emoji: '👋',
    });

    await store.update(GUILD_A, {
      mentionReaction: { enabled: true, emoji: '🔥' },
    });
    assert.deepEqual(store.get(GUILD_A).mentionReaction, {
      enabled: true,
      emoji: '🔥',
    });
    assert.deepEqual(store.get(GUILD_B).mentionReaction, {
      enabled: false,
      emoji: '👋',
    });

    const reopened = new SettingsStore(db);
    await reopened.load();
    assert.deepEqual(reopened.get(GUILD_A).mentionReaction, {
      enabled: true,
      emoji: '🔥',
    });
  });
});

test('an old settings row without a mention reaction keeps the default', async () => {
  await withDatabase(async (db) => {
    writeAppState(db, `settings:${GUILD_A}`, {
      guildId: GUILD_A,
      confirmBeforeSend: true,
      modules: { team: false, content: true },
    });

    const store = new SettingsStore(db);
    await store.load();

    assert.deepEqual(store.get(GUILD_A).mentionReaction, {
      enabled: false,
      emoji: '👋',
    });
  });
});
