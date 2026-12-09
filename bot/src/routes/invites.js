/**
 * Invite settings, statistics and the leaderboard (area: invites).
 */

import { HttpError } from '../http/errors.js';
import { requireGuild } from '../http/guildAccess.js';
import { readJsonBody, sendJson } from '../http/respond.js';
import { resolvePartComponents } from '../lib/shared/components.js';
import { buildComponentsV2 } from '../lib/shared/componentsV2.js';
import { INVITE_LEADERBOARD_PERIODS, INVITE_RETENTION_DAYS } from '../lib/invites/index.js';
import { readText } from '../messages/compose.js';
import { PermissionsBitField } from 'discord.js';
import {
  CHANNEL_NOT_FOUND,
  CHANNEL_NOT_IN_SERVER,
  INVITE_LOG_CHANNEL_REQUIRED,
  MISSING_SEND_PERMISSION,
} from '../lib/shared/messages.js';
import {
  botNeedsTheManageServerPermission,
  chooseAValidInviteRetentionPeriod,
  chooseAValidLeaderboardPeriod,
  confirmDeleteInviteRecords,
  deleteInviteRecordsFirst,
  inviteLogChannelMustBeText,
  unknownLeaderboardPeriod,
} from './replies.js';

/**
 * GET /api/guilds/:guildId/invites
 * Requires the "invites" dashboard area.
 */
export async function getInvites(context, req, res, session, params) {
  const invitesMatch = params;

  const guildId = decodeURIComponent(invitesMatch[1]);
  requireGuild(context, session, guildId);
  sendJson(res, 200, { invites: context.invites.get(guildId) });
}

/**
 * GET /api/guilds/:guildId/invites/leaderboard
 * Requires the "invites" dashboard area.
 */
export async function getInviteLeaderboard(context, req, res, session, params) {
  const inviteLeaderboardMatch = params;
  const url = new URL(req.url, 'http://localhost');

  const guildId = decodeURIComponent(inviteLeaderboardMatch[1]);
  requireGuild(context, session, guildId);
  const requested = url.searchParams.get('period');
  if (requested && !INVITE_LEADERBOARD_PERIODS.includes(requested)) {
    throw new HttpError(400, unknownLeaderboardPeriod);
  }
  const config = context.invites.get(guildId);
  if (!config.trackingEnabled) {
    sendJson(res, 200, { period: 'off', leaderboard: [] });
    return;
  }
  context.inviteStats.prune(guildId, config.retentionDays);
  const period = requested || config.leaderboardPeriod;
  sendJson(res, 200, {
    period,
    leaderboard: context.inviteStats.leaderboard(guildId, period, 10),
  });
}

/**
 * GET /api/guilds/:guildId/invites/stats
 * Requires the "invites" dashboard area.
 */
export async function getInviteStats(context, req, res, session, params) {
  const inviteStatsMatch = params;

  const guildId = decodeURIComponent(inviteStatsMatch[1]);
  requireGuild(context, session, guildId);
  const config = context.invites.get(guildId);
  context.inviteStats.prune(guildId, config.retentionDays);
  sendJson(res, 200, { inviteCount: context.inviteStats.count(guildId) });
}

/**
 * DELETE /api/guilds/:guildId/invites/stats
 * Requires the "invites" dashboard area.
 */
export async function clearInviteStats(context, req, res, session, params) {
  const inviteStatsMatch = params;

  const guildId = decodeURIComponent(inviteStatsMatch[1]);
  requireGuild(context, session, guildId);
  const body = await readJsonBody(req);
  const confirmation = String(body.confirm ?? '').trim().toUpperCase();
  if (confirmation !== 'DELETE ALL') {
    throw new HttpError(400, confirmDeleteInviteRecords);
  }
  const deleted = context.inviteStats.clear(guildId);
  sendJson(res, 200, { deleted });
}

/**
 * POST /api/guilds/:guildId/invites
 * Requires the "invites" dashboard area.
 */
