/**
 * The one access check for every server route.
 *
 * Runs after the session is resolved; a server or module the user lacks is
 * rejected with 403 before a handler sees the request.
 */

import { DASHBOARD_MODULES } from '../lib/core/dashboardAccess.js';
import { HttpError } from './errors.js';
import { NO_SERVER_ACCESS } from '../lib/shared/messages.js';
import { youDoNotHaveAccess } from './messages.js';

/** The dashboard label of an area, for the access error message. */
export function moduleLabel(moduleId) {
  return DASHBOARD_MODULES.find((module) => module.id === moduleId)?.label ?? moduleId;
}

/** True for every route that lives inside one server (`/api/guilds/<id>/…`). */
export function isGuildRoute(route) {
  return route.path.startsWith('/api/guilds/:guildId');
}

/**
 * One gate for every server route: the server must be reachable at all, and a
 * restricted rule must include the dashboard area behind the route.
 *
 * A route can only be dispatched through the table, so a missing `module` is
 * no longer a hole: the route either declares its area, or says `shared` /
 * `ownerOnly`, and the route-table test fails on any server route without one.
 */
export function assertRouteAccess(session, route, params) {
  if (!isGuildRoute(route)) return;
  if (!session.fableConnect) return;

  const guildId = decodeURIComponent(params.guildId ?? '');
  const access = session.dashboardGuilds?.get(guildId);
  if (!access) {
    throw new HttpError(403, NO_SERVER_ACCESS);
  }

  if (route.module) {
    if (!access.modules.includes(route.module)) {
      throw new HttpError(403, `You do not have access to ${moduleLabel(route.module)} here.`);
    }
    return;
  }

  if (route.shared || route.ownerOnly) return;

  throw new HttpError(403, youDoNotHaveAccess);
}
