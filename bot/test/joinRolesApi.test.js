import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { once } from 'node:events';
import test from 'node:test';
import { PermissionsBitField } from 'discord.js';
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

async function withServer(run) {
  const adminRole = {
    id: 'role-admin',
    name: 'Admin',
    managed: false,
    position: 5,
    hexColor: '#ff0000',
    permissions: new PermissionsBitField([PermissionsBitField.Flags.Administrator]),
  };
  const memberRole = {
    id: 'role-member',
    name: 'Member',
    managed: false,
    position: 2,
    hexColor: '#00ff00',
    permissions: new PermissionsBitField([]),
  };
  const guild = {
    id: '1',
    name: 'One',
    features: ['MEMBER_VERIFICATION_GATE_ENABLED'],
    roles: { cache: new Map([adminRole, memberRole].map((role) => [role.id, role])) },
    members: {
      me: {
        permissions: new PermissionsBitField([PermissionsBitField.Flags.ManageRoles]),
        roles: { highest: { position: 10 } },
      },
    },
  };
  let config = {
    guildId: '1',
    enabled: false,
    rules: [],
    waitForScreening: true,
    recheck: { enabled: true, intervalMinutes: 5, lastRecheckAt: null },
  };
  let recheckCalls = 0;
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
    joinRoles: {
      get: () => ({
        ...config,
        rules: config.rules.map((rule) => ({ ...rule, roleIds: [...rule.roleIds] })),
      }),
      update: async (next) => {
        config = {
          ...config,
          ...next,
          recheck: next.recheck
            ? { ...config.recheck, ...next.recheck }
            : config.recheck,
          rules:
            next.rules === undefined
              ? config.rules
              : next.rules.map((rule) => ({ ...rule, roleIds: [...rule.roleIds] })),
        };
        return config;
      },
    },
    get recheckCalls() {
      return recheckCalls;
    },
    runJoinRoleRecheck: async () => {
      recheckCalls += 1;
      return { checked: 42, added: 2, rolesAdded: 3, at: new Date().toISOString() };
    },
    version: 'test',
  };
  const server = createApiServer(context);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  try {
    await run(`http://127.0.0.1:${port}`, context);
  } finally {
    server.close();
    await once(server, 'close');
  }
}

async function request(base, token, options = {}, path = '/api/guilds/1/join-roles') {
  const auth = token ? { Authorization: `Bearer ${token}` } : {};
  return fetch(`${base}${path}`, {
    ...options,
    headers: { ...(options.headers || {}), ...auth },
  });
}

test('join roles require a session and warn without blocking dangerous roles', async () => {
  await withServer(async (base) => {
    const anonymous = await request(base);
    assert.equal(anonymous.status, 401);

    const foreign = await request(base, sessionToken(['2']));
    assert.equal(foreign.status, 403);

    const own = await request(base, sessionToken(['1']));
    assert.equal(own.status, 200);
    const before = await own.json();
    assert.equal(before.joinRoles.screeningAvailable, true);
    assert.deepEqual(before.joinRoles.warnings, []);
    assert.deepEqual(before.joinRoles.recheck, {
      enabled: true,
      intervalMinutes: 5,
      lastRecheckAt: null,
    });

    const saved = await request(base, sessionToken(['1']), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        enabled: true,
        roleIds: ['role-admin'],
        waitForScreening: true,
        recheck: { enabled: false, intervalMinutes: 60 },
      }),
    });
    assert.equal(saved.status, 200);
    const payload = await saved.json();
    assert.equal(payload.joinRoles.enabled, true);
    assert.deepEqual(payload.joinRoles.recheck, {
      enabled: false,
      intervalMinutes: 60,
      lastRecheckAt: null,
    });
    assert.deepEqual(payload.joinRoles.roleIds, ['role-admin']);
    assert.deepEqual(payload.joinRoles.rules, [
      { id: 'rule-1', enabled: true, roleIds: ['role-admin'], waitSeconds: 5, roles: payload.joinRoles.rules[0].roles },
    ]);
    assert.ok(payload.joinRoles.warnings.some((warning) => warning.includes('Administrator')));

    const rules = await request(base, sessionToken(['1']), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        rules: [
          { id: 'rule-1', roleIds: ['role-admin'], waitSeconds: 0 },
          { id: 'rule-2', enabled: false, roleIds: ['role-member'], waitSeconds: 30 },
        ],
      }),
    });
    assert.equal(rules.status, 200);
    const withRules = (await rules.json()).joinRoles;
    assert.deepEqual(
      withRules.rules.map((rule) => [rule.id, rule.enabled, rule.roleIds, rule.waitSeconds]),
      [
        ['rule-1', true, ['role-admin'], 0],
        ['rule-2', false, ['role-member'], 30],
      ],
    );
    assert.equal(withRules.rules[1].roles[0].name, 'Member');
    assert.deepEqual(withRules.roleIds, ['role-admin', 'role-member']);
  });
});

