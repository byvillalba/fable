/**
 * The shareable team link and its channel message.
 *
 * The public link route has no session; the channel route does.
 */

import { HttpError } from '../http/errors.js';
import { canManageGuildAccess, requireGuild } from '../http/guildAccess.js';
import { readJsonBody, sendJson } from '../http/respond.js';
import {
  DEFAULT_TEAM_LINK_DAYS,
  normalizeAccess,
  normalizeTeamChannel,
  normalizeTeamLink,
} from '../lib/core/dashboardAccess.js';
import { postTeamLinkMessage, removeTeamLinkMessage } from '../lib/team/index.js';
import { getConnectTrust } from '../lib/core/connectTrust.js';
import { randomBytes } from 'node:crypto';
import { chooseTheChannelThatShouldReceive, thisTeamLinkIsInvalidOrHas } from './replies.js';
import { onlyServerOwner } from '../lib/shared/messages.js';

/** Adds the installation id to a stored link without persisting it in settings. */
function publicTeamLink(link) {
  if (!link) return null;
  const trust = getConnectTrust();
  return { ...link, deploymentId: trust?.registered ? trust.deploymentId : '' };
}

/** Finds the server that owns a team link token, if the link is still valid. */
function findTeamLink(context, token, now = Date.now()) {
  for (const guildId of context.settings?.listGuildIds?.() ?? []) {
    const link = normalizeTeamLink(context.settings?.get?.(guildId)?.access?.teamLink);
    if (link && link.token === token && link.expiresAt > now) {
      return { guildId, link };
    }
  }
  return null;
}

// Public: a team link only says which server it belongs to. It never exposes
// members or settings, and the real check happens when the dashboard opens.
/**
 * GET /api/team-link/:token
 * Open to everyone who may open that server.
 */
export async function getPublicTeamLink(context, req, res, session, params) {
  const teamLinkMatch = params;

  const found = findTeamLink(context, teamLinkMatch[1]);
  const guild = found ? context.client.guilds?.cache?.get?.(found.guildId) : null;
  if (!found || !guild) {
    throw new HttpError(404, thisTeamLinkIsInvalidOrHas);
  }
  const trust = getConnectTrust();
  const data = {
    botId: 'fable',
    guild: {
      id: guild.id,
      name: guild.name,
      iconUrl: guild.iconURL?.({ size: 128 }) ?? null,
    },
    expiresAt: found.link.expiresAt,
    deploymentId: trust?.registered ? trust.deploymentId : '',
  };
  const headers = trust?.registered
    ? { 'X-Fable-Response-Signature': trust.signResponse('fable-team-link-v1', data) }
    : {};
  sendJson(res, 200, data, headers);
}

// The shareable team link of a server. Creating one rotates (revokes) the
// previous link, so a leaked link can always be taken back.
/**
 * GET POST PUT DELETE /api/guilds/:guildId/access/link
 * Owner of that server only (checked here).
 */
