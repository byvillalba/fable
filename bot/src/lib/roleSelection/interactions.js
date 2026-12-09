import {
  ContainerBuilder,
  MessageFlags,
  PermissionsBitField,
  TextDisplayBuilder,
} from 'discord.js';
import { COLORS } from '../shared/colors.js';
import { containerPayload } from '../shared/embedV2.js';
import { canAssignRole, roleIds } from './payload.js';
import { flattenComponents, roleMenuComponentsWithoutSelections } from './render.js';
import { ROLE_MENU_PREFIX, ROLE_MENU_REMOVE_ALL_VALUE, editRoleMenuResult } from './constants.js';
import { NO_ROLES_FROM_MENU, ROLE_MENU_UNAVAILABLE } from '../shared/messages.js';
import {
  chooseAtLeastOneRole,
  nothingChangedYourRolesAlreadyMatch,
  roleMenusOnlyWorkInAServer,
  selectedRolesNoLongerExist,
  thatOptionIsNotPart,
  thatRoleMenuWasNotCreatedBy,
  thisRoleMenuOnlyAllowsOneRole,
  youAreNoLongerAMember,
} from './messages.js';

/** True for a select interaction created by a posted role menu. */
export function isRoleMenuInteraction(interaction) {
  return Boolean(
    interaction?.isStringSelectMenu?.() &&
      String(interaction.customId ?? '').startsWith(`${ROLE_MENU_PREFIX}:`),
  );
}

export function isRoleMenuMessageFromBot(message, botId) {
  return Boolean(botId) && String(message?.author?.id ?? '') === String(botId);
}

export function reasonForRole(guild, role) {
  if (!role) return 'the role no longer exists';
  if (role.id === guild.id) return 'the @everyone role cannot be assigned';
  if (role.managed) return 'the role is managed by an integration';
  if (!canAssignRole(guild, role)) {
    return 'Fable needs Manage Roles and its highest role must be above this role';
  }
  return '';
}

/**
 * Applies one selection. Single-select menus replace the other roles from the
 * same menu with the chosen option. Multi-select menus toggle every role in the
 * chosen options, so an existing role is removed and a missing one is added.
 */
export async function applyRoleSelection({ guild, member, values, optionValues, multi }) {
  const selected = new Set((Array.isArray(values) ? values : []).map(String));
  const available = new Set((Array.isArray(optionValues) ? optionValues : []).map(String));
  const changes = [];
  const added = [];
  const removed = [];
  const failed = [];

  const rolesFor = (value) =>
    String(value)
      .split(',')
      .map((roleId) => guild.roles.cache.get(roleId.trim()))
      .filter(Boolean);

  if (!selected.size) {
    failed.push(chooseAtLeastOneRole);
    return { changes, added, removed, failed };
  }
  if (!multi && selected.size > 1) {
    failed.push(thisRoleMenuOnlyAllowsOneRole);
    return { changes, added, removed, failed };
  }
  for (const value of selected) {
    if (!available.has(value)) {
      failed.push(thatOptionIsNotPart);
      return { changes, added, removed, failed };
    }
  }

  async function add(role) {
    // A self-service menu must never grant Administrator: it would let any
    // member take over the whole server. Removal stays possible.
    if (role?.permissions?.has(PermissionsBitField.Flags.Administrator)) {
      failed.push(`"${role.name}" has Administrator and cannot be self-assigned.`);
      return;
    }
    const reason = reasonForRole(guild, role);
    if (reason) {
      failed.push(`"${role?.name || 'That role'}" could not be added: ${reason}.`);
      return;
    }
    if (member.roles.cache.has(role.id)) return;
    try {
      await member.roles.add(role, 'Role selection');
      changes.push(`Added **${role.name}**`);
      added.push(role.name);
    } catch (error) {
      failed.push(`"${role.name}" could not be added: ${error.message}.`);
    }
  }

  async function remove(role) {
    const reason = reasonForRole(guild, role);
    if (reason) {
      failed.push(`"${role?.name || 'That role'}" could not be removed: ${reason}.`);
      return;
    }
    if (!member.roles.cache.has(role.id)) return;
    try {
      await member.roles.remove(role, 'Role selection');
      changes.push(`Removed **${role.name}**`);
      removed.push(role.name);
    } catch (error) {
      failed.push(`"${role.name}" could not be removed: ${error.message}.`);
    }
  }

  if (multi) {
    for (const value of selected) {
      for (const role of rolesFor(value)) {
        if (member.roles.cache.has(role.id)) await remove(role);
        else await add(role);
      }
    }
  } else {
    const selectedValue = [...selected][0];
    const selectedRoles = rolesFor(selectedValue);
    if (!selectedRoles.length) {
      failed.push(selectedRolesNoLongerExist);
      return { changes, added, removed, failed };
    }
    for (const value of available) {
      if (value === selectedValue) continue;
      for (const role of rolesFor(value)) {
        if (member.roles.cache.has(role.id)) await remove(role);
      }
    }
    for (const role of selectedRoles) await add(role);
  }

  return { changes, added, removed, failed };
}

