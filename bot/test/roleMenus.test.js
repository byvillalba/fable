import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { MessageFlags, PermissionsBitField } from 'discord.js';
import { sendMessage } from '../src/api.js';
import { ActionStore } from '../src/lib/actions/index.js';
import { buildComponentsV2 } from '../src/lib/shared/componentsV2.js';
import { closeDatabase, openDatabase } from '../src/lib/core/database.js';
import {
  MAX_ROLE_MENUS,
  RoleMenuStore,
  applyRoleSelection,
  buildRoleMenuRows,
  clearRoleMenuSelection,
  canAssignRole,
  dangerousPermissionsForRole,
  ensureRoleMenuResetAction,
  handleRoleMenuInteraction,
  isRoleMenuMessageFromBot,
  removeRoleMenuRoles,
  roleMenuComponentsWithoutSelections,
  roleMenuIds,
  roleMenuPayload,
  roleMenuResultContainer,
  ROLE_MENU_REMOVE_ALL_VALUE,
} from '../src/lib/roleSelection/index.js';

const GUILD = '111111111111111111';
const ROLE_A = '222222222222222222';
const ROLE_B = '333333333333333333';
const ROLE_ADMIN = '444444444444444444';
const ROLE_HIGH = '555555555555555555';

async function withDatabase(run) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'fable-role-menus-'));
  const db = await openDatabase(dir);
  try {
    await run(db);
  } finally {
    closeDatabase(db);
    await rm(dir, { recursive: true, force: true });
  }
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

function fakeGuild() {
  const everyone = { id: GUILD, name: '@everyone', position: 0, managed: false };
  const roles = new Map(
    [
      role(ROLE_A, 'Gamer', 2),
      role(ROLE_B, 'Artist', 3),
      role(ROLE_ADMIN, 'Admin', 4, [PermissionsBitField.Flags.Administrator]),
      role(ROLE_HIGH, 'Above Fable', 80),
    ].map((entry) => [entry.id, entry]),
  );
  return {
    id: GUILD,
    roles: { cache: roles, everyone },
    members: {
      cache: new Map(),
      me: {
        permissions: new PermissionsBitField([PermissionsBitField.Flags.ManageRoles]),
        roles: { highest: { position: 50 } },
      },
    },
  };
}

function fakeMember(roleIds = []) {
  const cache = new Map(roleIds.map((id) => [id, { id }]));
  return {
    id: 'member-1',
    roles: {
      cache,
      async add(roleToAdd) {
        cache.set(roleToAdd.id, roleToAdd);
      },
      async remove(roleToRemove) {
        cache.delete(roleToRemove.id);
      },
    },
  };
}

function resultText(payload) {
  const container = payload.components?.[0];
  const json = typeof container?.toJSON === 'function' ? container.toJSON() : container;
  return (json?.components || [])
    .map((component) => component.content || '')
    .filter(Boolean)
    .join('\n');
}

function menuInput(options = [ROLE_A, ROLE_B]) {
  return {
    title: 'Pick your roles',
    description: 'Choose what you like.',
    emoji: '🎮',
    multi: false,
    options: options.map((entry, index) => ({
      roleIds: Array.isArray(entry) ? entry : [entry],
      label: index === 0 ? 'Player' : '',
      description: index === 0 ? 'Show it on your profile' : '',
      emoji: '',
    })),
  };
}

test('role menus expose dangerous permissions without blocking the role', async () => {
  const guild = fakeGuild();
  assert.deepEqual(dangerousPermissionsForRole(guild.roles.cache.get(ROLE_ADMIN)), [
    'Administrator',
  ]);
  assert.equal(canAssignRole(guild, guild.roles.cache.get(ROLE_A)), true);
  assert.equal(canAssignRole(guild, guild.roles.cache.get(ROLE_HIGH)), false);

  await withDatabase(async (db) => {
    const store = await new RoleMenuStore(db).load();
    const saved = await store.save(guild, menuInput([ROLE_ADMIN]));
    const payload = roleMenuPayload(guild, saved);
    assert.deepEqual(payload.options[0].roleIds, [ROLE_ADMIN]);
    assert.equal(payload.options[0].roles[0].name, 'Admin');
    assert.deepEqual(payload.options[0].roles[0].dangerousPermissions, ['Administrator']);
    assert.deepEqual(payload.options[0].dangerousPermissions, ['Administrator']);
    assert.ok(payload.warnings.some((warning) => warning.includes('Administrator')));
    assert.equal(store.list(GUILD).length, 1);
  });
});

