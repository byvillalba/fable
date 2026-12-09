import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ChannelType, PermissionsBitField } from 'discord.js';
import setupCommand from '../src/commands/setup.js';
import { AutoDeleteStore } from '../src/lib/autoDelete/index.js';
import { closeDatabase, openDatabase } from '../src/lib/core/database.js';
import { DynamicSlowModeStore } from '../src/lib/dynamicSlowMode/index.js';
import { JoinRolesStore } from '../src/lib/joinRoles/index.js';
import { ModerationStore } from '../src/lib/moderation/index.js';
import { SecurityStore } from '../src/lib/security/index.js';
import {
  SETUP_DASHBOARD_URL,
  SETUP_IDS,
  SETUP_MODULES,
  canUseSetup,
  handleSetupComponent,
  initialValues,
  isComponentsV2Payload,
  menuPayload,
  modulePayload,
  readSetupState,
  resetSetupSessions,
  setupReplyText,
} from '../src/lib/setup/index.js';
import { SettingsStore } from '../src/lib/settings/index.js';
import { DEFAULT_VOICE_NAME_TEMPLATE, VoiceChannelStore } from '../src/lib/voiceChannels/index.js';

const GUILD_ID = '111111111111111111';
const OWNER_ID = '999999999999999999';
const USER_ID = '888888888888888888';
const ROLE_ID = '222222222222222222';
const ROLE2_ID = '333333333333333333';
const TEXT_CHANNEL_ID = '444444444444444444';
const VOICE_CHANNEL_ID = '555555555555555555';
const CATEGORY_ID = '666666666666666666';

const MANAGE_FLAGS = new Set([
  PermissionsBitField.Flags.ManageGuild,
  PermissionsBitField.Flags.ManageRoles,
  PermissionsBitField.Flags.ManageChannels,
  PermissionsBitField.Flags.ManageMessages,
]);

/** A member with the permissions the setup steps ask for. */
function fakeMember({ roleIds = [], manageServer = false } = {}) {
  const roles = new Set(roleIds);
  return {
    id: USER_ID,
    guild: { ownerId: OWNER_ID },
    permissions: {
      has: (flag) => (manageServer ? flag === PermissionsBitField.Flags.ManageGuild : false),
    },
    roles: { cache: { has: (id) => roles.has(id), highest: { position: 10 } } },
  };
}

function fakeChannel({
  id = TEXT_CHANNEL_ID,
  name = 'general',
  type = ChannelType.GuildText,
  parentId = null,
  allowed = true,
} = {}) {
  return {
    id,
    name,
    type,
    parentId,
    guildId: GUILD_ID,
    isTextBased: () => type === ChannelType.GuildText || type === ChannelType.GuildAnnouncement,
    permissionsFor: () => ({ has: () => allowed }),
  };
}

function fakeGuild({ channels = [], roles = [] } = {}) {
  return {
    id: GUILD_ID,
    ownerId: OWNER_ID,
    features: [],
    channels: { cache: new Map(channels.map((channel) => [channel.id, channel])) },
    roles: { cache: new Map(roles.map((role) => [role.id, role])) },
    members: {
      me: {
        permissions: { has: (flag) => MANAGE_FLAGS.has(flag) },
        roles: { highest: { position: 10 } },
      },
    },
  };
}

function fakeRole(id, name) {
  return {
    id,
    name,
    position: 2,
    managed: false,
    hexColor: '#000000',
    permissions: { has: () => false },
  };
}

function fakeInteraction({ guild, member = fakeMember({ manageServer: true }), customId = '', values = [], channel = null }) {
  const replies = [];
  return {
    guildId: guild.id,
    guild,
    member,
    user: { id: member.id },
    channel,
    client: {},
    customId,
    values,
    replies,
    inGuild: () => true,
    reply: async (payload) => {
      replies.push(payload);
      return payload;
    },
    update: async (payload) => {
      replies.push(payload);
      return payload;
    },
  };
}

