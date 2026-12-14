/**
 * Security settings and the permissions the dashboard can warn about.
 */

import { HttpError } from '../http/errors.js';
import { SECURITY_CHECK_KEYS } from '../lib/security/index.js';
import { PermissionsBitField } from 'discord.js';

/** Security settings plus the permissions the dashboard can warn about. */
export function securityPayload(context, guild) {
  const state = context.security.get(guild.id);
  const me = guild.members.me;
  const permissions = me?.permissions;
  return {
    guildId: state.guildId,
    enabled: state.enabled,
    candyEnabled: state.candyEnabled,
    candyChannelId: state.candyChannelId,
    candyLogChannelId: state.candyLogChannelId,
    spamAction: state.spamAction,
    checks: state.checks,
    softbanCount: state.softbanCount,
    updatedAt: state.updatedAt,
    capabilities: {
      banMembers: Boolean(permissions?.has(PermissionsBitField.Flags.BanMembers)),
      kickMembers: Boolean(permissions?.has(PermissionsBitField.Flags.KickMembers)),
      moderateMembers: Boolean(permissions?.has(PermissionsBitField.Flags.ModerateMembers)),
    },
  };
}

/** Validates the optional checks object without letting strings act as true. */
export function readSecurityChecks(value, fallback) {
  if (value === undefined) return fallback;
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new HttpError(400, 'checks must be an object.');
  }
  const checks = {};
  for (const key of SECURITY_CHECK_KEYS) {
    if (value[key] === undefined) {
      checks[key] = Boolean(fallback?.[key] ?? true);
    } else if (typeof value[key] !== 'boolean') {
      throw new HttpError(400, `checks.${key} must be true or false.`);
    } else {
      checks[key] = value[key];
    }
  }
  return checks;
}