export async function teamLink(context, req, res, session, params) {
  const teamLinkRoute = params;

  const guild = requireGuild(context, session, decodeURIComponent(teamLinkRoute[1]));
  if (!canManageGuildAccess(session, guild)) {
    throw new HttpError(403, onlyServerOwner('manage the team link'));
  }
  const current = context.settings.get(guild.id);
  const access = normalizeAccess(current.access);

  if (req.method === 'POST') {
    const body = await readJsonBody(req).catch(() => ({}));
    const days = Math.min(
      Math.max(Number.isFinite(Number(body.days)) ? Math.round(Number(body.days)) : DEFAULT_TEAM_LINK_DAYS, 1),
      365,
    );
    const now = Date.now();
    const teamLink = normalizeTeamLink({
      token: randomBytes(24).toString('base64url'),
      createdAt: now,
      expiresAt: now + days * 24 * 60 * 60 * 1000,
    });
    // Remember where the join page lives, so the bot can keep the channel
    // message correct even after an automatic renewal.
    const channelPatch = {};
    if (body.joinBase !== undefined) channelPatch.joinBase = body.joinBase;
    let teamChannel = normalizeTeamChannel(channelPatch, access.teamChannel);

    if (teamChannel.enabled && teamChannel.channelId) {
      try {
        const messageId = await postTeamLinkMessage(context, guild.id, {
          ...access,
          teamLink,
          teamChannel,
        });
        teamChannel = { ...teamChannel, messageId };
      } catch (error) {
        console.warn('[team-link] Could not update the team message:', error.message);
      }
    }

    const settings = await context.settings.update(guild.id, {
      confirmBeforeSend: current.confirmBeforeSend,
      modules: current.modules,
      access: { ...access, teamLink, teamChannel },
    });
    sendJson(res, 200, {
      teamLink: publicTeamLink(settings.access.teamLink),
      teamChannel: settings.access.teamChannel,
    });
    return;
  }

  if (req.method === 'DELETE') {
    await removeTeamLinkMessage(context, access).catch((error) => {
      console.warn('[team-link] Could not remove the team message:', error.message);
    });
    const teamChannel = normalizeTeamChannel(
      { enabled: false, messageId: null },
      access.teamChannel,
    );
    const settings = await context.settings.update(guild.id, {
      confirmBeforeSend: current.confirmBeforeSend,
      modules: current.modules,
      access: { ...access, teamLink: null, teamChannel },
    });
    sendJson(res, 200, {
      teamLink: publicTeamLink(settings.access.teamLink),
      teamChannel: settings.access.teamChannel,
    });
    return;
  }

  sendJson(res, 200, { teamLink: publicTeamLink(access.teamLink), teamChannel: access.teamChannel });
}

// The team channel keeps the link inside the server. Enabling it posts (or
// edits) one bot message; disabling it removes that message.
/**
 * GET POST PUT DELETE /api/guilds/:guildId/access/channel
 * Owner of that server only (checked here).
 */
export async function teamChannel(context, req, res, session, params) {
  const teamChannelRoute = params;

  const guild = requireGuild(context, session, decodeURIComponent(teamChannelRoute[1]));
  if (!canManageGuildAccess(session, guild)) {
    throw new HttpError(403, onlyServerOwner('manage the team channel'));
  }
  const current = context.settings.get(guild.id);
  const access = normalizeAccess(current.access);

  if (req.method === 'GET') {
    sendJson(res, 200, { teamChannel: access.teamChannel, teamLink: publicTeamLink(access.teamLink) });
    return;
  }

  const body = await readJsonBody(req);
  const enabled = body.enabled === true;
  const autoRenew = body.autoRenew === true;
  const rawChannel = body.channelId === null || body.channelId === undefined
    ? null
    : String(body.channelId).trim();
  if (rawChannel !== null && !/^\d{5,25}$/.test(rawChannel)) {
    throw new HttpError(400, 'channelId must be a Discord channel id.');
  }
  if (enabled && !rawChannel) {
    throw new HttpError(400, chooseTheChannelThatShouldReceive);
  }

  const patch = { enabled: false, autoRenew: false, messageId: null };
  if (rawChannel) patch.channelId = rawChannel;
  if (enabled) {
    patch.enabled = true;
    patch.autoRenew = autoRenew;
  }
  if (body.joinBase !== undefined) patch.joinBase = body.joinBase;
  let teamChannel = normalizeTeamChannel(patch, access.teamChannel);

  let teamLink = access.teamLink;
  if (enabled && !teamLink) {
    const now = Date.now();
    teamLink = normalizeTeamLink({
      token: randomBytes(24).toString('base64url'),
      createdAt: now,
      expiresAt: now + DEFAULT_TEAM_LINK_DAYS * 24 * 60 * 60 * 1000,
    });
  }

  if (enabled) {
    try {
      const messageId = await postTeamLinkMessage(context, guild.id, {
        ...access,
        teamLink,
        teamChannel,
      });
      teamChannel = { ...teamChannel, messageId };
    } catch (error) {
      throw new HttpError(400, error.message);
    }
  } else {
    await removeTeamLinkMessage(context, access).catch((error) => {
      console.warn('[team-link] Could not remove the team message:', error.message);
    });
  }

  const settings = await context.settings.update(guild.id, {
    confirmBeforeSend: current.confirmBeforeSend,
    modules: current.modules,
    access: { ...access, teamLink, teamChannel },
  });
  sendJson(res, 200, {
    teamChannel: settings.access.teamChannel,
    teamLink: publicTeamLink(settings.access.teamLink),
  });
}
