/**
 * General server settings (area: settings).
 */

import { HttpError } from '../http/errors.js';
import { requireGuild } from '../http/guildAccess.js';
import { readJsonBody, sendJson } from '../http/respond.js';
import { MAX_SETUP_ROLES } from '../lib/settings/index.js';

/** A Discord role id: 5 to 25 digits. */
const ROLE_ID = /^\d{5,25}$/;

/**
 * Reads the /setup settings of one request. A missing part keeps the stored
 * value, so the dashboard can save the switch and the roles separately.
 */
function readSetup(input, current) {
  if (input === undefined) return current;
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new HttpError(400, 'setup must be an object.');
  }

  const enabled = input.enabled === undefined ? current.enabled : input.enabled;
  if (typeof enabled !== 'boolean') {
    throw new HttpError(400, 'setup.enabled must be true or false.');
  }

  let roleIds = [...current.roleIds];
  if (input.roleIds !== undefined) {
    if (!Array.isArray(input.roleIds)) {
      throw new HttpError(400, 'setup.roleIds must be a list of role IDs.');
    }
    for (const value of input.roleIds) {
      if (typeof value !== 'string' || !ROLE_ID.test(value.trim())) {
        throw new HttpError(400, 'setup.roleIds must only contain role IDs (digits).');
      }
    }
    roleIds = [...new Set(input.roleIds.map((value) => value.trim()))].slice(0, MAX_SETUP_ROLES);
  }

  return { enabled, roleIds };
}

/**
 * GET /api/guilds/:guildId/settings
 * Requires the "settings" dashboard area.
 */
export async function getSettings(context, req, res, session, params) {
  const settingsMatch = params;

  const guildId = decodeURIComponent(settingsMatch[1]);
  requireGuild(context, session, guildId);
  sendJson(res, 200, { settings: context.settings.get(guildId) });
}

/**
 * POST /api/guilds/:guildId/settings
 * Requires the "settings" dashboard area.
 */
export async function saveSettings(context, req, res, session, params) {
  const settingsMatch = params;

  const guildId = decodeURIComponent(settingsMatch[1]);
  requireGuild(context, session, guildId);
  const body = await readJsonBody(req);
  const current = context.settings.get(guildId);
  if (
    body.modules !== undefined &&
    (!body.modules || typeof body.modules !== 'object' || Array.isArray(body.modules))
  ) {
    throw new HttpError(400, 'modules must be an object.');
  }
  const confirmBeforeSend =
    body.confirmBeforeSend === undefined
      ? Boolean(current.confirmBeforeSend)
      : Boolean(body.confirmBeforeSend);

  const setup = readSetup(body.setup, current.setup ?? { enabled: true, roleIds: [] });

  const settings = await context.settings.update(guildId, {
    confirmBeforeSend,
    modules: body.modules === undefined ? current.modules : body.modules,
    setup,
  });
  sendJson(res, 200, { settings });
}
