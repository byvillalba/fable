/**
 * Dashboard access rules of one server (the access page).
 *
 * Only the Discord owner of that server may edit them; see http/guildAccess.js.
 */

import { validateAccessInput } from '../dto/access.js';
import { HttpError } from '../http/errors.js';
import { canManageGuildAccess, requireGuild } from '../http/guildAccess.js';
import { readJsonBody, sendJson } from '../http/respond.js';
import { DASHBOARD_MODULES, normalizeAccess } from '../lib/core/dashboardAccess.js';

import { onlyServerOwner } from '../lib/shared/messages.js';

/**
 * GET /api/guilds/:guildId/access
 * Open to everyone who may open that server.
 */
export async function getAccess(context, req, res, session, params) {
  const accessMatch = params;

  const guild = requireGuild(context, session, decodeURIComponent(accessMatch[1]));
  const access = normalizeAccess(context.settings?.get?.(guild.id)?.access);
  const canManage = canManageGuildAccess(session, guild);
  sendJson(res, 200, {
    // Only the server owner needs the rule list; everybody else just needs
    // their own areas, so other users' ids are not exposed.
    access: canManage ? access : null,
    modules: DASHBOARD_MODULES,
    canManage,
    me: {
      modules: session.dashboardGuilds?.get(guild.id)?.modules ?? [],
      isGuildOwner: session.user ? guild.ownerId === session.user.id : true,
    },
  });
}

/**
 * POST /api/guilds/:guildId/access
 * Open to everyone who may open that server.
 */
export async function saveAccess(context, req, res, session, params) {
  const accessMatch = params;

  const guild = requireGuild(context, session, decodeURIComponent(accessMatch[1]));
  const canManage = canManageGuildAccess(session, guild);
  if (!canManage) {
    throw new HttpError(403, onlyServerOwner('change dashboard access'));
  }
  const body = await readJsonBody(req);
  validateAccessInput(body);
  const current = context.settings.get(guild.id);
  const settings = await context.settings.update(guild.id, {
    confirmBeforeSend: current.confirmBeforeSend,
    modules: current.modules,
    access: {
      restricted: body.restricted === undefined ? current.access.restricted : body.restricted,
      roles: body.roles === undefined ? current.access.roles : body.roles,
      users: body.users === undefined ? current.access.users : body.users,
      teamLink: current.access.teamLink ?? null,
      teamChannel: current.access.teamChannel ?? null,
    },
  });
  sendJson(res, 200, { access: settings.access, modules: DASHBOARD_MODULES });
}
