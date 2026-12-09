/**
 * JSON shapes for the access page and the moderation command permissions.
 */

import { memberAvatar } from './team.js';
import { COLOR_HEX } from '../lib/shared/colors.js';
import { HttpError } from '../http/errors.js';
import { isOwner, isPrimaryOwner, primaryOwnerIds } from '../http/owner.js';
import { findMember } from '../http/session.js';
import { MAX_ACCESS_RULES, isModuleId } from '../lib/core/dashboardAccess.js';
import { MAX_ROLES_PER_RULE } from '../lib/joinRoles/index.js';
import { PermissionsBitField } from 'discord.js';
import { enterAValidDiscordUserID, everyEntryInRolesNeedsDiscordRole } from './replies.js';

/** The permission each moderation command checks when it runs. */
export const MODERATION_COMMAND_ACCESS = Object.freeze([
  {
    command: 'ban',
    permissionName: 'Ban Members',
    permission: PermissionsBitField.Flags.BanMembers,
  },
  {
    command: 'kick',
    permissionName: 'Kick Members',
    permission: PermissionsBitField.Flags.KickMembers,
  },
  {
    command: 'timeout',
    permissionName: 'Moderate Members',
    permission: PermissionsBitField.Flags.ModerateMembers,
  },
  {
    command: 'untimeout',
    permissionName: 'Moderate Members',
    permission: PermissionsBitField.Flags.ModerateMembers,
  },
  {
    command: 'warn',
    permissionName: 'Moderate Members',
    permission: PermissionsBitField.Flags.ModerateMembers,
  },
]);

/** Cap for the optional member list so a large server stays a small response. */
export const MAX_ACCESS_MEMBERS = 500;

/** Rejects an access payload that names an unknown area or a broken Discord id. */
export function validateAccessInput(input) {
  if (input.restricted !== undefined && typeof input.restricted !== 'boolean') {
    throw new HttpError(400, 'restricted must be true or false.');
  }

  for (const [key, idKey] of [
    ['roles', 'roleIds'],
    ['users', 'userId'],
  ]) {
    const list = input[key];
    if (list === undefined) continue;
    if (!Array.isArray(list)) {
      throw new HttpError(400, `${key} must be a list.`);
    }
    if (list.length > MAX_ACCESS_RULES) {
      throw new HttpError(400, `A server can have at most ${MAX_ACCESS_RULES} ${key}.`);
    }
    for (const item of list) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        throw new HttpError(400, `Every entry in ${key} must be an object.`);
      }
      if (key === 'roles') {
        // One rule may cover several roles; the old one-role shape still works.
        const ids = Array.isArray(item.roleIds)
          ? item.roleIds
          : item.roleId !== undefined
            ? [item.roleId]
            : [];
        if (!ids.length || ids.length > MAX_ROLES_PER_RULE) {
          throw new HttpError(400, `Every role rule needs 1 to ${MAX_ROLES_PER_RULE} roles.`);
        }
        if (ids.some((id) => !/^\d{5,25}$/.test(String(id ?? '')))) {
          throw new HttpError(400, everyEntryInRolesNeedsDiscordRole);
        }
      } else if (!/^\d{5,25}$/.test(String(item[idKey] ?? ''))) {
        throw new HttpError(400, `Every entry in ${key} needs a Discord id.`);
      }
      if (item.modules !== undefined && !Array.isArray(item.modules)) {
        throw new HttpError(400, 'modules must be a list.');
      }
      for (const moduleId of item.modules ?? []) {
        if (!isModuleId(moduleId)) {
          throw new HttpError(400, `Unknown dashboard area: ${moduleId}`);
        }
      }
    }
  }
}

/** The owner list plus whether the signed-in user may change it. */
export async function ownersPayload(context, session) {
  const primary = [...(await primaryOwnerIds(context))];
  const extra = (context.botOwners?.list() ?? []).filter((id) => !primary.includes(id));
  return {
    owners: [
      ...primary.map((id) => ({ id, source: 'primary' })),
      ...extra.map((id) => ({ id, source: 'dashboard' })),
    ],
    canManage: !session.user || (await isPrimaryOwner(context, session.user.id)),
  };
}

export function accessRole(role) {
  return {
    id: role.id,
    name: role.name,
    color: role.hexColor === COLOR_HEX.roleNone ? null : role.hexColor,
  };
}