/** Removes every role offered by one role menu from a member. */
export async function removeRoleMenuRoles({ guild, member, menu }) {
  const changes = [];
  const removed = [];
  const failed = [];
  const roleIds = [
    ...new Set((menu?.options || []).flatMap((option) => option.roleIds || [])),
  ];

  for (const roleId of roleIds) {
    const role = guild?.roles?.cache?.get?.(roleId);
    if (!role || !member.roles.cache.has(roleId)) continue;
    try {
      await member.roles.remove(role, 'Role menu reset');
      changes.push(`Removed **${role.name}**`);
      removed.push(role.name);
    } catch (error) {
      failed.push(role.name);
    }
  }

  return { changes, removed, failed };
}

/** Builds the private Components V2 summary for a role-menu interaction. */
export function roleMenuResultContainer({
  added = [],
  removed = [],
  failed = [],
  empty = '',
} = {}) {
  const lines = [];
  if (added.length) lines.push('**Added roles**', ...added.map((name) => `• ${name}`));
  if (removed.length) lines.push('**Removed roles**', ...removed.map((name) => `• ${name}`));
  if (failed.length) lines.push('**Could not change**', ...failed.map((line) => `⚠ ${line}`));
  if (!lines.length) lines.push(empty || nothingChangedYourRolesAlreadyMatch);

  // Green when something changed, red when nothing worked, yellow otherwise.
  const accent = added.length || removed.length
    ? COLORS.success
    : failed.length
      ? COLORS.error
      : COLORS.warning;

  return new ContainerBuilder()
    .setAccentColor(accent)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(lines.join('\n').slice(0, 3900)),
    );
}

/** Clears the selected values from a posted role menu. */
export async function clearRoleMenuSelection(message) {
  if (!message?.components?.length || typeof message.edit !== 'function') return false;
  await message.edit({
    components: roleMenuComponentsWithoutSelections(message.components),
  });
  return true;
}

/** Answers a role-menu select and changes the member's roles. */
export async function handleRoleMenuInteraction(interaction, store = null) {
  if (!interaction.inGuild()) {
    await interaction
      .reply(containerPayload(roleMenusOnlyWorkInAServer, { tone: 'error' }))
      .catch(() => {});
    return;
  }

  // Never trust a select just because its custom id starts with our prefix:
  // another bot or a webhook could post a lookalike with a powerful role.
  const botId = interaction.client?.user?.id;
  if (
    !isRoleMenuMessageFromBot(interaction.message, botId) ||
    String(interaction.message?.guildId ?? '') !== String(interaction.guildId ?? '')
  ) {
    await interaction
      .reply(containerPayload(thatRoleMenuWasNotCreatedBy, { tone: 'error' }))
      .catch(() => {});
    return;
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const [, menuId, flag] = String(interaction.customId).split(':');
  const multi = flag === '1';
  const menu = store?.get?.(menuId);
  if (!menu || menu.guildId !== String(interaction.guildId ?? '')) {
    await editRoleMenuResult(interaction, {
      failed: [ROLE_MENU_UNAVAILABLE],
    });
    return;
  }

  const select = flattenComponents(interaction.message?.components).find(
    (component) => component.customId === interaction.customId,
  );
  const selectOptions = Array.isArray(select?.options) ? select.options : [];
  const optionValues = selectOptions.map((option) => String(option.value)).filter(Boolean);
  const values = [...(interaction.values || [])];
  const wantsReset = values.includes(ROLE_MENU_REMOVE_ALL_VALUE);

  if (!values.length || (!wantsReset && !optionValues.length)) {
    await editRoleMenuResult(interaction, {
      failed: [ROLE_MENU_UNAVAILABLE],
    });
    return;
  }

  const guild = interaction.guild;
  const member =
    guild.members.cache.get(interaction.user.id) ||
    (await guild.members.fetch(interaction.user.id).catch(() => null));
  if (!member) {
    await editRoleMenuResult(interaction, {
      failed: [youAreNoLongerAMember],
    });
    return;
  }

  if (wantsReset) {
    const result = await removeRoleMenuRoles({ guild, member, menu });
    await interaction
      .editReply({
        components: [
          roleMenuResultContainer({
            removed: result.removed,
            failed: result.failed.map((name) => `"${name}" could not be removed.`),
            empty: NO_ROLES_FROM_MENU,
          }),
        ],
        flags: MessageFlags.Ephemeral | MessageFlags.IsComponentsV2,
      })
      .catch(() => {});
    await clearRoleMenuSelection(interaction.message).catch((error) => {
      console.warn('[role-menus] Could not clear the dropdown selection:', error.message);
    });
    return;
  }

  const result = await applyRoleSelection({
    guild,
    member,
    values,
    optionValues,
    multi,
  });

  await interaction
    .editReply({
      components: [
        roleMenuResultContainer({
          added: result.added,
          removed: result.removed,
          failed: result.failed,
        }),
      ],
      flags: MessageFlags.Ephemeral | MessageFlags.IsComponentsV2,
    })
    .catch(() => {});
  await clearRoleMenuSelection(interaction.message).catch((error) => {
    console.warn('[role-menus] Could not clear the dropdown selection:', error.message);
  });
}
