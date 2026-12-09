/**
 * Join-to-create voice channels (area: voice-channels).
 */

import { findCategory } from '../dto/applications.js';
import { voiceChannelsPayload } from '../dto/voiceChannels.js';
import { HttpError } from '../http/errors.js';
import { requireGuild } from '../http/guildAccess.js';
import { readJsonBody, sendJson } from '../http/respond.js';
import { MAX_VOICE_CHANNELS } from '../lib/voiceChannels/index.js';
import { readText } from '../messages/compose.js';
import { ChannelType } from 'discord.js';
import {
  chooseAnExistingCategoryForTheVoice,
  chooseAnExistingVoiceChannelForJoin,
  pickACategoryForTheVoiceChannels,
  temporaryVoiceChannelCannotBeUsedAs,
} from './replies.js';

/**
 * GET /api/guilds/:guildId/voice-channels
 * Requires the "voice-channels" dashboard area.
 */
export async function getVoiceChannels(context, req, res, session, params) {
  const voiceChannelsMatch = params;

  const guildId = decodeURIComponent(voiceChannelsMatch[1]);
  const guild = requireGuild(context, session, guildId);
  sendJson(res, 200, { voiceChannels: voiceChannelsPayload(context, guild) });
}

/**
 * POST /api/guilds/:guildId/voice-channels
 * Requires the "voice-channels" dashboard area.
 */
export async function saveVoiceChannels(context, req, res, session, params) {
  const voiceChannelsMatch = params;

  const guildId = decodeURIComponent(voiceChannelsMatch[1]);
  const guild = requireGuild(context, session, guildId);
  const body = await readJsonBody(req);
  const current = context.voiceChannels.get(guildId);

  if (body.enabled !== undefined && typeof body.enabled !== 'boolean') {
    throw new HttpError(400, 'enabled must be true or false.');
  }
  if (body.maxChannels !== undefined) {
    if (
      typeof body.maxChannels !== 'number' ||
      !Number.isInteger(body.maxChannels) ||
      body.maxChannels < 0 ||
      body.maxChannels > MAX_VOICE_CHANNELS
    ) {
      throw new HttpError(
        400,
        `maxChannels must be a whole number between 0 and ${MAX_VOICE_CHANNELS}.`,
      );
    }
  }

  const enabled = body.enabled === undefined ? current.enabled : body.enabled;
  const categoryId =
    body.categoryId === undefined
      ? current.categoryId
      : readText(body.categoryId, 32, 'categoryId');
  const triggerChannelId =
    body.triggerChannelId === undefined
      ? current.triggerChannelId
      : readText(body.triggerChannelId, 32, 'triggerChannelId');
  const nameTemplate =
    body.nameTemplate === undefined
      ? current.nameTemplate
      : readText(body.nameTemplate, 100, 'nameTemplate', { required: true });
  const maxChannels =
    body.maxChannels === undefined ? current.maxChannels : body.maxChannels;

  if (categoryId) {
    const category = findCategory(guild, categoryId);
    if (!category) {
      throw new HttpError(400, chooseAnExistingCategoryForTheVoice);
    }
  }
  if (body.triggerChannelId !== undefined && triggerChannelId) {
    const triggerChannel = guild.channels.cache.get(triggerChannelId);
    if (!triggerChannel || triggerChannel.type !== ChannelType.GuildVoice) {
      throw new HttpError(400, chooseAnExistingVoiceChannelForJoin);
    }
    if (context.voiceChannels.getSession?.(triggerChannelId)) {
      throw new HttpError(
        400,
        temporaryVoiceChannelCannotBeUsedAs,
      );
    }
  }
  if (enabled && !categoryId) {
    throw new HttpError(400, pickACategoryForTheVoiceChannels);
  }

  await context.voiceChannels.update(guildId, {
    enabled,
    categoryId,
    triggerChannelId,
    nameTemplate,
    maxChannels,
  });
  sendJson(res, 200, { voiceChannels: voiceChannelsPayload(context, guild) });
}
