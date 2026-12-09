/**
 * Sending, editing and storing messages (area: messages).
 */

import { guildDrafts, guildScheduled, guildTemplates } from '../dto/messages.js';
import { HttpError } from '../http/errors.js';
import { assertGuildAccess, requireGuild } from '../http/guildAccess.js';
import { readJsonBody, sendJson } from '../http/respond.js';
import { resolvePartComponents } from '../lib/shared/components.js';
import { buildComponentsV2 } from '../lib/shared/componentsV2.js';
import { messageToPart, parseMessageLink } from '../lib/messages/index.js';
import { buildRoleMenuRows, roleMenuIds } from '../lib/roleSelection/index.js';
import {
  ACTION_MESSAGE_NOT_FOUND,
  BOT_OFFLINE,
  SCHEDULED_MESSAGE_NOT_FOUND,
} from '../lib/shared/messages.js';
import {
  editMessage as composeEditMessage,
  readText,
  sendMessage as composeSendMessage,
} from '../messages/compose.js';

/**
 * POST /api/guilds/:guildId/send
 * Requires the "messages" dashboard area.
 */
export async function sendStoredMessage(context, req, res, session, params) {
  const sendMatch = params;

  if (!context.client.isReady()) {
    throw new HttpError(503, BOT_OFFLINE);
  }
  const guildId = decodeURIComponent(sendMatch[1]);
  requireGuild(context, session, guildId);
  const body = await readJsonBody(req);
  assertGuildAccess(session, body.guildId);
  if (String(body.guildId ?? '') !== guildId) {
    throw new HttpError(400, 'The message does not belong to the selected server.');
  }
  sendJson(
    res,
    200,
    await composeSendMessage({
      client: context.client,
      actions: context.actions,
      applications: context.applications,
      roleMenus: context.roleMenus,
      stats: context.stats,
      body: { ...body, guildId },
    }),
  );
}

/**
 * PATCH /api/guilds/:guildId/messages/:messageId
 * Requires the "messages" dashboard area.
 */
export async function editStoredMessage(context, req, res, session, params) {
  const editMessageMatch = params;

  if (!context.client.isReady()) {
    throw new HttpError(503, BOT_OFFLINE);
  }
  const guildId = decodeURIComponent(editMessageMatch[1]);
  requireGuild(context, session, guildId);
  const body = await readJsonBody(req);
  const channelId = readText(body.channelId, 32, 'channelId', { required: true });
  sendJson(
    res,
    200,
    await composeEditMessage({
      client: context.client,
      actions: context.actions,
      applications: context.applications,
      roleMenus: context.roleMenus,
      guildId,
      channelId,
      messageId: decodeURIComponent(editMessageMatch[2]),
      part: body.part,
    }),
  );
}

/**
 * POST /api/message-links
 * Open to everyone who may open that server.
 */
export async function createMessageLink(context, req, res, session, params) {
  if (!context.client.isReady()) {
    throw new HttpError(503, BOT_OFFLINE);
  }
  const body = await readJsonBody(req);
  let link;
  try {
    link = parseMessageLink(body.url ?? body.link);
  } catch (error) {
    throw new HttpError(400, error.message);
  }
  const guild = requireGuild(context, session, link.guildId);
  const channel = await context.client.channels.fetch(link.channelId).catch(() => null);
  if (!channel || channel.guildId !== guild.id) {
    throw new HttpError(404, 'That message is not in this server.');
  }
  if (!channel.isTextBased() || typeof channel.messages?.fetch !== 'function') {
    throw new HttpError(400, 'That channel cannot contain messages.');
  }
  const message = await channel.messages.fetch(link.messageId).catch(() => null);
  if (!message) {
    throw new HttpError(404, 'That message could not be found.');
  }
  if (!message.author || message.author.id !== context.client.user?.id) {
    throw new HttpError(403, 'Only messages the bot sent can be loaded.');
  }
  let part;
  try {
    part = await messageToPart(message, {
      actions: context.actions,
      roleMenus: context.roleMenus,
    });
  } catch (error) {
    throw new HttpError(400, error.message);
  }
  sendJson(res, 200, {
    guildId: guild.id,
    channelId: channel.id,
    messageId: message.id,
    url: message.url,
    part,
  });
}

/**
 * GET /api/guilds/:guildId/drafts
 * Requires the "messages" dashboard area.
 */
export async function listDrafts(context, req, res, session, params) {
  const draftsMatch = params;

  const guildId = decodeURIComponent(draftsMatch[1]);
  requireGuild(context, session, guildId);
  sendJson(res, 200, { drafts: guildDrafts(context, guildId) });
}

/**
 * POST /api/guilds/:guildId/drafts
 * Requires the "messages" dashboard area.
 */
export async function saveDraft(context, req, res, session, params) {
  const draftsMatch = params;

  const guildId = decodeURIComponent(draftsMatch[1]);
  requireGuild(context, session, guildId);
  const body = await readJsonBody(req);
  try {
    await context.messages.saveDraft({
      id: readText(body.id, 64, 'id'),
      name: readText(body.name, 80, 'name'),
      guildId,
      channelId: readText(body.channelId, 32, 'channelId'),
      part: body.part,
    });
  } catch (error) {
    throw new HttpError(400, error.message);
  }
  sendJson(res, 200, { drafts: guildDrafts(context, guildId) });
}

/**
 * DELETE /api/guilds/:guildId/drafts/:draftId
 * Requires the "messages" dashboard area.
 */