test('role menus enforce the five-menu and three-roles-per-option limits', async () => {
  const guild = fakeGuild();
  await withDatabase(async (db) => {
    const store = await new RoleMenuStore(db).load();
    const duplicate = {
      ...menuInput([[ROLE_A, ROLE_B], [ROLE_B]]),
      title: 'Duplicate',
    };
    await assert.rejects(() => store.save(guild, duplicate), /only appear once/);

    const tooManyRoles = {
      ...menuInput([[ROLE_A, ROLE_B, ROLE_ADMIN, ROLE_HIGH]]),
      title: 'Too many roles',
    };
    await assert.rejects(() => store.save(guild, tooManyRoles), /at most 3 roles/);

    for (let index = 0; index < MAX_ROLE_MENUS; index += 1) {
      await store.save(guild, { ...menuInput(), title: `Menu ${index + 1}` });
    }
    await assert.rejects(() => store.save(guild, { ...menuInput(), title: 'Too many' }), /at most 5/);
  });
});

test('role menu rows carry only the dropdown and its multi-select flag', async () => {
  const guild = fakeGuild();
  await withDatabase(async (db) => {
    const store = await new RoleMenuStore(db).load();
    const saved = await store.save(guild, {
      ...menuInput([[ROLE_A, ROLE_B], [ROLE_ADMIN]]),
      multi: true,
    });
    const rows = buildRoleMenuRows(guild, store, [saved.id]);
    assert.equal(rows.length, 1);

    const json = rows[0].toJSON();
    const select = json.components[0];
    assert.equal(select.custom_id, `rolesel:${saved.id}:1`);
    assert.equal(select.max_values, 2);
    assert.deepEqual(
      select.options.map((option) => option.value),
      [`${ROLE_A},${ROLE_B}`, ROLE_ADMIN],
    );
    assert.equal(select.options[0].label, 'Player');
  });
});

test('a dropdown row places only the role dropdown at its message position', async () => {
  const guild = fakeGuild();
  await withDatabase(async (db) => {
    const store = await new RoleMenuStore(db).load();
    const saved = await store.save(guild, menuInput());
    const built = buildComponentsV2(
      [
        { type: 'content', content: 'Pick a role below.' },
        { type: 'row', kind: 'dropdown', roleMenuId: saved.id, buttons: [] },
      ],
      new Map(),
      { guild, roleMenus: store },
    );

    const first = built.components[0].toJSON();
    assert.equal(first.content, 'Pick a role below.');
    const second = built.components[1].toJSON();
    const select = second.components[0];
    assert.equal(select.custom_id, `rolesel:${saved.id}:0`);
    assert.deepEqual(
      select.options.map((option) => option.value),
      [ROLE_A, ROLE_B],
    );
  });
});

test('role menu selections apply every role of an option inside Components V2 containers', async () => {
  const guild = fakeGuild();
  const member = fakeMember();
  guild.members.cache.set(member.id, member);
  const select = {
    customId: 'rolesel:menu-1:0',
    options: [
      { value: `${ROLE_A},${ROLE_B}`, label: 'Player + Artist' },
      { value: ROLE_ADMIN, label: 'Admin' },
    ],
  };
  let reply = '';
  const interaction = {
    client: { user: { id: 'bot' } },
    guild,
    guildId: GUILD,
    user: { id: member.id },
    customId: select.customId,
    values: [`${ROLE_A},${ROLE_B}`],
    inGuild: () => true,
    isStringSelectMenu: () => true,
    message: {
      guildId: GUILD,
      author: { id: 'bot' },
      components: [
        { components: [{ content: '**Pick your roles**' }, { components: [select] }] },
      ],
    },
    deferReply: async () => {},
    editReply: async (payload) => {
      reply = resultText(payload);
    },
  };

  await handleRoleMenuInteraction(interaction, {
    get: () => ({ id: 'menu-1', guildId: GUILD }),
  });
  assert.match(reply, /Added roles[\s\S]*Gamer/);
  assert.match(reply, /Added roles[\s\S]*Artist/);
  assert.doesNotMatch(reply, /Removed roles/);
  assert.doesNotMatch(reply, /no longer available/);
  assert.equal(member.roles.cache.has(ROLE_A), true);
  assert.equal(member.roles.cache.has(ROLE_B), true);
});

