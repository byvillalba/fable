/**
 * Who may use /setup.
 *
 * The dashboard can switch /setup off for a server and name the roles that may
 * use it. With no role picked, only members with "Manage Server" pass.
 */

import { PermissionsBitField } from 'discord.js';
import { serverManagerCanTurnIt } from './messages.js';
import { youNeedPermission } from '../shared/messages.js';

/** One rule with more roles is unusable; the dashboard has the same limit. */
export const MAX_SETUP_ROLES = 10;

/** True for the server owner, an administrator or "Manage Server". */
export function hasManageServer(member) {
  if (!member) return false;
  const guild = member.guild;
  if (guild?.ownerId && member.id === guild.ownerId) return true;

  const permissions = member.permissions;
  if (!permissions?.has) return false;
  return Boolean(
    permissions.has(PermissionsBitField.Flags.Administrator) ||
      permissions.has(PermissionsBitField.Flags.ManageGuild),
  );
}

/** The role ids that may use /setup, in a clean order. */
export function setupRoleIds(settings) {
  const ids = settings?.setup?.roleIds;
  if (!Array.isArray(ids)) return [];
  return ids
    .map((id) => String(id ?? '').trim())
    .filter(Boolean)
    .slice(0, MAX_SETUP_ROLES);
}

/** The dashboard switch defaults to on for servers that never saved it. */
export function isSetupEnabled(settings) {
  return settings?.setup?.enabled !== false;
}

/** True when this member may run /setup on this server. */
export function canUseSetup({ member, settings } = {}) {
  if (!isSetupEnabled(settings)) return false;
  if (hasManageServer(member)) return true;

  const roles = member?.roles?.cache;
  return setupRoleIds(settings).some((roleId) => Boolean(roles?.has?.(roleId)));
}

/** The private answer for a member who may not run /setup. */
export function setupRefusal(settings, guild) {
  if (!isSetupEnabled(settings)) {
    return (
      'The /setup command is switched off on this server. ' +
      serverManagerCanTurnIt
    );
  }

  const names = setupRoleIds(settings)
    .map((roleId) => guild?.roles?.cache?.get?.(roleId)?.name)
    .filter(Boolean);

  if (!names.length) {
    return youNeedPermission('Manage Server', 'use /setup');
  }

  return (
    'You need the "Manage Server" permission or one of these roles to use /setup: ' +
    `${names.map((name) => `**${name}**`).join(', ')}.`
  );
}
