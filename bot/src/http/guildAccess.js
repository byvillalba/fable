/**
 * Guild access checks for handlers: guild, permission, visibility.
 *
 * gate.js decides per route; this module decides per action inside a handler.
 */

import { PermissionsBitField } from 'discord.js';
import { HttpError } from './errors.js';
import { findMember } from './session.js';
import { NO_SERVER_ACCESS, SERVER_NOT_FOUND } from '../lib/shared/messages.js';
import { youDoNotManageAServer } from './messages.js';

/** Rejects a guild id the signed-in user may not open. */
export function assertGuildAccess(session, guildId) {
  if (!session.fableConnect) return;
  const id = String(guildId ?? '');
  if (id && session.dashboardGuilds?.has(id)) return;
  throw new HttpError(403, NO_SERVER_ACCESS);
}

/** Resolves a guild from a route id after checking dashboard access. */
export function requireGuild(context, session, guildId) {
  assertGuildAccess(session, guildId);
  const guild = context.client.guilds.cache.get(String(guildId));
  if (!guild) {
    throw new HttpError(404, SERVER_NOT_FOUND);
  }
  return guild;
}

/** Bot-wide data needs at least one server the user may manage. */
export function assertDashboardAccess(context, session) {
  if (!session.fableConnect) return;
  const hasGuild = [...(session.dashboardGuilds?.keys() ?? [])].length > 0;
  if (!hasGuild) {
    throw new HttpError(403, youDoNotManageAServer);
  }
}

/**
 * Requires a Discord permission from the signed-in user before a dashboard
 * change that has the bot act with its own (usually higher) permissions.
 *
 * The module grant decides which page opens; this check decides whether the
 * person may actually ban, kick or hand out roles. A legacy operator token is
 * already trusted and skips the check.
 */
export async function requireGuildPermission(session, guild, flag, label) {
  if (!session.fableConnect || !session.user) return;
  if (guild.ownerId === session.user.id) return;

  const member = await findMember(guild, session.user.id);
  if (!member?.permissions?.has(flag)) {
    throw new HttpError(
      403,
      `You need the "${label}" permission in this server to change that.`,
    );
  }
}

/** The permission flags the security settings can trigger. */
export const ACTION_PERMISSIONS = Object.freeze({
  ban: PermissionsBitField.Flags.BanMembers,
  kick: PermissionsBitField.Flags.KickMembers,
  timeout: PermissionsBitField.Flags.ModerateMembers,
});

/** Only the owner of that Discord server (or a legacy token) may edit access. */
export function canManageGuildAccess(session, guild) {
  if (!session.user) return true;
  return guild.ownerId === session.user.id;
}

/** Drops stored messages of servers the signed-in user may not open. */
export function visibleMessages(session, items) {
  if (!session.fableConnect) return items;
  const allowed = session.dashboardGuilds ?? new Map();
  return items.filter((item) => allowed.has(String(item.guildId)));
}
