import { ActionRowBuilder, StringSelectMenuBuilder } from 'discord.js';
import { coerceText } from '../shared/text.js';
import { roleIds } from './payload.js';
import {
  DEFAULT_REMOVE_ALL_LABEL,
  MAX_EMOJI,
  MAX_LABEL,
  MAX_OPTION_DESCRIPTION,
  MAX_ROLES_PER_OPTION,
  MAX_ROLE_MENUS,
  MAX_SELECT_OPTIONS,
  ROLE_MENU_PREFIX,
  ROLE_MENU_REMOVE_ALL_VALUE,
} from './constants.js';
import { roleMenusMustBeAList, selectedRoleMenuNoLongerExists } from './messages.js';

/** Validates the role-menu ids attached to a message part. */
export function roleMenuIds(value) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new Error(roleMenusMustBeAList);
  const ids = [
    ...new Set(value.map((id) => coerceText(id, 64)).filter(Boolean)),
  ];
  if (ids.length > MAX_ROLE_MENUS) {
    throw new Error(`A message can include at most ${MAX_ROLE_MENUS} role menus.`);
  }
  return ids;
}

/** Loads the selected menus and verifies that they belong to the server. */
export function selectedRoleMenus(guild, store, value) {
  return roleMenuIds(value).map((id) => {
    const menu = store?.get?.(id);
    if (!menu || menu.guildId !== guild?.id) {
      throw new Error(selectedRoleMenuNoLongerExists);
    }
    return menu;
  });
}

export function optionLabel(option) {
  return String(option.label || option.roleName || 'Role').slice(0, 100);
}

export function liveOptions(guild, menu) {
  const options = (menu.options || [])
    .map((option) => {
      const roles = (option.roleIds || [])
        .map((roleId) => guild?.roles?.cache?.get?.(roleId))
        .filter((role) => role && role.id !== guild.id && !role.managed)
        .slice(0, MAX_ROLES_PER_OPTION);
      return roles.length
        ? {
            ...option,
            roleIds: roles.map((role) => role.id),
            roleName: roles.map((role) => role.name).join(' + '),
          }
        : null;
    })
    .filter(Boolean)
    .slice(0, MAX_SELECT_OPTIONS);

  if (!options.length) {
    throw new Error(`"${menu.title}" has no roles that still exist.`);
  }
  return options;
}

export function addSelectOption(select, option) {
  const entry = {
    label: String(option.label).slice(0, 100),
    value: option.value,
    ...(option.description ? { description: option.description.slice(0, 100) } : {}),
  };
  const builderOption = { ...entry };
  if (option.emoji) {
    // Discord validates emoji in the option object; an invalid one would
    // fail the whole message, so only pass it when it looks usable.
    try {
      new StringSelectMenuBuilder().addOptions({ ...entry, emoji: option.emoji });
      builderOption.emoji = option.emoji;
    } catch {
      /* drop the invalid emoji */
    }
  }
  select.addOptions(builderOption);
}

export function removeAllOption(menu) {
  return {
    label: coerceText(menu.removeAllLabel, MAX_LABEL) || DEFAULT_REMOVE_ALL_LABEL,
    value: ROLE_MENU_REMOVE_ALL_VALUE,
    description: coerceText(menu.removeAllDescription, MAX_OPTION_DESCRIPTION),
    emoji: coerceText(menu.removeAllEmoji, MAX_EMOJI),
  };
}

export function menuSelect(menu, options) {
  const resetOption = menu.removeAll === 'dropdown' ? removeAllOption(menu) : null;
  const roleOptions = options.slice(
    0,
    resetOption ? MAX_SELECT_OPTIONS - 1 : MAX_SELECT_OPTIONS,
  );
  const select = new StringSelectMenuBuilder()
    .setCustomId(`${ROLE_MENU_PREFIX}:${menu.id}:${menu.multi ? 1 : 0}`)
    .setPlaceholder(menu.title.slice(0, 150) || (menu.multi ? 'Select roles' : 'Select a role'))
    .setMinValues(1)
    .setMaxValues(menu.multi ? roleOptions.length + (resetOption ? 1 : 0) : 1);

  if (resetOption && menu.removeAllPosition === 'top') addSelectOption(select, resetOption);

  for (const option of roleOptions) {
    addSelectOption(select, {
      label: optionLabel(option),
      // One option may carry up to three roles; the interaction applies them all.
      value: option.roleIds.join(','),
      description: option.description,
      emoji: option.emoji,
    });
  }

  if (resetOption && menu.removeAllPosition !== 'top') addSelectOption(select, resetOption);

  return new ActionRowBuilder().addComponents(select);
}

/**
 * One role menu as only its dropdown row. The message around it is fully
 * controlled by the dashboard, so no heading or container is added.
 */
export function buildRoleMenuRow(guild, menu) {
  return menuSelect(menu, liveOptions(guild, menu));
}

/**
 * Builds one dropdown row per stored menu. Used for older message parts that
 * still store menus on the part; new component messages carry their menus in
 * row nodes instead.
 */
export function buildRoleMenuRows(guild, store, value) {
  return selectedRoleMenus(guild, store, value).map((menu) => buildRoleMenuRow(guild, menu));
}

/**
 * The same message components without selected dropdown values. Editing a
 * message with these clears the client-side selection after an interaction.
 */
export function roleMenuComponentsWithoutSelections(components) {
  const json = JSON.parse(
    JSON.stringify(
      (components || []).map((component) =>
        typeof component?.toJSON === 'function' ? component.toJSON() : component,
      ),
    ),
  );

  const strip = (node) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const entry of node) strip(entry);
      return;
    }
    if (Array.isArray(node.options)) {
      for (const option of node.options) delete option.default;
    }
    for (const value of Object.values(node)) strip(value);
  };
  strip(json);
  return json;
}

/** Every component of a message, including rows inside Containers. */
export function flattenComponents(components, out = []) {
  for (const component of components || []) {
    if (!component) continue;
    out.push(component);
    if (Array.isArray(component.components)) flattenComponents(component.components, out);
  }
  return out;
}
