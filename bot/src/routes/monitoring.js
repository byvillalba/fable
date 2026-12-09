/**
 * Team monitoring settings, incidents and junior activity (area: monitoring).
 */

import { monitoringActivityPayload, monitoringPayload } from '../dto/monitoring.js';
import { HttpError } from '../http/errors.js';
import { requireGuild } from '../http/guildAccess.js';
import { readJsonBody, sendJson } from '../http/respond.js';
import {
  MAX_JUNIOR_ACTIVITY,
  MAX_MONITORING_LIMIT,
  MONITORED_ACTIONS,
  normalizeEscalationAction,
} from '../lib/monitoring/index.js';
import { readText } from '../messages/compose.js';
import { MONITORING_NOT_READY } from '../lib/shared/messages.js';
import {
  chooseATextChannelForIncidentReviews,
  invalidIncidentId,
  thatMemberIsNotMarkedAsJunior,
} from './replies.js';

/**
 * GET /api/guilds/:guildId/monitoring
 * Requires the "monitoring" dashboard area.
 */
export async function getMonitoring(context, req, res, session, params) {
  const monitoringMatch = params;

  const guildId = decodeURIComponent(monitoringMatch[1]);
  const guild = requireGuild(context, session, guildId);
  if (!context.teamMonitoring) {
    throw new HttpError(503, MONITORING_NOT_READY);
  }
  sendJson(res, 200, monitoringPayload(context, guild));
}

/**
 * GET /api/guilds/:guildId/monitoring/juniors/:userId/activity
 * Requires the "monitoring" dashboard area.
 */
export async function getJuniorActivity(context, req, res, session, params) {
  const monitoringJuniorActivityMatch = params;

  const guildId = decodeURIComponent(monitoringJuniorActivityMatch[1]);
  const guild = requireGuild(context, session, guildId);
  if (!context.teamMonitoring) {
    throw new HttpError(503, MONITORING_NOT_READY);
  }
  const userId = decodeURIComponent(monitoringJuniorActivityMatch[2]);
  if (!context.teamMonitoring.getJunior(guild.id, userId)) {
    throw new HttpError(404, thatMemberIsNotMarkedAsJunior);
  }
  const actions = context.teamMonitoring
    .listRecentEvents(guild.id, userId)
    .map((event) => monitoringActivityPayload(guild, event));
  sendJson(res, 200, { actions, limit: MAX_JUNIOR_ACTIVITY });
}

/**
 * POST /api/guilds/:guildId/monitoring
 * Requires the "monitoring" dashboard area.
 */
export async function saveMonitoring(context, req, res, session, params) {
  const monitoringMatch = params;

  const guildId = decodeURIComponent(monitoringMatch[1]);
  const guild = requireGuild(context, session, guildId);
  if (!context.teamMonitoring) {
    throw new HttpError(503, MONITORING_NOT_READY);
  }
  const body = await readJsonBody(req);
  if (body.enabled !== undefined && typeof body.enabled !== 'boolean') {
    throw new HttpError(400, 'enabled must be true or false.');
  }
  if (
    body.autoJuniorOnAccept !== undefined &&
    typeof body.autoJuniorOnAccept !== 'boolean'
  ) {
    throw new HttpError(400, 'autoJuniorOnAccept must be true or false.');
  }
  const reviewChannelId =
    body.reviewChannelId === undefined
      ? undefined
      : readText(body.reviewChannelId, 32, 'reviewChannelId');
  let escalationAction;
  if (body.escalationAction !== undefined) {
    try {
      escalationAction = normalizeEscalationAction(body.escalationAction);
    } catch (error) {
      throw new HttpError(400, error.message);
    }
  }
  if (reviewChannelId) {
    const channel = guild.channels?.cache?.get?.(reviewChannelId);
    if (!channel || !channel.isTextBased?.()) {
      throw new HttpError(400, chooseATextChannelForIncidentReviews);
    }
  }

  let limits;
  if (body.limits !== undefined) {
    if (!body.limits || typeof body.limits !== 'object' || Array.isArray(body.limits)) {
      throw new HttpError(400, 'limits must be an object keyed by action.');
    }
    limits = {};
    for (const [action, value] of Object.entries(body.limits)) {
      const meta = MONITORED_ACTIONS[action];
      if (!meta) throw new HttpError(400, `Unknown monitoring action "${action}".`);
      if (
        typeof value !== 'number' ||
        !Number.isInteger(value) ||
        value < 0 ||
        value > MAX_MONITORING_LIMIT
      ) {
        throw new HttpError(
          400,
          `The limit for ${meta.label} must be an integer between 0 and ${MAX_MONITORING_LIMIT}.`,
        );
      }
      limits[action] = value;
    }
  }

  await context.teamMonitoring.saveConfig({
    guildId,
    enabled: body.enabled,
    reviewChannelId,
    autoJuniorOnAccept: body.autoJuniorOnAccept,
    escalationAction,
    limits,
  });
  sendJson(res, 200, monitoringPayload(context, guild));
}

/**
 * POST /api/guilds/:guildId/monitoring/incidents/:incidentId
 * Requires the "monitoring" dashboard area.
 */
export async function dismissIncident(context, req, res, session, params) {
  const monitoringIncidentMatch = params;

  const guildId = decodeURIComponent(monitoringIncidentMatch[1]);
  const guild = requireGuild(context, session, guildId);
  if (!context.teamMonitoring) {
    throw new HttpError(503, MONITORING_NOT_READY);
  }
  const incidentId = Number(decodeURIComponent(monitoringIncidentMatch[2]));
  if (!Number.isInteger(incidentId) || incidentId < 1) {
    throw new HttpError(400, invalidIncidentId);
  }
  const body = await readJsonBody(req);
  if (!['reviewed', 'dismissed'].includes(body.status)) {
    throw new HttpError(400, 'status must be reviewed or dismissed.');
  }
  try {
    await context.teamMonitoring.reviewIncident({
      guild,
      incidentId,
      status: body.status,
      reviewerId: session.user?.id ?? null,
      reviewerName: session.user?.globalName || session.user?.username || 'the dashboard',
    });
  } catch (error) {
    throw new HttpError(404, error.message);
  }
  sendJson(res, 200, monitoringPayload(context, guild));
}
