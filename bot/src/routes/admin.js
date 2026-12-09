/**
 * The bot owner console: overview, joinable servers, owners, presence.
 *
 * Every route here is ownerOnly; http/owner.js decides who that is.
 */

import { ownersPayload } from '../dto/access.js';
import { buildAdminOverview, joinableGuilds } from '../dto/guild.js';
import { HttpError } from '../http/errors.js';
import { isPrimaryOwner, requireOwner } from '../http/owner.js';
import { readJsonBody, sendJson } from '../http/respond.js';
import { USER_ID_REQUIRED, onlyBotOwner } from '../lib/shared/messages.js';
import { botIsNotAMember } from './replies.js';

/**
 * GET /api/admin/overview
 * Open to everyone who may open that server.
 */
export async function getAdminOverview(context, req, res, session, params) {
  await requireOwner(context, req);
  sendJson(res, 200, buildAdminOverview(context));
}

/**
 * GET /api/admin/joinable
 * Open to everyone who may open that server.
 */
export async function getJoinableGuilds(context, req, res, session, params) {
  session = await requireOwner(context, req);
  sendJson(res, 200, { guilds: joinableGuilds(context, session) });
}

/**
 * GET /api/admin/owners
 * Open to everyone who may open that server.
 */
export async function getOwners(context, req, res, session, params) {
  session = await requireOwner(context, req);
  sendJson(res, 200, await ownersPayload(context, session));
}

/**
 * POST /api/admin/owners
 * Open to everyone who may open that server.
 */
export async function addOwner(context, req, res, session, params) {
  session = await requireOwner(context, req);
  if (session.user && !(await isPrimaryOwner(context, session.user.id))) {
    throw new HttpError(403, onlyBotOwner('add another bot owner'));
  }
  const body = await readJsonBody(req);
  const userId = String(body.userId ?? '').trim();
  if (!/^\d{5,25}$/.test(userId)) {
    throw new HttpError(400, USER_ID_REQUIRED);
  }
  try {
    context.botOwners?.add(userId);
  } catch (error) {
    throw new HttpError(400, error.message);
  }
  sendJson(res, 200, await ownersPayload(context, session));
}

/**
 * DELETE /api/admin/owners/:userId
 * Open to everyone who may open that server.
 */
export async function removeOwner(context, req, res, session, params) {
  const ownerMatch = params;

  session = await requireOwner(context, req);
  if (session.user && !(await isPrimaryOwner(context, session.user.id))) {
    throw new HttpError(403, onlyBotOwner('remove a bot owner'));
  }
  context.botOwners?.remove(ownerMatch[1]);
  sendJson(res, 200, await ownersPayload(context, session));
}

/**
 * POST /api/admin/guilds/:guildId/leave
 * Open to everyone who may open that server.
 */
export async function leaveGuild(context, req, res, session, params) {
  const leaveMatch = params;

  await requireOwner(context, req);
  const guild = context.client.guilds.cache.get(leaveMatch[1]);
  if (!guild) {
    throw new HttpError(404, botIsNotAMember);
  }
  try {
    await guild.leave();
  } catch (error) {
    throw new HttpError(400, `Discord could not leave the server: ${error.message}`);
  }
  // The gateway normally emits GuildDelete, but recording it here makes the
  // 30-day retention start even if that event is delayed or missed.
  await context.retention?.markLeft(guild.id).catch((error) => {
    console.warn('[retention] Could not save the leave marker:', error.message);
  });
  sendJson(res, 200, { ok: true });
}
