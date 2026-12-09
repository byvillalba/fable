import { PermissionsBitField } from 'discord.js';
import { COLOR_HEX } from '../shared/colors.js';
import { coerceText, parseArrayJson } from '../shared/text.js';
import {
  DANGEROUS_PERMISSIONS,
  DEFAULT_REMOVE_ALL_LABEL,
  MAX_DESCRIPTION,
  MAX_EMOJI,
  MAX_LABEL,
  MAX_OPTION_DESCRIPTION,
  MAX_ROLES_PER_OPTION,
  MAX_ROLE_OPTIONS,
  MAX_SELECT_OPTIONS,
  MAX_TITLE,
  REMOVE_ALL_MODES,
  REMOVE_ALL_POSITIONS,
} from './constants.js';
import {
  eachRoleCanOnlyAppearOnce,
  everyoneRoleCannotBeAssignedThrough,
  roleDropdownNeedsAPlaceholder,
  roleMenuNeedsAtLeastOneRole,
} from './messages.js';

export function roleIds(value, limit = MAX_SELECT_OPTIONS) {
  return [
    ...new Set(
      (Array.isArray(value) ? value : [])
        .map((roleId) => coerceText(roleId, 32))
        .filter(Boolean),
    ),
  ].slice(0, limit);
}

/** Permission labels that make a role unsafe to hand out without review. */
export function dangerousPermissionsForRole(role) {
  if (!role?.permissions) return [];
  if (role.permissions.has(PermissionsBitField.Flags.Administrator)) {
    return ['Administrator'];
  }
  return DANGEROUS_PERMISSIONS.filter(([, flag]) => role.permissions.has(flag)).map(
    ([label]) => label,
  );
}

/** Whether Fable can add and remove the role with its current position. */
export function canAssignRole(guild, role) {
  const me = guild?.members?.me;
  const highest = me?.roles?.highest;
  return Boolean(
    role &&
      me?.permissions?.has(PermissionsBitField.Flags.ManageRoles) &&
      highest &&
      Number(role.position) < Number(highest.position),
  );
}

export function rolePayload(guild, option) {
  const roleIds = Array.isArray(option.roleIds)
    ? option.roleIds.map(String).filter(Boolean)
    : [String(option.roleId ?? '')].filter(Boolean);
  const roles = roleIds
    .map((roleId) => guild?.roles?.cache?.get?.(roleId))
    .filter(Boolean)
    .map((role) => ({
      id: role.id,
      name: role.name,
      color: role.hexColor && role.hexColor !== COLOR_HEX.roleNone ? role.hexColor : null,
      dangerousPermissions: dangerousPermissionsForRole(role),
      assignable: canAssignRole(guild, role),
    }));

  return {
    ...option,
    roleIds,
    roles,
    // Kept flat for dashboards that still read one role per option.
    roleName: roles.map((role) => role.name).join(' + '),
    color: roles[0]?.color ?? null,
    dangerousPermissions: [...new Set(roles.flatMap((role) => role.dangerousPermissions))],
    assignable: roles.length === roleIds.length && roles.every((role) => role.assignable),
  };
}

/** Enriches a stored menu with live role names, colours and warnings. */
export function roleMenuPayload(guild, menu) {
  const options = (menu?.options || []).map((option) => rolePayload(guild, option));
  const warnings = [];

  for (const option of options) {
    if (!option.roles.length) {
      warnings.push(`The roles for "${option.label || 'an option'}" no longer exist.`);
      continue;
    }
    if (option.roles.length < option.roleIds.length) {
      warnings.push(`Some roles for "${option.label || 'an option'}" no longer exist.`);
    }
    for (const role of option.roles) {
      if (role.dangerousPermissions.length) {
        warnings.push(
          `Role "${role.name}" has dangerous permissions: ${role.dangerousPermissions.join(', ')}.`,
        );
      }
      if (!role.assignable) {
        warnings.push(
          `Fable cannot assign "${role.name}" yet. It needs Manage Roles and its highest role must be above this role.`,
        );
      }
    }
  }

  return {
    ...menu,
    options,
    warnings,
  };
}

/** Name of the automatic remove-all action for one reusable role menu. */
export function roleMenuResetActionName(menu) {
  const label = coerceText(menu?.removeAllLabel, 100) || DEFAULT_REMOVE_ALL_LABEL;
  const title = coerceText(menu?.title, 60) || 'Role menu';
  return coerceText(`${label} · ${title}`, 60);
}

/**
 * Creates the remove-all action for a menu when the button mode is selected.
 * Any existing action is renamed; dropdown or none modes remove it. The action
 * stores the menu id, so later menu edits use the current roles automatically.
 */
