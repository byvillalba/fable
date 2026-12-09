/**
 * Moderation settings, warnings and command access (area: moderation).
 */

import { moderationAccessPayload } from '../dto/access.js';
import { HttpError } from '../http/errors.js';
import { requireGuild } from '../http/guildAccess.js';
import { readJsonBody, sendJson } from '../http/respond.js';
import { WARNING_RETENTION_DAYS, warningRetentionDays } from '../lib/moderation/index.js';
import { readText } from '../messages/compose.js';
import { PermissionsBitField } from 'discord.js';
import {
  CHANNEL_NOT_FOUND,
  CHANNEL_NOT_IN_SERVER,
  MEMBERS_LOAD_FAILED,
  MEMBER_LIST_UNAVAILABLE,
} from '../lib/shared/messages.js';
import {
  botIsMissingViewChannelOrSend,
  botIsMissingViewChannelSendMessages,
  chooseAValidWarningRetentionPeriod,
  confirmDeleteWarningRecords,
  deleteWarningRecordsFirst,
  moderationLogChannelMustBeText,
  reportChannelDoesNotBelong,
  reportChannelMustBeATextChannel,
  reportChannelNotFound,
} from './replies.js';

/**
 * GET /api/guilds/:guildId/moderation
 * Requires the "moderation" dashboard area.
 */
export async function getModeration(context, req, res, session, params) {
  const moderationMatch = params;

  const guildId = decodeURIComponent(moderationMatch[1]);
  requireGuild(context, session, guildId);
  sendJson(res, 200, { moderation: context.moderation.stateFor(guildId) });
}

/**
 * GET /api/guilds/:guildId/moderation/warnings
 * Requires the "moderation" dashboard area.
 */
export async function getModerationWarnings(context, req, res, session, params) {
  const moderationWarningsMatch = params;

  const guildId = decodeURIComponent(moderationWarningsMatch[1]);
  requireGuild(context, session, guildId);
  const config = context.moderation.stateFor(guildId);
  sendJson(res, 200, {
    warnings: context.warnings.counts(guildId, config.warningRetentionDays),
  });
}

/**
 * DELETE /api/guilds/:guildId/moderation/warnings
 * Requires the "moderation" dashboard area.
 */
export async function clearModerationWarnings(context, req, res, session, params) {
  const moderationWarningsMatch = params;

  const guildId = decodeURIComponent(moderationWarningsMatch[1]);
  requireGuild(context, session, guildId);
  const body = await readJsonBody(req);
  const confirmation = String(body.confirm ?? '').trim().toUpperCase();
  if (confirmation !== 'DELETE ALL') {
    throw new HttpError(400, confirmDeleteWarningRecords);
  }
  const deleted = context.warnings.removeForGuild(guildId);
  const config = context.moderation.stateFor(guildId);
  sendJson(res, 200, {
    deleted,
    warnings: context.warnings.counts(guildId, config.warningRetentionDays),
  });
}

/**
 * GET /api/guilds/:guildId/moderation/access
 * Requires the "moderation" dashboard area.
 */
export async function getModerationAccess(context, req, res, session, params) {
  const moderationAccessMatch = params;
  const url = new URL(req.url, 'http://localhost');

  const guildId = decodeURIComponent(moderationAccessMatch[1]);
  const guild = requireGuild(context, session, guildId);
  let membersLoaded = false;
  if (url.searchParams.get('members') === '1') {
    if (typeof guild.members?.fetch !== 'function') {
      throw new HttpError(503, MEMBER_LIST_UNAVAILABLE);
    }
    try {
      await guild.members.fetch();
    } catch (error) {
      console.error(`[moderation] Could not load members of ${guild.name}:`, error.message);
      throw new HttpError(502, MEMBERS_LOAD_FAILED);
    }
    membersLoaded = true;
  }
  sendJson(res, 200, { access: moderationAccessPayload(guild, membersLoaded) });
}

/**
 * POST /api/guilds/:guildId/moderation
 * Requires the "moderation" dashboard area.
 */
export async function saveModeration(context, req, res, session, params) {
  const moderationMatch = params;

  const guildId = decodeURIComponent(moderationMatch[1]);
  requireGuild(context, session, guildId);
  const body = await readJsonBody(req);

  const current = context.moderation.stateFor(guildId);
  const enabled = body.enabled === undefined ? current.enabled : Boolean(body.enabled);
  const channelId =
    body.channelId === undefined ? current.channelId : readText(body.channelId, 32, 'channelId');
  const reportChannelId =
    body.reportChannelId === undefined
      ? (current.reportChannelId ?? '')
      : readText(body.reportChannelId, 32, 'reportChannelId');
  const warningsEnabled =
    body.warningsEnabled === undefined
      ? current.warningsEnabled
      : Boolean(body.warningsEnabled);
  let warningRetentionDays = current.warningRetentionDays;
  if (body.warningRetentionDays !== undefined) {
    warningRetentionDays =
      body.warningRetentionDays === null || body.warningRetentionDays === 'never'
        ? null
        : Number(body.warningRetentionDays);
  }
  if (
    warningRetentionDays !== null &&
    !WARNING_RETENTION_DAYS.includes(warningRetentionDays)
  ) {
    throw new HttpError(400, chooseAValidWarningRetentionPeriod);
  }

  // Existing warnings must be deleted first: leaving them behind while the
  // feature is off would hide records that can no longer be managed in the
  // dashboard or with /warnings.
  if (
    current.warningsEnabled &&
    !warningsEnabled &&
    context.warnings.counts(guildId, current.warningRetentionDays).length
  ) {
    throw new HttpError(
      409,
      deleteWarningRecordsFirst,
    );
  }

  if (channelId) {
    const channel = await context.client.channels.fetch(channelId).catch(() => null);
    if (!channel) {
      throw new HttpError(404, CHANNEL_NOT_FOUND);
    }
    if (channel.guildId !== guildId) {
      throw new HttpError(400, CHANNEL_NOT_IN_SERVER);
    }
    if (!channel.isTextBased()) {
      throw new HttpError(400, moderationLogChannelMustBeText);
    }

    const permissions = channel.permissionsFor(context.client.user);
    if (
      !permissions?.has(PermissionsBitField.Flags.ViewChannel) ||
      !permissions.has(PermissionsBitField.Flags.SendMessages) ||
      !permissions.has(PermissionsBitField.Flags.EmbedLinks)
    ) {
      throw new HttpError(
        403,
        botIsMissingViewChannelSendMessages,
      );
    }
  }

  // The report channel is a second, separate text channel.
  if (reportChannelId) {
    const channel = await context.client.channels.fetch(reportChannelId).catch(() => null);
    if (!channel) {
      throw new HttpError(404, reportChannelNotFound);
    }
    if (channel.guildId !== guildId) {
      throw new HttpError(400, reportChannelDoesNotBelong);
    }
    if (!channel.isTextBased()) {
      throw new HttpError(400, reportChannelMustBeATextChannel);
    }

    const permissions = channel.permissionsFor(context.client.user);
    if (
      !permissions?.has(PermissionsBitField.Flags.ViewChannel) ||
      !permissions.has(PermissionsBitField.Flags.SendMessages)
    ) {
      throw new HttpError(
        403,
        botIsMissingViewChannelOrSend,
      );
    }
  }

  const moderation = await context.moderation.update({
    guildId,
    enabled,
    channelId,
    reportChannelId,
    warningsEnabled,
    warningRetentionDays,
  });
  context.warnings.prune(guildId, moderation.warningRetentionDays);
  sendJson(res, 200, { moderation: context.moderation.stateFor(guildId) });
}