export async function deleteDraft(context, req, res, session, params) {
  const draftMatch = params;

  const guildId = decodeURIComponent(draftMatch[1]);
  requireGuild(context, session, guildId);
  const draftId = decodeURIComponent(draftMatch[2]);
  const draft = context.messages.getDraft(draftId);
  if (!draft || draft.guildId !== guildId) throw new HttpError(404, 'Draft not found.');
  await context.messages.removeDraft(draftId);
  sendJson(res, 200, { drafts: guildDrafts(context, guildId) });
}

/**
 * GET /api/guilds/:guildId/scheduled
 * Requires the "messages" dashboard area.
 */
export async function listScheduled(context, req, res, session, params) {
  const scheduledMatch = params;

  const guildId = decodeURIComponent(scheduledMatch[1]);
  requireGuild(context, session, guildId);
  sendJson(res, 200, { scheduled: guildScheduled(context, guildId) });
}

/**
 * POST /api/guilds/:guildId/scheduled
 * Requires the "messages" dashboard area.
 */
export async function scheduleMessage(context, req, res, session, params) {
  const scheduledMatch = params;

  const guildId = decodeURIComponent(scheduledMatch[1]);
  requireGuild(context, session, guildId);
  const body = await readJsonBody(req);
  try {
    await context.messages.saveScheduled({
      id: readText(body.id, 64, 'id'),
      guildId,
      channelId: body.channelId,
      parts: body.parts,
      sendAt: body.sendAt,
    });
  } catch (error) {
    throw new HttpError(400, error.message);
  }
  sendJson(res, 200, { scheduled: guildScheduled(context, guildId) });
}

/**
 * DELETE /api/guilds/:guildId/scheduled/:scheduledId
 * Requires the "messages" dashboard area.
 */
export async function deleteScheduled(context, req, res, session, params) {
  const scheduledItemMatch = params;

  const guildId = decodeURIComponent(scheduledItemMatch[1]);
  requireGuild(context, session, guildId);
  const scheduledId = decodeURIComponent(scheduledItemMatch[2]);
  const item = context.messages.getScheduled(scheduledId);
  if (!item || item.guildId !== guildId) {
    throw new HttpError(404, SCHEDULED_MESSAGE_NOT_FOUND);
  }
  await context.messages.removeScheduled(scheduledId);
  sendJson(res, 200, { scheduled: guildScheduled(context, guildId) });
}

/**
 * GET /api/guilds/:guildId/action-messages
 * Open to everyone who may open that server.
 */
export async function getActionMessages(context, req, res, session, params) {
  const actionMessagesMatch = params;

  const guildId = decodeURIComponent(actionMessagesMatch[1]);
  requireGuild(context, session, guildId);
  sendJson(res, 200, { actionMessages: guildTemplates(context, guildId) });
}

/**
 * POST /api/guilds/:guildId/action-messages
 * Requires the "actions" dashboard area.
 */
export async function saveActionMessage(context, req, res, session, params) {
  const actionMessagesMatch = params;

  const guildId = decodeURIComponent(actionMessagesMatch[1]);
  const guild = requireGuild(context, session, guildId);
  const body = await readJsonBody(req);
  if (body.id) {
    const existing = context.messages.getTemplate(String(body.id));
    if (!existing || existing.guildId !== guildId) {
      throw new HttpError(404, ACTION_MESSAGE_NOT_FOUND);
    }
  }
  const part = body?.part;
  const empty =
    !part ||
    (part.mode === 'components' || Array.isArray(part.nodes)
      ? (!Array.isArray(part.nodes) || !part.nodes.length) && !part.roleMenuIds?.length
      : !String(part.content ?? '').trim() &&
        !part.embed &&
        !part.buttons?.length &&
        !part.select &&
        !part.roleMenuIds?.length);
  if (empty) {
    throw new HttpError(400, 'The action message is empty.');
  }

  try {
    if (part.mode === 'components' || Array.isArray(part.nodes)) {
      if (Array.isArray(part.nodes) && part.nodes.length) {
        buildComponentsV2(part.nodes, context.actions, {
          guild,
          roleMenus: context.roleMenus,
        });
      }
    } else {
      resolvePartComponents({ buttons: part.buttons, select: part.select }, context.actions);
    }
    buildRoleMenuRows(guild, context.roleMenus, part.roleMenuIds);
    await context.messages.saveTemplate({
      id: readText(body.id, 64, 'id'),
      name: readText(body.name, 80, 'name'),
      guildId,
      part,
    });
  } catch (error) {
    throw new HttpError(400, error.message);
  }
  sendJson(res, 200, { actionMessages: guildTemplates(context, guildId) });
}

/**
 * DELETE /api/guilds/:guildId/action-messages/:templateId
 * Requires the "actions" dashboard area.
 */
export async function deleteActionMessage(context, req, res, session, params) {
  const actionMessageMatch = params;

  const guildId = decodeURIComponent(actionMessageMatch[1]);
  requireGuild(context, session, guildId);
  const templateId = decodeURIComponent(actionMessageMatch[2]);
  const template = context.messages.getTemplate(templateId);
  if (!template || template.guildId !== guildId) {
    throw new HttpError(404, ACTION_MESSAGE_NOT_FOUND);
  }
  await context.messages.removeTemplate(templateId);
  sendJson(res, 200, { actionMessages: guildTemplates(context, guildId) });
}
