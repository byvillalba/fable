import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BotOwnerStore,
  MODULE_IDS,
  evaluateAccess,
  normalizeAccess,
  normalizeModules,
  ruleModules,
} from '../src/lib/core/dashboardAccess.js';

test('normalizeAccess keeps known modules and drops everything else', () => {
  const access = normalizeAccess({
    restricted: true,
    roles: [
      { roleId: '123456789012345678', modules: ['welcome', 'nope', 'welcome', 'invites'] },
      { roleId: 'not-a-snowflake', modules: ['welcome'] },
    ],
    users: [{ userId: '987654321098765432', modules: ['messages', 42] }],
  });

  assert.equal(access.restricted, true);
  // The old one-role shape still loads, normalized to a role list.
  assert.deepEqual(access.roles, [
    { roleIds: ['123456789012345678'], modules: ['welcome', 'invites'] },
  ]);
  assert.deepEqual(access.users, [{ userId: '987654321098765432', modules: ['messages'] }]);
  assert.deepEqual(access.teamChannel, {
    enabled: false,
    channelId: null,
    messageId: null,
    autoRenew: false,
    joinBase: null,
  });
});

test('normalizeAccess keeps the fallback when a field is missing', () => {
  const fallback = {
    restricted: true,
    roles: [{ roleId: '123456789012345678', modules: ['team'] }],
    users: [],
  };
  const access = normalizeAccess(
    { users: [{ userId: '987654321098765432', modules: ['actions'] }] },
    fallback,
  );

  assert.equal(access.restricted, true);
  assert.deepEqual(access.roles, [
    { roleIds: ['123456789012345678'], modules: ['team'] },
  ]);
  assert.deepEqual(access.users, [
    { userId: '987654321098765432', modules: ['actions'] },
  ]);
});

test('one role rule can cover several roles with the same areas', () => {
  const access = normalizeAccess({
    restricted: true,
    roles: [
      {
        roleIds: ['111111111111111111', '222222222222222222', '111111111111111111'],
        modules: ['welcome'],
      },
      { roleIds: ['333333333333333333'], modules: ['moderation'] },
    ],
  });

  assert.deepEqual(access.roles, [
    { roleIds: ['111111111111111111', '222222222222222222'], modules: ['welcome'] },
    { roleIds: ['333333333333333333'], modules: ['moderation'] },
  ]);
  assert.deepEqual(ruleModules(access, { roleIds: ['222222222222222222'] }), ['welcome']);
});

test('normalizeModules follows the dashboard order', () => {
  assert.deepEqual(normalizeModules(['actions', 'welcome']), ['welcome', 'actions']);
});

test('only the server owner always gets every area', () => {
  const access = { restricted: true, roles: [], users: [] };
  assert.deepEqual(evaluateAccess({ access, isGuildOwner: true }), {
    allowed: true,
    modules: [...MODULE_IDS],
    source: 'owner',
  });

  // Bot owners get the admin dashboard, not every customer's server data.
  assert.equal(evaluateAccess({ access, isBotOwner: true }).allowed, false);
});

test('roles and users add up without duplicates', () => {
  const access = {
    restricted: true,
    roles: [{ roleIds: ['111111111111111111'], modules: ['welcome', 'invites'] }],
    users: [{ userId: '222222222222222222', modules: ['applications', 'welcome'] }],
  };

  assert.deepEqual(
    ruleModules(access, { userId: '222222222222222222', roleIds: ['111111111111111111'] }),
    ['welcome', 'invites', 'applications'],
  );

  const decided = evaluateAccess({ access, userId: '222222222222222222', roleIds: [] });
  assert.equal(decided.allowed, true);
  assert.equal(decided.source, 'rule');
  assert.deepEqual(decided.modules, ['welcome', 'applications']);
});

test('a user rule works without any Discord role', () => {
  const access = {
    restricted: true,
    roles: [],
    users: [{ userId: '222222222222222222', modules: ['monitoring'] }],
  };

  assert.deepEqual(ruleModules(access, { userId: '222222222222222222' }), ['monitoring']);
});

test('restricted servers deny members without a rule', () => {
  const decided = evaluateAccess({
    access: { restricted: true },
    userId: '333333333333333333',
    roleIds: ['444444444444444444'],
  });

  assert.deepEqual(decided, { allowed: false, modules: [], source: 'none' });
});

test('unrestricted servers leave the decision to Manage Server', () => {
  const decided = evaluateAccess({ access: { restricted: false }, userId: '333333333333333333' });
  assert.deepEqual(decided, { allowed: false, modules: [], source: 'manage-server' });
});

function fakeDatabase() {
  const rows = new Map();
  return {
    rows,
    prepare() {
      return {
        run: (key, value) => {
          rows.set(key, value);
        },
        get: (key) => (rows.has(key) ? { value: rows.get(key) } : undefined),
        all: () => [],
      };
    },
  };
}

test('a co-owner is stored, listed and removed', async () => {
  const db = fakeDatabase();
  const store = new BotOwnerStore(db);
  store.add('123456789012345678');
  store.add('123456789012345678');
  assert.deepEqual(store.list(), ['123456789012345678']);

  const reloaded = new BotOwnerStore(db);
  await reloaded.load();
  assert.deepEqual(reloaded.list(), ['123456789012345678']);

  reloaded.remove('123456789012345678');
  assert.deepEqual(reloaded.list(), []);
  assert.deepEqual(new BotOwnerStore(db).list(), []);
});

test('an invalid owner id is rejected', () => {
  const store = new BotOwnerStore(fakeDatabase());
  assert.throws(() => store.add('not-an-id'), /Discord user ID/);
  assert.throws(() => store.add('123'), /Discord user ID/);
});