test('a deleted role menu rejects dropdown use without changing roles', async () => {
  const guild = fakeGuild();
  const member = fakeMember([ROLE_A]);
  guild.members.cache.set(member.id, member);
  let reply = '';
  const interaction = {
    client: { user: { id: 'bot' } },
    guild,
    guildId: GUILD,
    user: { id: member.id },
    customId: 'rolesel:deleted-menu:0',
    values: [ROLE_A],
    inGuild: () => true,
    isStringSelectMenu: () => true,
    message: {
      guildId: GUILD,
      author: { id: 'bot' },
      components: [
        {
          components: [
            { components: [{ customId: 'rolesel:deleted-menu:0', options: [{ value: ROLE_A }] }] },
          ],
        },
      ],
    },
    deferReply: async () => {},
    editReply: async (payload) => {
      reply = resultText(payload);
    },
  };

  await handleRoleMenuInteraction(interaction, { get: () => null });
  assert.match(reply, /no longer available/);
  assert.doesNotMatch(reply, /Added roles/);
  assert.doesNotMatch(reply, /Removed roles/);
  assert.equal(member.roles.cache.has(ROLE_A), true);
});

test('single-select replaces the other roles from the same menu', async () => {
  const guild = fakeGuild();
  const member = fakeMember([ROLE_A, ROLE_ADMIN]);
  const result = await applyRoleSelection({
    guild,
    member,
    values: [`${ROLE_A},${ROLE_B}`],
    optionValues: [`${ROLE_A},${ROLE_B}`, ROLE_ADMIN],
    multi: false,
  });

  assert.equal(member.roles.cache.has(ROLE_A), true);
  assert.equal(member.roles.cache.has(ROLE_B), true);
  assert.equal(member.roles.cache.has(ROLE_ADMIN), false);
  assert.ok(result.changes.some((line) => line.includes('Removed')));
  assert.ok(result.changes.some((line) => line.includes('Added')));
  assert.deepEqual(result.failed, []);
});

test('multi-select toggles each selected option', async () => {
  const guild = fakeGuild();
  const member = fakeMember([ROLE_A]);
  const result = await applyRoleSelection({
    guild,
    member,
    values: [ROLE_A, ROLE_B],
    optionValues: [ROLE_A, ROLE_B],
    multi: true,
  });

  assert.equal(member.roles.cache.has(ROLE_A), false);
  assert.equal(member.roles.cache.has(ROLE_B), true);
  assert.ok(result.changes.some((line) => line.includes('Removed')));
  assert.ok(result.changes.some((line) => line.includes('Added')));
});

test('multi-select toggles every role in a bundle individually', async () => {
  const guild = fakeGuild();
  const member = fakeMember([ROLE_A]);
  const bundle = `${ROLE_A},${ROLE_B}`;
  const optionValues = [bundle, ROLE_ADMIN];

  const first = await applyRoleSelection({
    guild,
    member,
    values: [bundle],
    optionValues,
    multi: true,
  });
  assert.equal(member.roles.cache.has(ROLE_A), false);
  assert.equal(member.roles.cache.has(ROLE_B), true);
  assert.deepEqual(first.removed, ['Gamer']);
  assert.deepEqual(first.added, ['Artist']);
  assert.deepEqual(first.failed, []);

  const second = await applyRoleSelection({
    guild,
    member,
    values: [bundle],
    optionValues,
    multi: true,
  });
  assert.equal(member.roles.cache.has(ROLE_A), true);
  assert.equal(member.roles.cache.has(ROLE_B), false);
  assert.deepEqual(second.added, ['Gamer']);
  assert.deepEqual(second.removed, ['Artist']);
  assert.deepEqual(second.failed, []);
});