/** Who the member is and which role, owner status or admin flag grants the permission. */
export function accessPerson(member, guild, permission) {
  const person = {
    id: member.id,
    name: member.displayName || member.user?.username || member.id,
    avatarUrl:
      typeof member.user?.displayAvatarURL === 'function'
        ? member.user.displayAvatarURL({ size: 64 })
        : null,
  };

  if (member.id === guild.ownerId) {
    return { ...person, reason: 'owner', roles: [] };
  }

  const roles = [...(member.roles?.cache?.values?.() ?? [])]
    .filter(
      (role) =>
        role.permissions?.has(PermissionsBitField.Flags.Administrator) ||
        role.permissions?.has(permission, false),
    )
    .sort((a, b) => (Number(b.position) || 0) - (Number(a.position) || 0));
  const administrator = roles.some((role) =>
    role.permissions?.has(PermissionsBitField.Flags.Administrator),
  );

  return {
    ...person,
    reason: administrator ? 'administrator' : roles.length ? 'role' : 'permission',
    roles: roles.map(accessRole),
  };
}

export function highestRolePosition(member) {
  const positions = [...(member.roles?.cache?.values?.() ?? [])].map(
    (role) => Number(role.position) || 0,
  );
  return positions.length ? Math.max(...positions) : 0;
}

/** Server owner first, then the highest role, then the display name. */
export function byAccessRank(a, b, guild) {
  const aOwner = a.id === guild.ownerId;
  const bOwner = b.id === guild.ownerId;
  if (aOwner !== bOwner) return aOwner ? -1 : 1;

  const roleRank = highestRolePosition(b) - highestRolePosition(a);
  if (roleRank !== 0) return roleRank;

  return (a.displayName || a.user?.username || a.id).localeCompare(
    b.displayName || b.user?.username || b.id,
    'en',
  );
}

/**
 * Reads which roles and, on request, which members can use each moderation
 * command. The command code checks the same Discord permission at runtime;
 * this is a read-only overview for the dashboard.
 */
export function moderationAccessPayload(guild, membersLoaded) {
  const commands = MODERATION_COMMAND_ACCESS.map(({ command, permissionName, permission }) => {
    const roles = [...guild.roles.cache.values()]
      .filter((role) => !role.managed && role.permissions?.has(permission))
      .sort((a, b) => b.position - a.position)
      .map(accessRole);

    if (!membersLoaded) return { command, permissionName, roles };

    const allowed = [...guild.members.cache.values()].filter(
      (member) => member.id === guild.ownerId || member.permissions?.has(permission),
    );
    const members = allowed
      .filter((member) => !member.user?.bot)
      .sort((a, b) => byAccessRank(a, b, guild))
      .map((member) => accessPerson(member, guild, permission));
    const bots = allowed
      .filter((member) => member.user?.bot)
      .sort((a, b) => byAccessRank(a, b, guild))
      .map((member) => accessPerson(member, guild, permission));

    return {
      command,
      permissionName,
      roles,
      members: members.slice(0, MAX_ACCESS_MEMBERS),
      memberCount: members.length,
      bots: bots.slice(0, MAX_ACCESS_MEMBERS),
      botCount: bots.length,
      truncated: members.length > MAX_ACCESS_MEMBERS || bots.length > MAX_ACCESS_MEMBERS,
    };
  });

  return { membersLoaded, commands };
}

export function memberRoleIds(guild, member) {
  const cache = member.roles?.cache;
  if (!cache) return [];
  const position = (role) =>
    guild.roles?.cache?.get?.(role.id)?.position ?? role.position ?? 0;
  return [...cache.values()]
    .filter((role) => role.id !== guild.id)
    .sort((a, b) => position(b) - position(a))
    .map((role) => role.id);
}

/** One member as the access editor shows them: name, avatar and server roles. */
export function memberSummary(guild, member) {
  return {
    id: member.id,
    name: member.displayName ?? member.user?.username ?? member.id,
    username: member.user?.username ?? '',
    avatarUrl: memberAvatar(member),
    roleIds: memberRoleIds(guild, member),
    isOwner: member.id === guild.ownerId,
  };
}

/** Human members of a server for the dashboard access picker. */
export async function listMembers(guild) {
  if (!guild.members?.fetch) return { members: [], truncated: false };
  try {
    // The list endpoint caps the response, so a huge server stays cheap.
    await guild.members.fetch({ limit: 1000 });
  } catch {
    // Fall back to whatever is cached.
  }
  const cached = [...guild.members.cache.values()];
  const members = cached
    .filter((member) => !member.user?.bot)
    .slice(0, 1000)
    .map((member) => memberSummary(guild, member))
    .sort((a, b) => a.name.localeCompare(b.name, 'en'));
  // memberCount includes bots, which are not offered in the picker.
  const botCount = cached.filter((member) => member.user?.bot).length;
  const humanCount = Math.max(0, (guild.memberCount ?? members.length) - botCount);

  return { members, truncated: humanCount > members.length };
}

/** Resolves a pasted user id without loading the whole member list again. */
export async function lookupMember(guild, userId) {
  const id = String(userId ?? '').trim();
  if (!/^\d{5,25}$/.test(id)) {
    throw new HttpError(400, enterAValidDiscordUserID);
  }
  const member = await findMember(guild, id);
  return { member: member ? memberSummary(guild, member) : null };
}
