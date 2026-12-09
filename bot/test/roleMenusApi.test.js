import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { PermissionsBitField } from 'discord.js';
import { createApiServer } from '../src/api.js';
import { ActionStore } from '../src/lib/actions/index.js';
import { closeDatabase, openDatabase } from '../src/lib/core/database.js';
import { MessageStore } from '../src/lib/messages/index.js';
import { RoleMenuStore } from '../src/lib/roleSelection/index.js';

const SECRET = 'role-menu-test-secret';
const GUILD = '111111111111111111';
const ROLE = '222222222222222222';
const ADMIN = '333333333333333333';
const HIGH = '444444444444444444';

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

function role(id, name, position, flags = []) {
  return {
    id,
    name,
    position,
    managed: false,
    hexColor: '#000000',
    permissions: new PermissionsBitField(flags),
  };
}

async function withServer(run) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'fable-role-menus-api-'));
  const db = await openDatabase(dir);
  const actions = new ActionStore(db);
  await actions.load();
  const messages = new MessageStore(db);
  await messages.load();
  const roleMenus = await new RoleMenuStore(db).load();
  const roles = new Map(
    [
      role(ROLE, 'Gamer', 2),
      role(ADMIN, 'Admin', 3, [PermissionsBitField.Flags.Administrator]),
      role(HIGH, 'Above Fable', 90),
    ].map((entry) => [entry.id, entry]),
  );
  const guild = {
    id: GUILD,
    name: 'Role Server',
    roles: { cache: roles, everyone: { id: GUILD } },
    members: {
      me: {
        permissions: new PermissionsBitField([PermissionsBitField.Flags.ManageRoles]),
        roles: { highest: { position: 50 } },
      },
    },
  };
  const client = {
    isReady: () => true,
    user: { id: 'bot' },
    application: null,
    guilds: { cache: new Map([[GUILD, guild]]) },
  };
  const server = createApiServer({
    client,
    config: {
      owners: [],
      dashboard: { token: '', sessionSecret: SECRET, dir: '' },
    },
    roleMenus,
    actions,
    messages,
    version: 'test',
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  try {
    await run(`http://127.0.0.1:${port}`, { messages, actions });
  } finally {
    server.close();
    await once(server, 'close');
    closeDatabase(db);
    await rm(dir, { recursive: true, force: true });
  }
}

async function request(base, token, pathName, options = {}) {
  return fetch(`${base}${pathName}`, {
    ...options,
    headers: {
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
  });
}

test('role menus require a session and the matching server', async () => {
  await withServer(async (base) => {
    const anonymous = await request(base, null, `/api/guilds/${GUILD}/role-menus`);
    assert.equal(anonymous.status, 401);

    const foreign = await request(base, sessionToken(['2']), `/api/guilds/${GUILD}/role-menus`);
    assert.equal(foreign.status, 403);
  });
});

test('creating a role menu returns permission warnings and keeps the menu', async () => {
  await withServer(async (base) => {
    const token = sessionToken([GUILD]);
    const created = await request(base, token, `/api/guilds/${GUILD}/role-menus`, {
      method: 'POST',
      body: JSON.stringify({
        title: 'Pick a role',
        description: 'Choose one',
        emoji: '🎮',
        multi: false,
        options: [{ roleId: ADMIN, label: 'Admin access', description: 'Careful' }],
      }),
    });

    assert.equal(created.status, 200);
    const payload = await created.json();
    assert.equal(payload.roleMenus.length, 1);
    assert.equal(payload.roleMenus[0].title, 'Pick a role');
    assert.deepEqual(payload.roleMenus[0].options[0].roleIds, [ADMIN]);
    assert.equal(payload.roleMenus[0].options[0].roles[0].name, 'Admin');
    assert.deepEqual(payload.roleMenus[0].options[0].roles[0].dangerousPermissions, [
      'Administrator',
    ]);
    assert.ok(payload.roleMenus[0].warnings.some((warning) => warning.includes('Administrator')));
    assert.equal(payload.maxRoleMenus, 5);

    const listed = await request(base, token, `/api/guilds/${GUILD}/role-menus`);
    assert.equal(listed.status, 200);
    assert.equal((await listed.json()).roleMenus.length, 1);
  });
});

test('creating and deleting a role menu manages its reset action', async () => {
  await withServer(async (base) => {
    const token = sessionToken([GUILD]);
    const created = await request(base, token, `/api/guilds/${GUILD}/role-menus`, {
      method: 'POST',
      body: JSON.stringify({
        title: 'Game roles',
        options: [{ roleIds: [ROLE, ADMIN] }],
      }),
    });
    assert.equal(created.status, 200);
    const payload = await created.json();
    assert.ok(payload.resetAction);
    assert.equal(payload.resetAction.name, 'Remove All · Game roles');
    assert.equal(payload.roleMenu.removeAll, 'button');
    assert.equal(payload.roleMenu.removeAllLabel, 'Remove All');
    assert.equal(payload.resetActionWarning, '');

    const actions = await request(base, token, `/api/guilds/${GUILD}/actions`);
    const actionList = (await actions.json()).actions;
    assert.equal(actionList.length, 1);
    assert.equal(actionList[0].id, payload.resetAction.id);
    assert.equal(actionList[0].type, 'role-reset');
    assert.equal(actionList[0].roleMenuId, payload.roleMenu.id);

    const edited = await request(base, token, `/api/guilds/${GUILD}/role-menus`, {
      method: 'POST',
      body: JSON.stringify({
        id: payload.roleMenu.id,
        title: 'Renamed game roles',
        options: [{ roleIds: [ROLE] }],
      }),
    });
    const editedPayload = await edited.json();
    assert.equal(editedPayload.resetAction.id, payload.resetAction.id);
    assert.equal(editedPayload.resetAction.name, 'Remove All · Renamed game roles');

    const deleted = await request(
      base,
      token,
      `/api/guilds/${GUILD}/role-menus/${encodeURIComponent(payload.roleMenu.id)}`,
      { method: 'DELETE' },
    );
    assert.equal(deleted.status, 200);
    const afterDelete = await request(base, token, `/api/guilds/${GUILD}/actions`);
    assert.equal((await afterDelete.json()).actions.length, 0);
  });
});

test('a dropdown remove-all updates the menu and removes the button action', async () => {
  await withServer(async (base) => {
    const token = sessionToken([GUILD]);
    const created = await request(base, token, `/api/guilds/${GUILD}/role-menus`, {
      method: 'POST',
      body: JSON.stringify({ title: 'Game roles', options: [{ roleIds: [ROLE] }] }),
    });
    const payload = await created.json();

    const edited = await request(base, token, `/api/guilds/${GUILD}/role-menus`, {
      method: 'POST',
      body: JSON.stringify({
        id: payload.roleMenu.id,
        title: 'Game roles',
        options: [{ roleIds: [ROLE] }],
        removeAll: 'dropdown',
        removeAllPosition: 'top',
        removeAllLabel: 'Clear all roles',
        removeAllDescription: 'Remove every role from this menu',
        removeAllEmoji: '🧹',
      }),
    });
    assert.equal(edited.status, 200);
    const editedPayload = await edited.json();
    assert.equal(editedPayload.resetAction, null);
    assert.equal(editedPayload.roleMenu.removeAll, 'dropdown');
    assert.equal(editedPayload.roleMenu.removeAllPosition, 'top');
    assert.equal(editedPayload.roleMenu.removeAllLabel, 'Clear all roles');

    const actions = await request(base, token, `/api/guilds/${GUILD}/actions`);
    assert.equal((await actions.json()).actions.length, 0);
  });
});

test('role menus reject missing roles and unassignable roles are only warnings', async () => {
  await withServer(async (base) => {
    const token = sessionToken([GUILD]);
    const missing = await request(base, token, `/api/guilds/${GUILD}/role-menus`, {
      method: 'POST',
      body: JSON.stringify({
        title: 'Missing',
        options: [{ roleId: '999999999999999999' }],
      }),
    });
    assert.equal(missing.status, 400);
    assert.match((await missing.json()).error, /existing role/);

    const high = await request(base, token, `/api/guilds/${GUILD}/role-menus`, {
      method: 'POST',
      body: JSON.stringify({
        title: 'Too high',
        options: [{ roleId: HIGH }],
      }),
    });
    assert.equal(high.status, 200);
    const menu = (await high.json()).roleMenus[0];
    assert.equal(menu.options[0].roles[0].assignable, false);
    assert.ok(menu.warnings.some((warning) => warning.includes('cannot assign')));
  });
});

test('one role menu option can assign up to three roles', async () => {
  await withServer(async (base) => {
    const token = sessionToken([GUILD]);
    const created = await request(base, token, `/api/guilds/${GUILD}/role-menus`, {
      method: 'POST',
      body: JSON.stringify({
        title: 'Bundles',
        options: [{ roleIds: [ROLE, ADMIN], label: 'Gamer and Admin' }],
      }),
    });

    assert.equal(created.status, 200);
    const menu = (await created.json()).roleMenus[0];
    assert.deepEqual(menu.options[0].roleIds, [ROLE, ADMIN]);
    assert.deepEqual(
      menu.options[0].roles.map((roleEntry) => roleEntry.name),
      ['Gamer', 'Admin'],
    );

    const tooMany = await request(base, token, `/api/guilds/${GUILD}/role-menus`, {
      method: 'POST',
      body: JSON.stringify({
        title: 'Too many',
        options: [{ roleIds: [ROLE, ADMIN, HIGH, '999999999999999999'] }],
      }),
    });
    assert.equal(tooMany.status, 400);
    assert.match((await tooMany.json()).error, /at most 3 roles/);
  });
});

test('deleting a role menu also removes its saved dropdowns and actions', async () => {
  await withServer(async (base, { messages, actions }) => {
    const token = sessionToken([GUILD]);
    const created = await request(base, token, `/api/guilds/${GUILD}/role-menus`, {
      method: 'POST',
      body: JSON.stringify({
        title: 'Temporary',
        options: [{ roleId: ROLE }],
      }),
    });
    const createdPayload = await created.json();
    const menu = createdPayload.roleMenu;
    const resetAction = createdPayload.resetAction;
    const menuOnly = {
      mode: 'components',
      nodes: [{ type: 'row', kind: 'dropdown', roleMenuId: menu.id, buttons: [] }],
    };

    await messages.saveDraft({ guildId: GUILD, name: 'Menu draft', part: menuOnly });
    const resetDraft = await messages.saveDraft({
      guildId: GUILD,
      name: 'Reset button draft',
      part: {
        mode: 'components',
        nodes: [
          {
            type: 'content',
            content: 'Reset your roles',
            button: { label: 'Remove All', actionId: resetAction.id },
          },
        ],
      },
    });
    const template = await messages.saveTemplate({
      guildId: GUILD,
      name: 'Menu action message',
      part: menuOnly,
    });
    const action = await actions.create(GUILD, {
      name: 'Menu button',
      type: 'message',
      messageId: template.id,
    });
    await messages.saveScheduled({
      guildId: GUILD,
      channelId: 'channel-1',
      parts: [menuOnly],
      sendAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
    });

    const deleted = await request(
      base,
      token,
      `/api/guilds/${GUILD}/role-menus/${encodeURIComponent(menu.id)}`,
      { method: 'DELETE' },
    );
    assert.equal(deleted.status, 200);
    const payload = await deleted.json();
    assert.deepEqual(payload.cleanup, {
      drafts: 1,
      actionMessages: 1,
      scheduled: 1,
      actions: 1,
    });
    assert.equal(messages.getDraft(resetDraft.id)?.part.nodes[0].button, null);
    assert.equal(messages.listDrafts().length, 1);
    assert.equal(messages.listTemplates().length, 0);
    assert.equal(messages.listScheduled().length, 0);
    assert.equal(actions.list(GUILD).length, 0);
    assert.equal(actions.get(action.id), null);
  });
});

test('a role menu can be deleted and then disappears from the list', async () => {
  await withServer(async (base) => {
    const token = sessionToken([GUILD]);
    const created = await request(base, token, `/api/guilds/${GUILD}/role-menus`, {
      method: 'POST',
      body: JSON.stringify({
        title: 'Temporary',
        options: [{ roleId: ROLE }],
      }),
    });
    const menu = (await created.json()).roleMenus[0];

    const deleted = await request(
      base,
      token,
      `/api/guilds/${GUILD}/role-menus/${encodeURIComponent(menu.id)}`,
      { method: 'DELETE' },
    );
    assert.equal(deleted.status, 200);
    assert.equal((await deleted.json()).roleMenus.length, 0);
  });
});
