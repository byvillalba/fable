/**
 * Security checks and actions (area: security).
 */

import { readSecurityChecks, securityPayload } from '../dto/security.js';
import { HttpError } from '../http/errors.js';
import { requireGuild } from '../http/guildAccess.js';
import { readJsonBody, sendJson } from '../http/respond.js';
import { SECURITY_ACTION_VALUES } from '../lib/security/index.js';
import { readText } from '../messages/compose.js';
import { PermissionsBitField } from 'discord.js';
import {
  CHANNEL_NOT_FOUND,
  CHANNEL_NOT_IN_SERVER,
  needPermissions,
} from '../lib/shared/messages.js';
import {
  botNeedsViewChannelSendMessages,
  pickAChannelForTheFreeCandy,
  trapChannelMustBeATextChannel,
} from './replies.js';

/**
 * GET /api/guilds/:guildId/security
 * Requires the "security" dashboard area.
 */
export async function getSecurity(context, req, res, session, params) {
  const securityMatch = params;

  const guildId = decodeURIComponent(securityMatch[1]);
  const guild = requireGuild(context, session, guildId);
  sendJson(res, 200, { security: securityPayload(context, guild) });
}

/**
 * POST /api/guilds/:guildId/security
 * Requires the "security" dashboard area.
 */
export async function saveSecurity(context, req, res, session, params) {
  const securityMatch = params;

  const guildId = decodeURIComponent(securityMatch[1]);
  const guild = requireGuild(context, session, guildId);
  const body = await readJsonBody(req);
  const current = context.security.get(guildId);
  const enabled = body.enabled === undefined ? current.enabled : Boolean(body.enabled);
  const candyEnabled =
    body.candyEnabled === undefined ? current.candyEnabled : Boolean(body.candyEnabled);
  const candyChannelId =
    body.candyChannelId === undefined
      ? current.candyChannelId
      : readText(body.candyChannelId, 32, 'candyChannelId');
  const candyLogChannelId =
    body.candyLogChannelId === undefined
      ? current.candyLogChannelId
      : readText(body.candyLogChannelId, 32, 'candyLogChannelId');
  const spamAction =
    body.spamAction === undefined ? (current.spamAction ?? 'timeout') : body.spamAction;
  if (!SECURITY_ACTION_VALUES.includes(spamAction)) {
    throw new HttpError(400, 'spamAction must be timeout, kick or ban.');
  }
  const checks = readSecurityChecks(body.checks, current.checks);

  if (candyEnabled && !candyChannelId) {
    throw new HttpError(400, pickAChannelForTheFreeCandy);
  }

  if (candyChannelId) {
    const channel = await context.client.channels.fetch(candyChannelId).catch(() => null);
    if (!channel) {
      throw new HttpError(404, CHANNEL_NOT_FOUND);
    }
    if (channel.guildId !== guildId) {
      throw new HttpError(400, CHANNEL_NOT_IN_SERVER);
    }
    if (!channel.isTextBased()) {
      throw new HttpError(400, trapChannelMustBeATextChannel);
    }

    const permissions = channel.permissionsFor(context.client.user);
    if (
      !permissions?.has(PermissionsBitField.Flags.ViewChannel) ||
      !permissions.has(PermissionsBitField.Flags.SendMessages) ||
      !permissions.has(PermissionsBitField.Flags.ReadMessageHistory)
    ) {
      throw new HttpError(
        403,
        botNeedsViewChannelSendMessages,
      );
    }
  }

  // A log channel of its own is optional; without one the trap channel logs
  // into the moderation log channel.
  if (candyLogChannelId) {
    const channel = await context.client.channels.fetch(candyLogChannelId).catch(() => null);
    if (!channel) {
      throw new HttpError(404, CHANNEL_NOT_FOUND);
    }
    if (channel.guildId !== guildId) {
      throw new HttpError(400, CHANNEL_NOT_IN_SERVER);
    }
    if (!channel.isTextBased()) {
      throw new HttpError(400, trapChannelMustBeATextChannel);
    }

    const permissions = channel.permissionsFor(context.client.user);
    if (
      !permissions?.has(PermissionsBitField.Flags.ViewChannel) ||
      !permissions.has(PermissionsBitField.Flags.SendMessages)
    ) {
      throw new HttpError(403, needPermissions('View Channel', 'Send Messages'));
    }
  }

  const before = current;
  const security = await context.security.update(guildId, {
    enabled,
    candyEnabled,
    candyChannelId,
    candyLogChannelId,
    spamAction,
    checks,
  });
  const sync = context.securityEnforcer
    ? await context.securityEnforcer.syncCandyPanel(guild, before)
    : { ok: true, message: '' };

  sendJson(res, 200, {
    security: securityPayload(context, guild),
    warning: sync.ok ? null : sync.message,
  });
}