test('a manual missed-join check works while the automatic check is off', async () => {
  await withServer(async (base, context) => {
    const path = '/api/guilds/1/join-roles/recheck';
    const anonymous = await request(base, null, { method: 'POST' }, path);
    assert.equal(anonymous.status, 401);

    const foreign = await request(base, sessionToken(['2']), { method: 'POST' }, path);
    assert.equal(foreign.status, 403);

    const disabled = await request(base, sessionToken(['1']), { method: 'POST' }, path);
    assert.equal(disabled.status, 409);
    assert.equal(context.recheckCalls, 0);

    const saved = await request(base, sessionToken(['1']), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        enabled: true,
        rules: [{ id: 'rule-1', roleIds: ['role-member'], waitSeconds: 5 }],
        recheck: { enabled: false, intervalMinutes: 60 },
      }),
    });
    assert.equal(saved.status, 200);

    const checked = await request(base, sessionToken(['1']), { method: 'POST' }, path);
    assert.equal(checked.status, 200);
    const payload = await checked.json();
    assert.equal(payload.recheck.checked, 42);
    assert.equal(payload.recheck.added, 2);
    assert.equal(payload.recheck.rolesAdded, 3);
    assert.ok(payload.recheck.at);
    assert.equal(context.recheckCalls, 1);
  });
});

test('rejects more than two rules, more than three roles and waits over 30 seconds', async () => {
  await withServer(async (base) => {
    const token = sessionToken(['1']);
    const post = (body) =>
      request(base, token, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });

    const tooManyRules = await post({
      rules: [1, 2, 3].map((index) => ({ id: `r${index}`, roleIds: [], waitSeconds: 5 })),
    });
    assert.equal(tooManyRules.status, 400);

    const tooManyRoles = await post({
      rules: [
        { roleIds: ['role-admin', 'role-member', 'role-admin', 'role-member'] },
      ],
    });
    assert.equal(tooManyRoles.status, 400);

    const waitTooLong = await post({ rules: [{ roleIds: ['role-admin'], waitSeconds: 31 }] });
    assert.equal(waitTooLong.status, 400);

    const negativeWait = await post({ rules: [{ roleIds: ['role-admin'], waitSeconds: -1 }] });
    assert.equal(negativeWait.status, 400);

    const recheckTooSoon = await post({ recheck: { intervalMinutes: 4 } });
    assert.equal(recheckTooSoon.status, 400);

    const recheckTooLate = await post({ recheck: { intervalMinutes: 1441 } });
    assert.equal(recheckTooLate.status, 400);

    const recheckNotANumber = await post({ recheck: { intervalMinutes: 'soon' } });
    assert.equal(recheckNotANumber.status, 400);

    const unknownRole = await post({ rules: [{ roleIds: ['role-missing'] }] });
    assert.equal(unknownRole.status, 400);

    const emptyEnabled = await post({ enabled: true, rules: [{ roleIds: [] }] });
    assert.equal(emptyEnabled.status, 400);
  });
});
