/**
 * Bot-wide presence and avatar (ownerOnly).
 */

import { botInfo } from '../dto/guild.js';
import { HttpError } from '../http/errors.js';
import { requireOwner } from '../http/owner.js';
import { readJsonBody, sendJson } from '../http/respond.js';
import { readAvatar } from '../messages/compose.js';
import { BOT_OFFLINE } from '../lib/shared/messages.js';

/**
 * POST /api/admin/presence
 * Open to everyone who may open that server.
 */
export async function setAdminPresence(context, req, res, session, params) {
  await requireOwner(context, req);
  if (!context.client.isReady()) {
    throw new HttpError(503, BOT_OFFLINE);
  }
  const body = await readJsonBody(req);
  let presence;
  try {
    presence = await context.presence.update(body);
  } catch (error) {
    throw new HttpError(400, error.message);
  }
  context.presence.apply(context.client);
  sendJson(res, 200, { presence });
}

/**
 * POST /api/admin/profile
 * Open to everyone who may open that server.
 */
export async function setAdminProfile(context, req, res, session, params) {
  await requireOwner(context, req);
  if (!context.client.isReady() || !context.client.user) {
    throw new HttpError(503, BOT_OFFLINE);
  }
  const body = await readJsonBody(req);
  let user;
  try {
    user = await context.client.user.setAvatar(readAvatar(body.avatar));
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(400, `Discord could not update the avatar: ${error.message}`);
  }
  sendJson(res, 200, { bot: botInfo(user) });
}

/**
 * POST /api/presence
 * Open to everyone who may open that server.
 */
export async function setPresence(context, req, res, session, params) {
  // Discord has one presence per account, so only the bot owner may change it.
  await requireOwner(context, req);
  if (!context.client.isReady()) {
    throw new HttpError(503, BOT_OFFLINE);
  }
  const body = await readJsonBody(req);
  let presence;
  try {
    presence = await context.presence.update(body);
  } catch (error) {
    throw new HttpError(400, error.message);
  }
  context.presence.apply(context.client);
  sendJson(res, 200, { presence });
}