export async function ensureRoleMenuResetAction(actions, guild, menu) {
  const guildId = String(guild?.id ?? menu?.guildId ?? '');
  if (
    !actions ||
    !guildId ||
    !menu?.id ||
    typeof actions.create !== 'function' ||
    typeof actions.findByRoleMenu !== 'function'
  ) {
    return null;
  }

  const existing = actions.findByRoleMenu(guildId, menu.id);
  if (menu.removeAll !== 'button') {
    if (existing && typeof actions.remove === 'function') {
      await actions.remove(existing.id);
    }
    return null;
  }

  const name = roleMenuResetActionName(menu);
  if (existing) {
    if (existing.name !== name && typeof actions.rename === 'function') {
      await actions.rename(existing.id, name);
    }
    return existing;
  }

  return actions.create(guildId, {
    name,
    type: 'role-reset',
    roleMenuId: menu.id,
  });
}

export function normalizeOption(guild, input, index) {
  // Accept both the new roleIds list and the old single roleId field.
  const rawRoleIds = (Array.isArray(input?.roleIds) ? input.roleIds : [input?.roleId])
    .map((roleId) => coerceText(roleId, 32))
    .filter(Boolean);
  const roleIds = [...new Set(rawRoleIds)];
  if (!roleIds.length) {
    throw new Error(`Option ${index + 1} needs an existing role.`);
  }
  if (roleIds.length > MAX_ROLES_PER_OPTION) {
    throw new Error(`Option ${index + 1} can have at most ${MAX_ROLES_PER_OPTION} roles.`);
  }

  const roles = roleIds.map((roleId) => {
    const role = guild?.roles?.cache?.get?.(roleId);
    if (!role) {
      throw new Error(`Option ${index + 1} needs an existing role.`);
    }
    if (role.id === guild.id) {
      throw new Error(everyoneRoleCannotBeAssignedThrough);
    }
    if (role.managed) {
      throw new Error(`"${role.name}" is managed by an integration and cannot be assigned.`);
    }
    return role;
  });

  const defaultLabel = roles.map((role) => role.name).join(' + ');
  return {
    roleIds,
    label: coerceText(input?.label, MAX_LABEL) || defaultLabel.slice(0, MAX_LABEL),
    description: coerceText(input?.description, MAX_OPTION_DESCRIPTION),
    emoji: coerceText(input?.emoji, MAX_EMOJI),
  };
}

export function normalizeMenu(guild, input) {
  const title = coerceText(input?.title, MAX_TITLE);
  if (!title) throw new Error(roleDropdownNeedsAPlaceholder);

  const options = (Array.isArray(input?.options) ? input.options : []).map((option, index) =>
    normalizeOption(guild, option, index),
  );
  if (!options.length) throw new Error(roleMenuNeedsAtLeastOneRole);
  if (options.length > MAX_ROLE_OPTIONS) {
    throw new Error(`A role menu can have at most ${MAX_ROLE_OPTIONS} options.`);
  }

  const seen = new Set();
  for (const option of options) {
    for (const roleId of option.roleIds) {
      if (seen.has(roleId)) {
        throw new Error(eachRoleCanOnlyAppearOnce);
      }
      seen.add(roleId);
    }
  }

  return {
    title,
    description: coerceText(input?.description, MAX_DESCRIPTION),
    emoji: coerceText(input?.emoji, MAX_EMOJI),
    multi: Boolean(input?.multi),
    removeAll: REMOVE_ALL_MODES.includes(input?.removeAll) ? input.removeAll : 'button',
    removeAllPosition: REMOVE_ALL_POSITIONS.includes(input?.removeAllPosition)
      ? input.removeAllPosition
      : 'bottom',
    removeAllLabel: coerceText(input?.removeAllLabel, MAX_LABEL) || DEFAULT_REMOVE_ALL_LABEL,
    removeAllDescription: coerceText(input?.removeAllDescription, MAX_OPTION_DESCRIPTION),
    removeAllEmoji: coerceText(input?.removeAllEmoji, MAX_EMOJI),
    options,
  };
}

export function menuFromRow(row) {
  return {
    id: String(row.id),
    guildId: String(row.guild_id),
    title: String(row.title),
    description: String(row.description ?? ''),
    emoji: String(row.emoji ?? ''),
    multi: row.multi !== 0,
    removeAll: REMOVE_ALL_MODES.includes(row.remove_all) ? row.remove_all : 'button',
    removeAllPosition: REMOVE_ALL_POSITIONS.includes(row.remove_all_position)
      ? row.remove_all_position
      : 'bottom',
    removeAllLabel: String(row.remove_all_label ?? '') || DEFAULT_REMOVE_ALL_LABEL,
    removeAllDescription: String(row.remove_all_description ?? ''),
    removeAllEmoji: String(row.remove_all_emoji ?? ''),
    options: parseArrayJson(row.options_json).map((option) => ({
      roleIds: Array.isArray(option?.roleIds)
        ? option.roleIds.map(String).filter(Boolean)
        : [String(option?.roleId ?? '')].filter(Boolean),
      label: String(option?.label ?? ''),
      description: String(option?.description ?? ''),
      emoji: String(option?.emoji ?? ''),
    })),
    createdAt: String(row.created_at ?? ''),
    updatedAt: String(row.updated_at ?? ''),
  };
}