test('saving a role menu creates one reset action and keeps it in sync', async () => {
  const guild = fakeGuild();
  await withDatabase(async (db) => {
    const roleMenus = await new RoleMenuStore(db).load();
    const actions = new ActionStore(db);
    await actions.load();
    const saved = await roleMenus.save(guild, { ...menuInput(), title: 'Game roles' });

    const created = await ensureRoleMenuResetAction(actions, guild, saved);
    assert.equal(created.type, 'role-reset');
    assert.equal(created.roleMenuId, saved.id);
    assert.equal(created.name, 'Remove All · Game roles');
    assert.equal(actions.findByRoleMenu(GUILD, saved.id).id, created.id);

    const again = await ensureRoleMenuResetAction(actions, guild, saved);
    assert.equal(again.id, created.id);
    assert.equal(actions.list(GUILD).length, 1);

    const renamed = await roleMenus.save(guild, {
      ...menuInput(),
      id: saved.id,
      title: 'New game roles',
    });
    const updated = await ensureRoleMenuResetAction(actions, guild, renamed);
    assert.equal(updated.id, created.id);
    assert.equal(updated.name, 'Remove All · New game roles');
  });
});

test('a remove-all dropdown option sits at the top or bottom', async () => {
  const guild = fakeGuild();
  await withDatabase(async (db) => {
    const store = await new RoleMenuStore(db).load();
    const saved = await store.save(guild, {
      ...menuInput(),
      multi: true,
      removeAll: 'dropdown',
      removeAllPosition: 'top',
      removeAllLabel: 'Clear roles',
      removeAllDescription: 'Remove them all',
      removeAllEmoji: '🧹',
    });

    const top = buildRoleMenuRows(guild, store, [saved.id])[0].toJSON();
    const topSelect = top.components[0];
    assert.equal(topSelect.options[0].value, ROLE_MENU_REMOVE_ALL_VALUE);
    assert.equal(topSelect.options[0].label, 'Clear roles');
    assert.equal(topSelect.options[0].description, 'Remove them all');
    assert.equal(topSelect.max_values, 3);

    const renamed = await store.save(guild, {
      ...menuInput(),
      id: saved.id,
      multi: true,
      removeAll: 'dropdown',
      removeAllPosition: 'bottom',
    });
    const bottom = buildRoleMenuRows(guild, store, [renamed.id])[0].toJSON();
    const bottomSelect = bottom.components[0];
    assert.equal(bottomSelect.options.at(-1).value, ROLE_MENU_REMOVE_ALL_VALUE);
  });
});

test('remove-all settings survive a restart and are deleted with the server', async () => {
  const guild = fakeGuild();
  await withDatabase(async (db) => {
    const roleMenus = await new RoleMenuStore(db).load();
    const saved = await roleMenus.save(guild, {
      ...menuInput(),
      removeAll: 'dropdown',
      removeAllPosition: 'top',
      removeAllLabel: 'Clear every role',
      removeAllDescription: 'Start over with this menu',
      removeAllEmoji: '🧹',
    });

    const reloaded = new RoleMenuStore(db);
    await reloaded.load();
    const menu = reloaded.get(saved.id);
    assert.equal(menu.removeAll, 'dropdown');
    assert.equal(menu.removeAllPosition, 'top');
    assert.equal(menu.removeAllLabel, 'Clear every role');
    assert.equal(menu.removeAllDescription, 'Start over with this menu');
    assert.equal(menu.removeAllEmoji, '🧹');

    await reloaded.removeForGuild(GUILD);
    assert.equal(db.prepare('SELECT id FROM guild_role_menus').all().length, 0);
  });
});

test('only a button remove-all creates the automatic action', async () => {
  const guild = fakeGuild();
  await withDatabase(async (db) => {
    const roleMenus = await new RoleMenuStore(db).load();
    const actions = new ActionStore(db);
    await actions.load();
    const saved = await roleMenus.save(guild, { ...menuInput(), removeAll: 'button' });

    const action = await ensureRoleMenuResetAction(actions, guild, saved);
    assert.equal(actions.list(GUILD).length, 1);

    const dropdown = await roleMenus.save(guild, {
      ...menuInput(),
      id: saved.id,
      removeAll: 'dropdown',
    });
    assert.equal(await ensureRoleMenuResetAction(actions, guild, dropdown), null);
    assert.equal(actions.list(GUILD).length, 0);

    const button = await roleMenus.save(guild, {
      ...menuInput(),
      id: saved.id,
      removeAll: 'button',
      removeAllLabel: 'Clear my roles',
    });
    const recreated = await ensureRoleMenuResetAction(actions, guild, button);
    assert.equal(recreated.name, 'Clear my roles · Pick your roles');
    assert.equal(actions.list(GUILD).length, 1);
    assert.equal(actions.findByRoleMenu(GUILD, button.id).id, recreated.id);
    assert.equal(action.type, recreated.type);
  });
});