export async function saveInvites(context, req, res, session, params) {
  const invitesMatch = params;

  const guildId = decodeURIComponent(invitesMatch[1]);
  const guild = requireGuild(context, session, guildId);
  const body = await readJsonBody(req);
  const current = context.invites.get(guildId);
  const channelId =
    body.channelId === undefined ? current.channelId : readText(body.channelId, 32, 'channelId');
  const enabled = body.enabled === undefined ? Boolean(current.enabled) : Boolean(body.enabled);
  const trackingEnabled =
    body.trackingEnabled === undefined
      ? Boolean(current.trackingEnabled)
      : Boolean(body.trackingEnabled);
  const retentionDays =
    body.retentionDays === undefined
      ? current.retentionDays
      : Number(body.retentionDays);
  if (!INVITE_RETENTION_DAYS.includes(retentionDays)) {
    throw new HttpError(400, chooseAValidInviteRetentionPeriod);
  }
  const requestedLeaderboardPeriod =
    body.leaderboardPeriod === undefined
      ? current.leaderboardPeriod
      : String(body.leaderboardPeriod);
  if (!INVITE_LEADERBOARD_PERIODS.includes(requestedLeaderboardPeriod)) {
    throw new HttpError(400, chooseAValidLeaderboardPeriod);
  }
  // Without counting there are no records to rank, so the leaderboard cannot
  // stay enabled or be saved as an active setting.
  const leaderboardPeriod = trackingEnabled ? requestedLeaderboardPeriod : 'off';

  // Counting can only be switched off after the stored records are gone;
  // otherwise the dashboard would keep counters it can no longer manage.
  if (current.trackingEnabled && !trackingEnabled) {
    context.inviteStats.prune(guildId, current.retentionDays);
    if (context.inviteStats.count(guildId) > 0) {
      throw new HttpError(
        409,
        deleteInviteRecordsFirst,
      );
    }
  }

  // The message part is optional so the module can be switched on and off
  // without resending the whole message.
  const hasPart = ['mode', 'message', 'embed', 'buttons', 'select', 'nodes'].some(
    (key) => body[key] !== undefined,
  );
  const part = hasPart
    ? {
        mode: body.mode,
        message:
          body.message === undefined
            ? current.message
            : readText(body.message, 2000, 'Invite message'),
        embed: body.embed === undefined ? current.embed : body.embed,
        buttons: body.buttons === undefined ? current.buttons : body.buttons,
        select: body.select === undefined ? current.select : body.select,
        nodes: body.nodes === undefined ? current.nodes : body.nodes,
      }
    : null;

  if (part) {
    try {
      if (part.mode === 'components') {
        buildComponentsV2(part.nodes, context.actions);
      } else {
        resolvePartComponents({ buttons: part.buttons, select: part.select }, context.actions);
      }
    } catch (error) {
      throw new HttpError(400, error.message);
    }
  }

  if (enabled && !channelId) {
    throw new HttpError(400, INVITE_LOG_CHANNEL_REQUIRED);
  }

  if (trackingEnabled && !guild.members.me?.permissions.has(PermissionsBitField.Flags.ManageGuild)) {
    throw new HttpError(403, botNeedsTheManageServerPermission);
  }

  if (channelId) {
    const channel = await context.client.channels.fetch(channelId).catch(() => null);
    if (!channel) {
      throw new HttpError(404, CHANNEL_NOT_FOUND);
    }
    if (channel.guildId !== guildId) {
      throw new HttpError(400, CHANNEL_NOT_IN_SERVER);
    }
    if (!channel.isTextBased() || typeof channel.send !== 'function') {
      throw new HttpError(400, inviteLogChannelMustBeText);
    }

    const permissions = channel.permissionsFor(context.client.user);
    if (
      !permissions?.has(PermissionsBitField.Flags.ViewChannel) ||
      !permissions.has(PermissionsBitField.Flags.SendMessages)
    ) {
      throw new HttpError(
        403,
        MISSING_SEND_PERMISSION,
      );
    }
    if (enabled && !permissions.has(PermissionsBitField.Flags.ManageGuild)) {
      throw new HttpError(403, botNeedsTheManageServerPermission);
    }
  }

  let invites;
  try {
    invites = await context.invites.update(
      guildId,
      {
        enabled,
        channelId,
        trackingEnabled,
        retentionDays,
        leaderboardPeriod,
        ...(part ?? {}),
      },
      // Channel-only updates must work before a message exists.
      { allowEmpty: !part },
    );
  } catch (error) {
    throw new HttpError(400, error.message);
  }

  context.inviteStats.prune(guildId, invites.retentionDays);
  if (invites.enabled || invites.trackingEnabled) await context.inviteTracker.refresh(guild);

  sendJson(res, 200, { invites });
}

/**
 * DELETE /api/guilds/:guildId/invites
 * Requires the "invites" dashboard area.
 */
export async function deleteInvites(context, req, res, session, params) {
  const invitesMatch = params;

  const guildId = decodeURIComponent(invitesMatch[1]);
  requireGuild(context, session, guildId);
  const invites = await context.invites.clearMessage(guildId);
  sendJson(res, 200, { invites });
}
