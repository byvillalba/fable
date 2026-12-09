/**
 * Auto delete settings for one clean channel (area: auto-delete).
 */

import { PermissionsBitField } from 'discord.js';
import { autoDeletePayload } from '../dto/autoDelete.js';
import { HttpError } from '../http/errors.js';
import { requireGuild } from '../http/guildAccess.js';
import { readJsonBody, sendJson } from '../http/respond.js';
import { isAutoDeleteChannel } from '../lib/autoDelete/index.js';
import { readText } from '../messages/compose.js';
import {
  autoDeleteIsNotAvailableYet,
  chooseAnExistingTextChannelForAuto,
  pickAChannelBeforeSwitchingAutoDelete,
} from './replies.js';
import { needPermission } from '../lib/shared/messages.js';

/**
 * GET /api/guilds/:guildId/auto-delete
 * Requires the "auto-delete" dashboard area.
 */
export async function getAutoDelete(context, req, res, session, params) {
  const guild = requireGuild(context, session, decodeURIComponent(params[1]));
  sendJson(res, 200, { autoDelete: autoDeletePayload(context, guild) });
}

/**
 * POST /api/guilds/:guildId/auto-delete
 * Requires the "auto-delete" dashboard area.
 */
export async function saveAutoDelete(context, req, res, session, params) {
  const guild = requireGuild(context, session, decodeURIComponent(params[1]));
  if (!context.autoDelete) {
    throw new HttpError(503, autoDeleteIsNotAvailableYet);
  }

  const body = await readJsonBody(req);
  const current = context.autoDelete.get(guild.id);

  if (body.enabled !== undefined && typeof body.enabled !== 'boolean') {
    throw new HttpError(400, 'enabled must be true or false.');
  }

  const channelId =
    body.channelId === undefined ? current.channelId : readText(body.channelId, 32, 'channelId');
  if (channelId) {
    const channel = guild.channels.cache.get(channelId);
    if (!isAutoDeleteChannel(channel)) {
      throw new HttpError(400, chooseAnExistingTextChannelForAuto);
    }
    const permissions = channel.permissionsFor(guild.members.me);
    if (!permissions?.has(PermissionsBitField.Flags.ManageMessages)) {
      throw new HttpError(400, needPermission('Manage Messages'));
    }
  }

  const enabled = body.enabled === undefined ? current.enabled : body.enabled;
  if (enabled && !channelId) {
    throw new HttpError(400, pickAChannelBeforeSwitchingAutoDelete);
  }

  await context.autoDelete.update(guild.id, { enabled, channelId });
  sendJson(res, 200, { autoDelete: autoDeletePayload(context, guild) });
}
