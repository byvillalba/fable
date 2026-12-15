/**
 * Sticky message settings for one channel (area: sticky-messages).
 */

import { PermissionsBitField } from 'discord.js';
import { stickyMessagePayload } from '../dto/stickyMessages.js';
import { HttpError } from '../http/errors.js';
import { requireGuild } from '../http/guildAccess.js';
import { readJsonBody, sendJson } from '../http/respond.js';
import { isStickyMessageChannel } from '../lib/stickyMessages/index.js';
import { partHasContent } from '../lib/messages/normalize.js';
import { preparePartPayload, readText } from '../messages/compose.js';
import {
  chooseAnExistingTextChannelForSticky,
  pickAChannelBeforeSwitchingSticky,
  stickyMessageNeedsContent,
  stickyMessagesIsNotAvailableYet,
} from './replies.js';
import { needPermissions } from '../lib/shared/messages.js';

/** Rejects a part that cannot be built for Discord before it is stored. */
function readPart(part, context, guild) {
  if (part === null) return null;
  if (!part || typeof part !== 'object' || Array.isArray(part)) {
    throw new HttpError(400, 'part must be a JSON object or null.');
  }
  if (!partHasContent(part)) {
    throw new HttpError(400, stickyMessageNeedsContent);
  }
  try {
    preparePartPayload(part, 0, {
      actions: context.actions,
      roleMenus: context.roleMenus,
      guild,
    });
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(400, error.message);
  }
  return part;
}

/**
 * GET /api/guilds/:guildId/sticky-messages
 * Requires the "sticky-messages" dashboard area.
 */
export async function getStickyMessages(context, req, res, session, params) {
  const guild = requireGuild(context, session, decodeURIComponent(params[1]));
  if (!context.stickyMessages) {
    throw new HttpError(503, stickyMessagesIsNotAvailableYet);
  }
  sendJson(res, 200, { stickyMessages: stickyMessagePayload(context, guild) });
}

/**
 * POST /api/guilds/:guildId/sticky-messages
 * Requires the "sticky-messages" dashboard area.
 */
export async function saveStickyMessages(context, req, res, session, params) {
  const guild = requireGuild(context, session, decodeURIComponent(params[1]));
  if (!context.stickyMessages) {
    throw new HttpError(503, stickyMessagesIsNotAvailableYet);
  }

  const body = await readJsonBody(req);
  const current = context.stickyMessages.get(guild.id);

  if (body.enabled !== undefined && typeof body.enabled !== 'boolean') {
    throw new HttpError(400, 'enabled must be true or false.');
  }

  const channelId =
    body.channelId === undefined ? current.channelId : readText(body.channelId, 32, 'channelId');
  if (channelId) {
    const channel = guild.channels.cache.get(channelId);
    if (!isStickyMessageChannel(channel)) {
      throw new HttpError(400, chooseAnExistingTextChannelForSticky);
    }
    const permissions = channel.permissionsFor(guild.members.me);
    if (
      !permissions?.has(PermissionsBitField.Flags.ViewChannel) ||
      !permissions.has(PermissionsBitField.Flags.SendMessages) ||
      !permissions.has(PermissionsBitField.Flags.ManageMessages)
    ) {
      throw new HttpError(
        400,
        needPermissions('View Channel', 'Send Messages', 'Manage Messages'),
      );
    }
  }

  const enabled = body.enabled === undefined ? current.enabled : body.enabled;
  if (enabled && !channelId) {
    throw new HttpError(400, pickAChannelBeforeSwitchingSticky);
  }

  const part =
    body.part === undefined ? current.part : readPart(body.part, context, guild);
  if (enabled && !partHasContent(part)) {
    throw new HttpError(400, stickyMessageNeedsContent);
  }

  const channelChanged = channelId !== current.channelId;
  const next = await context.stickyMessages.update(guild.id, {
    enabled,
    channelId,
    part,
    ...(channelChanged ? { messageId: '' } : {}),
  });

  await context.stickyMessageManager?.handleSettingsChange(current, next).catch((error) => {
    console.warn('[sticky] Could not apply the saved settings:', error.message);
  });
  sendJson(res, 200, { stickyMessages: stickyMessagePayload(context, guild) });
}