test('a remove-all dropdown removes the menu roles and clears the select', async () => {
  const guild = fakeGuild();
  const member = fakeMember([ROLE_A, ROLE_ADMIN]);
  guild.members.cache.set(member.id, member);
  const rawSelect = {
    customId: 'rolesel:menu-1:1',
    options: [
      { value: ROLE_A, default: true },
      { value: ROLE_B },
      { value: ROLE_MENU_REMOVE_ALL_VALUE },
    ],
  };
  const message = {
    guildId: GUILD,
    author: { id: 'bot' },
    components: [{ components: [{ content: '**Pick your roles**' }, rawSelect] }],
    edit: async () => {},
  };
  let reply = '';
  let replyPayload = null;
  let cleared = null;
  message.edit = async (payload) => {
    cleared = payload;
  };
  const interaction = {
    client: { user: { id: 'bot' } },
    guild,
    guildId: GUILD,
    user: { id: member.id },
    customId: rawSelect.customId,
    values: [ROLE_MENU_REMOVE_ALL_VALUE],
    inGuild: () => true,
    isStringSelectMenu: () => true,
    message,
    deferReply: async () => {},
    editReply: async (payload) => {
      replyPayload = payload;
      reply = resultText(payload);
    },
  };
  const menu = {
    id: 'menu-1',
    guildId: GUILD,
    options: [{ roleIds: [ROLE_A, ROLE_B] }],
  };

  await handleRoleMenuInteraction(interaction, { get: () => menu });
  assert.equal(member.roles.cache.has(ROLE_A), false);
  assert.equal(member.roles.cache.has(ROLE_B), false);
  assert.equal(member.roles.cache.has(ROLE_ADMIN), true);
  assert.match(reply, /Removed roles[\s\S]*Gamer/);
  assert.doesNotMatch(reply, /Added roles/);
  assert.equal(Boolean(replyPayload.flags & MessageFlags.Ephemeral), true);
  assert.equal(Boolean(replyPayload.flags & MessageFlags.IsComponentsV2), true);
  assert.ok(cleared);
  assert.equal(cleared.components[0].components[1].options[0].default, undefined);
});

test('role menu results hide empty added or removed role lists', () => {
  const addedOnly = roleMenuResultContainer({ added: ['Gamer'] }).toJSON();
  const addedText = addedOnly.components[0].content;
  assert.match(addedText, /Added roles/);
  assert.doesNotMatch(addedText, /Removed roles/);

  const removedOnly = roleMenuResultContainer({ removed: ['Artist'] }).toJSON();
  const removedText = removedOnly.components[0].content;
  assert.match(removedText, /Removed roles/);
  assert.doesNotMatch(removedText, /Added roles/);
});

test('clearing a role menu strips selected option defaults', async () => {
  const message = {
    components: [
      {
        type: 17,
        components: [
          { type: 10, content: '**Pick your roles**' },
          {
            type: 1,
            components: [
              {
                type: 3,
                custom_id: 'rolesel:menu-1:1',
                options: [
                  { label: 'Gamer', value: ROLE_A, default: true },
                  { label: 'Artist', value: ROLE_B },
                ],
              },
            ],
          },
        ],
      },
    ],
    edit: async (payload) => {
      message.payload = payload;
    },
  };

  const cleaned = roleMenuComponentsWithoutSelections(message.components);
  const options = cleaned[0].components[1].components[0].options;
  assert.equal(options[0].default, undefined);
  assert.equal(options[1].default, undefined);

  assert.equal(await clearRoleMenuSelection(message), true);
  assert.equal(message.payload.components[0].components[1].components[0].options[0].default, undefined);
});

test('a role reset removes every role offered by its menu', async () => {
  const guild = fakeGuild();
  const member = fakeMember([ROLE_A, ROLE_B, ROLE_ADMIN, ROLE_HIGH]);
  const menu = {
    id: 'menu-1',
    options: [{ roleIds: [ROLE_A, ROLE_B] }, { roleIds: [ROLE_ADMIN] }],
  };

  const result = await removeRoleMenuRoles({ guild, member, menu });
  assert.deepEqual(result.failed, []);
  assert.equal(member.roles.cache.has(ROLE_A), false);
  assert.equal(member.roles.cache.has(ROLE_B), false);
  assert.equal(member.roles.cache.has(ROLE_ADMIN), false);
  assert.equal(member.roles.cache.has(ROLE_HIGH), true);
  assert.equal(result.changes.length, 3);
});

