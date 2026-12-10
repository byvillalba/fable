/**
 * Reusable button actions (dashboard area: actions).
 */

import { HttpError } from '../http/errors.js';
import { requireGuild } from '../http/guildAccess.js';
import { readJsonBody, sendJson } from '../http/respond.js';
import { ACTION_MESSAGE_NOT_FOUND, CHANNEL_NOT_FOUND } from '../lib/shared/messages.js';
import {
  actionNotFound,
  actionsComeFromRules,
  channelDoesNotBelongToThisServer,
  deleteTheApplicationRuleToRemoveIts,
} from './replies.js';

/**
 * GET /api/guilds/:guildId/actions
 * Requires the "actions" dashboard area.
 */
export async function getActions(context, req, res, session, params) {
  const actionsMatch = params;

  const guildId = decodeURIComponent(actionsMatch[1]);
  requireGuild(context, session, guildId);
  sendJson(res, 200, { actions: context.actions.list(guildId) });
}

/**
 * POST /api/guilds/:guildId/actions
 * Requires the "actions" dashboard area.
 */
export async function saveAction(context, req, res, session, params) {
  const actionsMatch = params;

  const guildId = decodeURIComponent(actionsMatch[1]);
  requireGuild(context, session, guildId);
  const body = await readJsonBody(req);

  if (body.type === 'application') {
    throw new HttpError(400, actionsComeFromRules);
  }

  if (['message', 'channel', 'dm', 'edit'].includes(body.type) && body.messageId) {
    const template = context.messages.getTemplate(String(body.messageId));
    if (!template || template.guildId !== guildId) {
      throw new HttpError(404, ACTION_MESSAGE_NOT_FOUND);
    }
  }

  if (body.channelId) {
    const channel = await context.client.channels.fetch(body.channelId).catch(() => null);
    if (!channel) throw new HttpError(404, CHANNEL_NOT_FOUND);
    if (channel.guildId !== guildId) {
      throw new HttpError(400, channelDoesNotBelongToThisServer);
    }
  }

  try {
    await context.actions.create(guildId, body);
  } catch (error) {
    throw new HttpError(400, error.message);
  }
  sendJson(res, 200, { actions: context.actions.list(guildId) });
}

/**
 * DELETE /api/guilds/:guildId/actions/:actionId
 * Requires the "actions" dashboard area.
 */
export async function deleteAction(context, req, res, session, params) {
  const actionMatch = params;

  const guildId = decodeURIComponent(actionMatch[1]);
  requireGuild(context, session, guildId);
  const actionId = decodeURIComponent(actionMatch[2]);
  if (!context.actions.belongsTo(actionId, guildId)) {
    throw new HttpError(404, actionNotFound);
  }
  const action = context.actions.get(actionId);
  if (
    action?.type === 'application' &&
    context.applications.listRules(guildId).some((rule) => rule.actionId === action.id)
  ) {
    throw new HttpError(409, deleteTheApplicationRuleToRemoveIts);
  }
  await context.actions.remove(actionId);
  sendJson(res, 200, { actions: context.actions.list(guildId) });
}
