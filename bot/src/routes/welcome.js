/**
 * Welcome message and channel (area: welcome).
 */

import { HttpError } from '../http/errors.js';
import { requireGuild } from '../http/guildAccess.js';
import { readJsonBody, sendJson } from '../http/respond.js';
import { resolvePartComponents } from '../lib/shared/components.js';
import { buildComponentsV2 } from '../lib/shared/componentsV2.js';

/**
 * GET /api/guilds/:guildId/welcome
 * Requires the "welcome" dashboard area.
 */
export async function getWelcome(context, req, res, session, params) {
  const welcomeMatch = params;

  const guildId = decodeURIComponent(welcomeMatch[1]);
  requireGuild(context, session, guildId);
  sendJson(res, 200, { welcome: context.welcome.get(guildId) });
}

/**
 * POST /api/guilds/:guildId/welcome
 * Requires the "welcome" dashboard area.
 */
export async function saveWelcome(context, req, res, session, params) {
  const welcomeMatch = params;

  const guildId = decodeURIComponent(welcomeMatch[1]);
  requireGuild(context, session, guildId);
  const body = await readJsonBody(req);
  let welcome;
  try {
    if (body?.mode === 'components') {
      // Validate the component tree and its button actions before saving.
      buildComponentsV2(body.nodes, context.actions);
    } else {
      // Reject buttons and dropdown options that point to a missing action.
      resolvePartComponents({ buttons: body.buttons, select: body.select }, context.actions);
    }
    welcome = await context.welcome.update(guildId, body);
  } catch (error) {
    throw new HttpError(400, error.message);
  }
  sendJson(res, 200, { welcome });
}

/**
 * DELETE /api/guilds/:guildId/welcome
 * Requires the "welcome" dashboard area.
 */
export async function deleteWelcome(context, req, res, session, params) {
  const welcomeMatch = params;

  const guildId = decodeURIComponent(welcomeMatch[1]);
  requireGuild(context, session, guildId);
  const welcome = await context.welcome.clear(guildId);
  sendJson(res, 200, { welcome });
}
