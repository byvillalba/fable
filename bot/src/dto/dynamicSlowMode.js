/**
 * Settings plus the live activity numbers.
 */

import { HttpError } from '../http/errors.js';
import { PermissionsBitField } from 'discord.js';

/** Dynamic slow mode settings plus the live activity numbers. */
export function dynamicSlowModePayload(context, guild) {
  const config = context.dynamicSlowMode.get(guild.id);
  const status = context.dynamicSlowModeManager?.statusFor(guild.id, config) ?? {
    currentSeconds: null,
    ratePerMinute: 0,
    messageCount: 0,
  };
  const permissions = guild.members.me?.permissions;
  return {
    guildId: config.guildId,
    enabled: config.enabled,
    channelId: config.channelId,
    quietSeconds: config.quietSeconds,
    busySeconds: config.busySeconds,
    quietRate: config.quietRate,
    busyRate: config.busyRate,
    windowMinutes: config.windowMinutes,
    currentSeconds: status.currentSeconds,
    ratePerMinute: status.ratePerMinute,
    messageCount: status.messageCount,
    updatedAt: config.updatedAt,
    capabilities: {
      manageChannels: Boolean(permissions?.has(PermissionsBitField.Flags.ManageChannels)),
    },
  };
}

/** Reads one whole number of the dynamic slow mode payload. */
export function readSlowModeInteger(value, min, max, label) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new HttpError(400, `${label} must be a whole number between ${min} and ${max}.`);
  }
  return value;
}