async function withStores(run) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'fable-setup-'));
  const db = await openDatabase(dir);
  try {
    const stores = {
      joinRoles: await new JoinRolesStore(db).load(),
      security: await new SecurityStore(db).load(),
      voiceChannels: await new VoiceChannelStore(db).load(),
      dynamicSlowMode: await new DynamicSlowModeStore(db).load(),
      moderation: await new ModerationStore(db).load(),
      autoDelete: await new AutoDeleteStore(db).load(),
      settings: await new SettingsStore(db).load(),
      securityEnforcer: { syncCandyPanel: async () => ({ ok: true, message: '' }) },
      dynamicSlowModeManager: { handleSettingsChange: async () => true },
    };
    await run(stores);
  } finally {
    closeDatabase(db);
    await rm(dir, { recursive: true, force: true });
  }
}

/** The children of the one container of a payload, as plain JSON. */
function containerChildren(payload) {
  const container = payload?.components?.[0];
  return container?.toJSON ? container.toJSON().components : [];
}

/** The options of the control with this custom id, including inside a row. */
function optionsOf(payload, customId) {
  for (const child of containerChildren(payload)) {
    if (child.custom_id === customId) return child.options ?? [];
    for (const inner of child.components ?? []) {
      if (inner.custom_id === customId) return inner.options ?? [];
    }
  }
  return null;
}

/** True when the payload has a control with this custom id. */
function hasControl(payload, customId) {
  return (
    optionsOf(payload, customId) !== null ||
    containerChildren(payload).some((child) => child.custom_id === customId)
  );
}

/** Runs one component interaction of the /setup panels. */
async function press(stores, interaction) {
  interaction.client.settings = stores.settings;
  return handleSetupComponent(interaction, stores);
}

test.beforeEach(() => {
  resetSetupSessions();
});

test('setup access follows the switch and the picked roles', () => {
  assert.equal(canUseSetup({ member: fakeMember(), settings: { setup: { enabled: false } } }), false);
  assert.equal(canUseSetup({ member: fakeMember(), settings: { setup: { roleIds: [] } } }), false);
  assert.equal(
    canUseSetup({
      member: fakeMember({ roleIds: [ROLE_ID] }),
      settings: { setup: { enabled: true, roleIds: [ROLE_ID] } },
    }),
    true,
  );
  assert.equal(
    canUseSetup({
      member: fakeMember({ manageServer: true }),
      settings: { setup: { enabled: true, roleIds: [ROLE_ID] } },
    }),
    true,
  );
  assert.equal(canUseSetup({ member: fakeMember({ manageServer: true }), settings: {} }), true);
});

