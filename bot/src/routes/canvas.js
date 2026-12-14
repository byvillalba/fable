/**
 * Canvas templates: the banners the dashboard composes (dashboard area: canvas).
 */

import { HttpError } from '../http/errors.js';
import { requireGuild } from '../http/guildAccess.js';
import { readJsonBody, sendJson } from '../http/respond.js';
import { canvasTemplateNotFound } from '../lib/canvas/messages.js';

/**
 * GET /api/guilds/:guildId/canvas-templates
 * Requires the "canvas" dashboard area.
 */
export async function getCanvasTemplates(context, req, res, session, params) {
  const guildId = decodeURIComponent(params[1]);
  requireGuild(context, session, guildId);
  sendJson(res, 200, { templates: context.canvas.list(guildId) });
}

/**
 * POST /api/guilds/:guildId/canvas-templates
 * Requires the "canvas" dashboard area. An empty id creates, one with an id updates.
 */
export async function saveCanvasTemplate(context, req, res, session, params) {
  const guildId = decodeURIComponent(params[1]);
  requireGuild(context, session, guildId);
  const body = await readJsonBody(req);

  if (body.id && !context.canvas.belongsTo(String(body.id), guildId)) {
    throw new HttpError(404, canvasTemplateNotFound);
  }

  try {
    const template = await context.canvas.save(guildId, body);
    sendJson(res, 200, { template, templates: context.canvas.list(guildId) });
  } catch (error) {
    throw new HttpError(error.tooMany ? 409 : 400, error.message);
  }
}

/**
 * POST /api/guilds/:guildId/canvas-templates/:templateId/duplicate
 * Requires the "canvas" dashboard area.
 */
export async function duplicateCanvasTemplate(context, req, res, session, params) {
  const guildId = decodeURIComponent(params[1]);
  requireGuild(context, session, guildId);
  const templateId = decodeURIComponent(params[2]);
  if (!context.canvas.belongsTo(templateId, guildId)) {
    throw new HttpError(404, canvasTemplateNotFound);
  }

  try {
    const template = await context.canvas.duplicate(templateId, guildId);
    sendJson(res, 200, { template, templates: context.canvas.list(guildId) });
  } catch (error) {
    throw new HttpError(error.tooMany ? 409 : 400, error.message);
  }
}

/**
 * DELETE /api/guilds/:guildId/canvas-templates/:templateId
 * Requires the "canvas" dashboard area.
 */
export async function deleteCanvasTemplate(context, req, res, session, params) {
  const guildId = decodeURIComponent(params[1]);
  requireGuild(context, session, guildId);
  const templateId = decodeURIComponent(params[2]);
  if (!context.canvas.belongsTo(templateId, guildId)) {
    throw new HttpError(404, canvasTemplateNotFound);
  }
  await context.canvas.remove(templateId);
  sendJson(res, 200, { templates: context.canvas.list(guildId) });
}