test('sending a message with a role menu adds only its Components V2 row', async () => {
  const guild = fakeGuild();
  await withDatabase(async (db) => {
    const store = await new RoleMenuStore(db).load();
    const saved = await store.save(guild, menuInput());
    let sentPayload = null;
    const channel = {
      guildId: GUILD,
      isTextBased: () => true,
      permissionsFor: () =>
        new PermissionsBitField([
          PermissionsBitField.Flags.ViewChannel,
          PermissionsBitField.Flags.SendMessages,
        ]),
      send: async (payload) => {
        sentPayload = payload;
        return { id: 'message-1', url: 'https://discord.example/message-1' };
      },
    };
    const client = {
      user: { id: 'bot' },
      channels: { fetch: async () => channel },
      guilds: { cache: new Map([[GUILD, guild]]) },
    };

    await sendMessage({
      client,
      roleMenus: { get: (id) => store.get(id) },
      body: {
        guildId: GUILD,
        channelId: 'channel-1',
        parts: [{ mode: 'embed', content: 'Pick a role', roleMenuIds: [saved.id] }],
      },
    });

    assert.ok(sentPayload);
    assert.equal(sentPayload.flags, 32768);
    assert.equal(sentPayload.components.length, 2);
    assert.equal(sentPayload.components[0].toJSON().components[0].content, 'Pick a role');
    const select = sentPayload.components[1].toJSON().components[0];
    assert.equal(select.custom_id, `rolesel:${saved.id}:0`);
    assert.deepEqual(
      select.options.map((option) => option.value),
      [ROLE_A, ROLE_B],
    );
  });
});

test('sending a components message keeps a dropdown row at its position', async () => {
  const guild = fakeGuild();
  await withDatabase(async (db) => {
    const store = await new RoleMenuStore(db).load();
    const saved = await store.save(guild, menuInput());
    let sentPayload = null;
    const channel = {
      guildId: GUILD,
      isTextBased: () => true,
      permissionsFor: () =>
        new PermissionsBitField([
          PermissionsBitField.Flags.ViewChannel,
          PermissionsBitField.Flags.SendMessages,
        ]),
      send: async (payload) => {
        sentPayload = payload;
        return { id: 'message-2', url: 'https://discord.example/message-2' };
      },
    };
    const client = {
      user: { id: 'bot' },
      channels: { fetch: async () => channel },
      guilds: { cache: new Map([[GUILD, guild]]) },
    };

    await sendMessage({
      client,
      roleMenus: { get: (id) => store.get(id) },
      body: {
        guildId: GUILD,
        channelId: 'channel-1',
        parts: [
          {
            mode: 'components',
            nodes: [
              { type: 'content', content: 'Pick a role' },
              { type: 'row', kind: 'dropdown', roleMenuId: saved.id, buttons: [] },
            ],
          },
        ],
      },
    });

    assert.ok(sentPayload);
    assert.equal(sentPayload.flags, 32768);
    assert.equal(sentPayload.components[0].toJSON().content, 'Pick a role');
    const menuRow = sentPayload.components[1].toJSON();
    const select = menuRow.components[0];
    assert.equal(select.custom_id, `rolesel:${saved.id}:0`);
    assert.deepEqual(
      select.options.map((option) => option.value),
      [ROLE_A, ROLE_B],
    );
  });
});

test('lookalike role menus from other authors are rejected', () => {
  assert.equal(isRoleMenuMessageFromBot({ author: { id: 'bot' } }, 'bot'), true);
  assert.equal(isRoleMenuMessageFromBot({ author: { id: 'user' } }, 'bot'), false);
  assert.equal(isRoleMenuMessageFromBot({ author: { id: 'bot' } }, ''), false);
});

test('value lists are capped and duplicate role menus are collapsed', () => {
  assert.deepEqual(roleMenuIds(['a', 'a', 'b']), ['a', 'b']);
  assert.throws(
    () => roleMenuIds(['1', '2', '3', '4', '5', '6']),
    /at most 5/,
  );
});