test('the command opens one private menu with every module', async () => {
  await withStores(async (stores) => {
    const guild = fakeGuild();
    const interaction = fakeInteraction({ guild });
    interaction.client.settings = stores.settings;

    await setupCommand.execute(interaction);

    const payload = interaction.replies[0];
    assert.equal(isComponentsV2Payload(payload), true);
    const options = optionsOf(payload, SETUP_IDS.menu).map((option) => option.value);
    assert.deepEqual(options, [
      'join-roles',
      'security',
      'moderation',
      'candy',
      'voice',
      'slow-mode',
      'auto-delete',
    ]);

    // Title with the description, the dashboard note, the list, the dropdown.
    const children = containerChildren(payload);
    assert.equal(children.length, 4);
    assert.match(children[0].content, /^## Setup\n/);

    // The note sits above the list and carries the dashboard button beside it.
    const section = children[1];
    assert.equal(section.type, 9);
    assert.equal(section.accessory.label, 'Dashboard');
    assert.equal(section.accessory.style, 5);
    assert.equal(section.accessory.url, SETUP_DASHBOARD_URL);
    assert.equal(SETUP_DASHBOARD_URL, 'https://dashboard.fableconnect.app');

    // Every feature is a name on one line and its text below, with a gap after.
    const text = setupReplyText(payload);
    assert.match(text, /Welcome, Invites, Moderation, Applications, Team, Logs and Message Layouts/);
    for (const module of SETUP_MODULES) {
      assert.ok(text.includes(`**${module.label}**\n${module.description}`), module.label);
    }
    assert.doesNotMatch(children[2].content, /—/);
  });
});

test('the command refuses a member without Manage Server', async () => {
  await withStores(async (stores) => {
    const guild = fakeGuild();
    const interaction = fakeInteraction({
      guild,
      member: fakeMember(),
    });
    interaction.client.settings = stores.settings;

    await setupCommand.execute(interaction);

    assert.equal(isComponentsV2Payload(interaction.replies[0]), true);
    assert.match(setupReplyText(interaction.replies[0]), /Manage Server/);
  });
});

test('the command respects the dashboard switch', async () => {
  await withStores(async (stores) => {
    await stores.settings.update(GUILD_ID, { setup: { enabled: false } });
    const guild = fakeGuild();
    const interaction = fakeInteraction({ guild });
    interaction.client.settings = stores.settings;

    await setupCommand.execute(interaction);

    assert.match(setupReplyText(interaction.replies[0]), /switched off/);
  });
});

test('a module opens with its saved values', async () => {
  await withStores(async (stores) => {
    const guild = fakeGuild({ roles: [fakeRole(ROLE_ID, 'Member')] });
    const open = fakeInteraction({ guild, customId: SETUP_IDS.menu, values: ['join-roles'] });

    await press(stores, open);

    assert.match(setupReplyText(open.replies[0]), /## Join Roles/);
    assert.equal(hasControl(open.replies[0], SETUP_IDS.roles), true);
    assert.equal(hasControl(open.replies[0], SETUP_IDS.delay), true);
    assert.equal(hasControl(open.replies[0], SETUP_IDS.apply), true);
    assert.deepEqual(readSetupState(GUILD_ID, USER_ID), {
      module: 'join-roles',
      values: { ruleIndex: -1, roleIds: [], delaySeconds: 5 },
    });
  });
});

test('picking roles and a delay, then Apply, writes one rule', async () => {
  await withStores(async (stores) => {
    const guild = fakeGuild({
      roles: [fakeRole(ROLE_ID, 'Member'), fakeRole(ROLE2_ID, 'News')],
    });

    await press(stores, fakeInteraction({ guild, customId: SETUP_IDS.menu, values: ['join-roles'] }));
    await press(
      stores,
      fakeInteraction({ guild, customId: SETUP_IDS.roles, values: [ROLE_ID, ROLE2_ID] }),
    );
    const delayed = fakeInteraction({ guild, customId: SETUP_IDS.delay, values: ['20'] });
    await press(stores, delayed);

    const apply = fakeInteraction({ guild, customId: SETUP_IDS.apply });
    await press(stores, apply);

    const state = stores.joinRoles.get(GUILD_ID);
    assert.equal(state.enabled, true);
    assert.equal(state.rules.length, 1);
    assert.deepEqual(state.rules[0].roleIds, [ROLE_ID, ROLE2_ID]);
    assert.equal(state.rules[0].waitSeconds, 20);
    assert.equal(state.rules[0].enabled, true);
    assert.match(setupReplyText(apply.replies[0]), /Join roles are on/);
    assert.match(setupReplyText(apply.replies[0]), /after 20 seconds/);
  });
});

test('Apply without a role is refused and saves nothing', async () => {
  await withStores(async (stores) => {
    const guild = fakeGuild({ roles: [fakeRole(ROLE_ID, 'Member')] });

    await press(stores, fakeInteraction({ guild, customId: SETUP_IDS.menu, values: ['join-roles'] }));
    const apply = fakeInteraction({ guild, customId: SETUP_IDS.apply });
    await press(stores, apply);

    assert.equal(stores.joinRoles.get(GUILD_ID).enabled, false);
    assert.match(setupReplyText(apply.replies[0]), /Pick at least one role/);
  });
});

test('auto delete needs Manage Messages in the picked channel', async () => {
  await withStores(async (stores) => {
    const allowed = fakeChannel();
    const blocked = fakeChannel({ id: VOICE_CHANNEL_ID, name: 'locked', allowed: false });
    const guild = fakeGuild({ channels: [allowed, blocked] });

    await press(stores, fakeInteraction({ guild, customId: SETUP_IDS.menu, values: ['auto-delete'] }));

    await press(
      stores,
      fakeInteraction({ guild, customId: SETUP_IDS.channel, values: [blocked.id] }),
    );
    const denied = fakeInteraction({ guild, customId: SETUP_IDS.apply });
    await press(stores, denied);

    assert.equal(stores.autoDelete.get(GUILD_ID).enabled, false);
    assert.match(setupReplyText(denied.replies[0]), /Manage Messages/);

    await press(
      stores,
      fakeInteraction({ guild, customId: SETUP_IDS.channel, values: [allowed.id] }),
    );
    await press(stores, fakeInteraction({ guild, customId: SETUP_IDS.apply }));

    const state = stores.autoDelete.get(GUILD_ID);
    assert.equal(state.enabled, true);
    assert.equal(state.channelId, TEXT_CHANNEL_ID);
  });
});

test('auto slow mode refuses a busy value below the quiet value', async () => {
  await withStores(async (stores) => {
    const channel = fakeChannel();
    const guild = fakeGuild({ channels: [channel] });

    await press(stores, fakeInteraction({ guild, customId: SETUP_IDS.menu, values: ['slow-mode'] }));
    await press(stores, fakeInteraction({ guild, customId: SETUP_IDS.channel, values: [channel.id] }));
    await press(stores, fakeInteraction({ guild, customId: SETUP_IDS.quiet, values: ['10'] }));
    await press(stores, fakeInteraction({ guild, customId: SETUP_IDS.busy, values: ['3'] }));

    const denied = fakeInteraction({ guild, customId: SETUP_IDS.apply });
    await press(stores, denied);
    assert.equal(stores.dynamicSlowMode.get(GUILD_ID).enabled, false);
    assert.match(setupReplyText(denied.replies[0]), /at least the quiet slow mode/);

    await press(stores, fakeInteraction({ guild, customId: SETUP_IDS.busy, values: ['20'] }));
    await press(stores, fakeInteraction({ guild, customId: SETUP_IDS.apply }));

    const state = stores.dynamicSlowMode.get(GUILD_ID);
    assert.equal(state.enabled, true);
    assert.equal(state.channelId, TEXT_CHANNEL_ID);
    assert.equal(state.quietSeconds, 10);
    assert.equal(state.busySeconds, 20);
  });
});

test('candy switches the trap channel on and off', async () => {
  await withStores(async (stores) => {
    const trap = fakeChannel();
    const guild = fakeGuild({ channels: [trap] });

    await press(stores, fakeInteraction({ guild, customId: SETUP_IDS.menu, values: ['candy'] }));

    const missing = fakeInteraction({ guild, customId: SETUP_IDS.apply });
    await press(stores, missing);
    assert.match(setupReplyText(missing.replies[0]), /Pick the text channel/);

    await press(stores, fakeInteraction({ guild, customId: SETUP_IDS.channel, values: [trap.id] }));
    await press(stores, fakeInteraction({ guild, customId: SETUP_IDS.apply }));

    let state = stores.security.get(GUILD_ID);
    assert.equal(state.candyEnabled, true);
    assert.equal(state.candyChannelId, TEXT_CHANNEL_ID);

    await press(stores, fakeInteraction({ guild, customId: SETUP_IDS.off }));
    state = stores.security.get(GUILD_ID);
    assert.equal(state.candyEnabled, false);
  });
});

test('voice channels take the channel, its category and the default name', async () => {
  await withStores(async (stores) => {
    const voice = fakeChannel({
      id: VOICE_CHANNEL_ID,
      name: 'Join to create',
      type: ChannelType.GuildVoice,
      parentId: CATEGORY_ID,
    });
    const loose = fakeChannel({ id: '777777777777777777', type: ChannelType.GuildVoice });
    const category = fakeChannel({ id: CATEGORY_ID, name: 'Voice', type: ChannelType.GuildCategory });
    const guild = fakeGuild({ channels: [voice, loose, category] });

    await press(stores, fakeInteraction({ guild, customId: SETUP_IDS.menu, values: ['voice'] }));

    await press(stores, fakeInteraction({ guild, customId: SETUP_IDS.channel, values: [loose.id] }));
    const denied = fakeInteraction({ guild, customId: SETUP_IDS.apply });
    await press(stores, denied);
    assert.match(setupReplyText(denied.replies[0]), /into a category first/);

    await press(stores, fakeInteraction({ guild, customId: SETUP_IDS.channel, values: [voice.id] }));
    await press(stores, fakeInteraction({ guild, customId: SETUP_IDS.apply }));

    const state = stores.voiceChannels.get(GUILD_ID);
    assert.equal(state.enabled, true);
    assert.equal(state.triggerChannelId, VOICE_CHANNEL_ID);
    assert.equal(state.categoryId, CATEGORY_ID);
    assert.equal(state.nameTemplate, DEFAULT_VOICE_NAME_TEMPLATE);
  });
});

test('Back returns to the module list and forgets the picks', async () => {
  await withStores(async (stores) => {
    const guild = fakeGuild({ channels: [fakeChannel()] });

    await press(stores, fakeInteraction({ guild, customId: SETUP_IDS.menu, values: ['auto-delete'] }));
    await press(
      stores,
      fakeInteraction({ guild, customId: SETUP_IDS.channel, values: [TEXT_CHANNEL_ID] }),
    );

    const back = fakeInteraction({ guild, customId: SETUP_IDS.home });
    await press(stores, back);

    assert.equal(readSetupState(GUILD_ID, USER_ID), null);
    assert.equal(hasControl(back.replies[0], SETUP_IDS.menu), true);
  });
});

test('the auto slowmode panel opens with both value dropdowns', async () => {
  await withStores(async (stores) => {
    const channel = fakeChannel();
    const guild = fakeGuild({ channels: [channel] });

    const open = fakeInteraction({ guild, customId: SETUP_IDS.menu, values: ['slow-mode'] });
    const handled = await press(stores, open);

    assert.equal(handled, true);
    // A missing store would leave the interaction unanswered instead.
    assert.equal(open.replies.length, 1);
    const payload = open.replies[0];
    assert.equal(isComponentsV2Payload(payload), true);
    assert.equal(hasControl(payload, SETUP_IDS.channel), true);
    assert.equal(hasControl(payload, SETUP_IDS.quiet), true);
    assert.equal(hasControl(payload, SETUP_IDS.busy), true);
    assert.match(setupReplyText(payload), /## Auto Slowmode/);
    assert.deepEqual(readSetupState(GUILD_ID, USER_ID).values, {
      channelId: '',
      quiet: 2,
      busy: 6,
    });
  });
});

test('a second join rule can be added next to the first', async () => {
  await withStores(async (stores) => {
    const guild = fakeGuild({ roles: [fakeRole(ROLE_ID, 'Member'), fakeRole(ROLE2_ID, 'News')] });

    await press(stores, fakeInteraction({ guild, customId: SETUP_IDS.menu, values: ['join-roles'] }));
    await press(stores, fakeInteraction({ guild, customId: SETUP_IDS.roles, values: [ROLE_ID] }));
    await press(stores, fakeInteraction({ guild, customId: SETUP_IDS.apply }));
    assert.equal(stores.joinRoles.get(GUILD_ID).rules.length, 1);

    // Slot 2 is empty, so the panel loads a new rule.
    const slot = fakeInteraction({ guild, customId: SETUP_IDS.rule, values: ['1'] });
    await press(stores, slot);
    assert.equal(readSetupState(GUILD_ID, USER_ID).values.ruleIndex, -1);

    await press(stores, fakeInteraction({ guild, customId: SETUP_IDS.roles, values: [ROLE2_ID] }));
    await press(stores, fakeInteraction({ guild, customId: SETUP_IDS.delay, values: ['0'] }));
    const second = fakeInteraction({ guild, customId: SETUP_IDS.saveRule });
    await press(stores, second);

    const rules = stores.joinRoles.get(GUILD_ID).rules;
    assert.equal(rules.length, 2);
    assert.deepEqual(rules[0].roleIds, [ROLE_ID]);
    assert.deepEqual(rules[1].roleIds, [ROLE2_ID]);
    assert.equal(rules[1].waitSeconds, 0);
    assert.notEqual(rules[0].id, rules[1].id);
    assert.match(setupReplyText(second.replies[0]), /rule 2 of 2/);
  });
});

test('a saved join rule is edited in its own slot', async () => {
  await withStores(async (stores) => {
    const guild = fakeGuild({ roles: [fakeRole(ROLE_ID, 'Member'), fakeRole(ROLE2_ID, 'News')] });

    await press(stores, fakeInteraction({ guild, customId: SETUP_IDS.menu, values: ['join-roles'] }));
    await press(stores, fakeInteraction({ guild, customId: SETUP_IDS.roles, values: [ROLE_ID] }));
    await press(stores, fakeInteraction({ guild, customId: SETUP_IDS.apply }));

    await press(stores, fakeInteraction({ guild, customId: SETUP_IDS.rule, values: ['1'] }));
    await press(stores, fakeInteraction({ guild, customId: SETUP_IDS.roles, values: [ROLE2_ID] }));
    await press(stores, fakeInteraction({ guild, customId: SETUP_IDS.delay, values: ['10'] }));
    await press(stores, fakeInteraction({ guild, customId: SETUP_IDS.saveRule }));

    // Back to rule 1: its roles load again and a save replaces it.
    const slot = fakeInteraction({ guild, customId: SETUP_IDS.rule, values: ['0'] });
    await press(stores, slot);
    assert.deepEqual(readSetupState(GUILD_ID, USER_ID).values.roleIds, [ROLE_ID]);

    await press(stores, fakeInteraction({ guild, customId: SETUP_IDS.roles, values: [ROLE2_ID] }));
    const save = fakeInteraction({ guild, customId: SETUP_IDS.saveRule });
    await press(stores, save);

    const rules = stores.joinRoles.get(GUILD_ID).rules;
    assert.equal(rules.length, 2);
    assert.deepEqual(rules[0].roleIds, [ROLE2_ID]);
    assert.equal(rules[0].waitSeconds, 5);
    assert.match(setupReplyText(save.replies[0]), /rule 1 of 2/);
  });
});

for (const moduleKey of ['voice', 'slow-mode', 'auto-delete']) {
  test(`${moduleKey} can be switched off again`, async () => {
    await withStores(async (stores) => {
      const channel = fakeChannel(
        moduleKey === 'voice'
          ? { id: VOICE_CHANNEL_ID, type: ChannelType.GuildVoice, parentId: CATEGORY_ID }
          : {},
      );
      const guild = fakeGuild({
        channels: [
          channel,
          fakeChannel({ id: CATEGORY_ID, name: 'Voice', type: ChannelType.GuildCategory }),
        ],
      });

      await press(stores, fakeInteraction({ guild, customId: SETUP_IDS.menu, values: [moduleKey] }));
      await press(
        stores,
        fakeInteraction({ guild, customId: SETUP_IDS.channel, values: [channel.id] }),
      );
      await press(stores, fakeInteraction({ guild, customId: SETUP_IDS.apply }));

      const off = fakeInteraction({ guild, customId: SETUP_IDS.off });
      await press(stores, off);

      const enabled =
        moduleKey === 'voice'
          ? stores.voiceChannels.get(GUILD_ID).enabled
          : moduleKey === 'slow-mode'
            ? stores.dynamicSlowMode.get(GUILD_ID).enabled
            : stores.autoDelete.get(GUILD_ID).enabled;
      assert.equal(enabled, false);
      assert.match(setupReplyText(off.replies[0]), /is off/);
    });
  });
}

test('every panel is one valid Components V2 message', async () => {
  await withStores(async (stores) => {
    const guild = fakeGuild({ channels: [fakeChannel()], roles: [fakeRole(ROLE_ID, 'Member')] });
    const payloads = [menuPayload()];
    for (const module of SETUP_MODULES) {
      const values = initialValues(module.key, guild, stores);
      payloads.push(modulePayload({ moduleKey: module.key, guild, stores, values }));
    }

    for (const payload of payloads) {
      assert.equal(isComponentsV2Payload(payload), true);
      const container = payload.components[0].toJSON();
      assert.ok(container.components.length <= 10);
      assert.ok(container.components[0].content.length <= 4000);

      const ids = container.components.flatMap((child) => [
        child.custom_id,
        ...(child.components ?? []).map((inner) => inner.custom_id),
      ]);
      const used = ids.filter(Boolean);
      assert.equal(new Set(used).size, used.length, `duplicate custom id in ${used.join(', ')}`);
    }
  });
});

test('the moderation panel saves the log channel, warnings and the retention', async () => {
  await withStores(async (stores) => {
    const log = fakeChannel();
    const guild = fakeGuild({ channels: [log] });

    const open = fakeInteraction({ guild, customId: SETUP_IDS.menu, values: ['moderation'] });
    await press(stores, open);
    assert.equal(hasControl(open.replies[0], SETUP_IDS.log), true);
    assert.equal(hasControl(open.replies[0], SETUP_IDS.retention), true);

    await press(stores, fakeInteraction({ guild, customId: SETUP_IDS.log, values: [log.id] }));
    await press(stores, fakeInteraction({ guild, customId: SETUP_IDS.warnings }));
    await press(stores, fakeInteraction({ guild, customId: SETUP_IDS.retention, values: ['90'] }));

    const apply = fakeInteraction({ guild, customId: SETUP_IDS.apply });
    await press(stores, apply);

    const state = stores.moderation.stateFor(GUILD_ID);
    assert.equal(state.enabled, true);
    assert.equal(state.channelId, TEXT_CHANNEL_ID);
    assert.equal(state.warningsEnabled, false);
    assert.equal(state.warningRetentionDays, 90);
    assert.match(setupReplyText(apply.replies[0]), /logs actions in/);
    assert.match(setupReplyText(apply.replies[0]), /Warnings are off/);
  });
});

test('the moderation panel keeps warnings that never expire', async () => {
  await withStores(async (stores) => {
    const guild = fakeGuild({ channels: [fakeChannel()] });

    await press(stores, fakeInteraction({ guild, customId: SETUP_IDS.menu, values: ['moderation'] }));
    await press(stores, fakeInteraction({ guild, customId: SETUP_IDS.retention, values: ['never'] }));
    await press(stores, fakeInteraction({ guild, customId: SETUP_IDS.apply }));

    const state = stores.moderation.stateFor(GUILD_ID);
    assert.equal(state.warningRetentionDays, null);
    assert.equal(state.warningsEnabled, true);
  });
});

test('the moderation panel switches off and keeps the settings', async () => {
  await withStores(async (stores) => {
    const guild = fakeGuild({ channels: [fakeChannel()] });

    await press(stores, fakeInteraction({ guild, customId: SETUP_IDS.menu, values: ['moderation'] }));
    await press(stores, fakeInteraction({ guild, customId: SETUP_IDS.apply }));
    assert.equal(stores.moderation.stateFor(GUILD_ID).enabled, true);

    const off = fakeInteraction({ guild, customId: SETUP_IDS.off });
    await press(stores, off);

    assert.equal(stores.moderation.stateFor(GUILD_ID).enabled, false);
    assert.match(setupReplyText(off.replies[0]), /Moderation is off/);
  });
});

test('a component outside the setup panels is left to the other handlers', async () => {
  await withStores(async (stores) => {
    const handled = await handleSetupComponent(
      { customId: 'act:abc:1', guildId: GUILD_ID },
      stores,
    );
    assert.equal(handled, false);
  });
});
