/**
 * Auto slow mode settings (area: dynamic-slow-mode).
 */

import { dynamicSlowModePayload, readSlowModeInteger } from '../dto/dynamicSlowMode.js';
import { HttpError } from '../http/errors.js';
import { requireGuild } from '../http/guildAccess.js';
import { readJsonBody, sendJson } from '../http/respond.js';
import {
  MAX_SLOW_MODE_RATE,
  MAX_SLOW_MODE_SECONDS,
  MAX_WINDOW_MINUTES,
  MIN_SLOW_MODE_SECONDS,
  MIN_WINDOW_MINUTES,
  isSlowModeChannel,
} from '../lib/dynamicSlowMode/index.js';
import { readText } from '../messages/compose.js';
import { PermissionsBitField } from 'discord.js';
import {
  chooseAnExistingTextChannelForDynamic,
  dynamicSlowModeIsNotAvailableYet,
  pickAChannelBeforeSwitchingDynamicSlow,
} from './replies.js';
import { needPermission } from '../lib/shared/messages.js';

/**
 * GET /api/guilds/:guildId/dynamic-slow-mode
 * Requires the "dynamic-slow-mode" dashboard area.
 */
export async function getSlowMode(context, req, res, session, params) {
  const dynamicSlowModeMatch = params;

  const guild = requireGuild(context, session, decodeURIComponent(dynamicSlowModeMatch[1]));
  sendJson(res, 200, { dynamicSlowMode: dynamicSlowModePayload(context, guild) });
}

/**
 * POST /api/guilds/:guildId/dynamic-slow-mode
 * Requires the "dynamic-slow-mode" dashboard area.
 */
export async function saveSlowMode(context, req, res, session, params) {
  const dynamicSlowModeMatch = params;

  const guild = requireGuild(context, session, decodeURIComponent(dynamicSlowModeMatch[1]));
  if (!context.dynamicSlowMode) {
    throw new HttpError(503, dynamicSlowModeIsNotAvailableYet);
  }
  const body = await readJsonBody(req);
  const current = context.dynamicSlowMode.get(guild.id);

  if (body.enabled !== undefined && typeof body.enabled !== 'boolean') {
    throw new HttpError(400, 'enabled must be true or false.');
  }

  const channelId =
    body.channelId === undefined
      ? current.channelId
      : readText(body.channelId, 32, 'channelId');
  if (channelId) {
    const channel = guild.channels.cache.get(channelId);
    if (!isSlowModeChannel(channel)) {
      throw new HttpError(400, chooseAnExistingTextChannelForDynamic);
    }
    const permissions = channel.permissionsFor(guild.members.me);
    if (!permissions?.has(PermissionsBitField.Flags.ManageChannels)) {
      throw new HttpError(400, needPermission('Manage Channels'));
    }
  }

  const enabled = body.enabled === undefined ? current.enabled : body.enabled;
  const quietSeconds =
    body.quietSeconds === undefined
      ? current.quietSeconds
      : readSlowModeInteger(
          body.quietSeconds,
          MIN_SLOW_MODE_SECONDS,
          MAX_SLOW_MODE_SECONDS,
          'quietSeconds',
        );
  const busySeconds =
    body.busySeconds === undefined
      ? current.busySeconds
      : readSlowModeInteger(
          body.busySeconds,
          MIN_SLOW_MODE_SECONDS,
          MAX_SLOW_MODE_SECONDS,
          'busySeconds',
        );
  const quietRate =
    body.quietRate === undefined
      ? current.quietRate
      : readSlowModeInteger(body.quietRate, 0, MAX_SLOW_MODE_RATE, 'quietRate');
  const busyRate =
    body.busyRate === undefined
      ? current.busyRate
      : readSlowModeInteger(body.busyRate, 1, MAX_SLOW_MODE_RATE, 'busyRate');
  const windowMinutes =
    body.windowMinutes === undefined
      ? current.windowMinutes
      : readSlowModeInteger(
          body.windowMinutes,
          MIN_WINDOW_MINUTES,
          MAX_WINDOW_MINUTES,
          'windowMinutes',
        );

  if (enabled && !channelId) {
    throw new HttpError(400, pickAChannelBeforeSwitchingDynamicSlow);
  }
  if (busySeconds < quietSeconds) {
    throw new HttpError(400, 'busySeconds must be at least quietSeconds.');
  }
  if (busyRate <= quietRate) {
    throw new HttpError(400, 'busyRate must be greater than quietRate.');
  }

  const next = await context.dynamicSlowMode.update(guild.id, {
    enabled,
    channelId,
    quietSeconds,
    busySeconds,
    quietRate,
    busyRate,
    windowMinutes,
  });
  await context.dynamicSlowModeManager?.handleSettingsChange(current, next).catch((error) => {
    console.warn('[slow-mode] Could not apply the saved settings:', error.message);
  });
  sendJson(res, 200, { dynamicSlowMode: dynamicSlowModePayload(context, guild) });
}
