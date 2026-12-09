/**
 * Join-role rules and the manual recheck (area: join-roles).
 */

import { joinRolesPayload, readJoinRules } from '../dto/joinRoles.js';
import { HttpError } from '../http/errors.js';
import { requireGuild } from '../http/guildAccess.js';
import { readJsonBody, sendJson } from '../http/respond.js';
import {
  DEFAULT_RECHECK_INTERVAL_MINUTES,
  DEFAULT_RULE_WAIT_SECONDS,
  MAX_RECHECK_INTERVAL_MINUTES,
  MAX_ROLES_PER_RULE,
  MIN_RECHECK_INTERVAL_MINUTES,
  analyzeJoinRoles,
} from '../lib/joinRoles/index.js';
import {
  couldNotRunTheMissedJoinCheck,
  fableIsNotReadyYetTryAgain,
  joinRolesAreSwitchedOff,
  missedJoinCheckIsAlreadyRunning,
  missedJoinCheckIsUnavailable,
  oneOrMoreSelectedRolesDoNot,
  pickAtLeastOneRole,
  switchOnAJoinRoleRule,
} from './replies.js';

/**
 * GET /api/guilds/:guildId/join-roles
 * Requires the "join-roles" dashboard area.
 */
export async function getJoinRoles(context, req, res, session, params) {
  const joinRolesMatch = params;

  const guildId = decodeURIComponent(joinRolesMatch[1]);
  const guild = requireGuild(context, session, guildId);
  sendJson(res, 200, { joinRoles: joinRolesPayload(context, guild) });
}

/**
 * POST /api/guilds/:guildId/join-roles
 * Requires the "join-roles" dashboard area.
 */
export async function saveJoinRoles(context, req, res, session, params) {
  const joinRolesMatch = params;

  const guildId = decodeURIComponent(joinRolesMatch[1]);
  const guild = requireGuild(context, session, guildId);
  const body = await readJsonBody(req);
  const current = context.joinRoles.get(guildId);

  let rules = current.rules;
  if (body.rules !== undefined) {
    rules = readJoinRules(body.rules);
  } else if (body.roleIds !== undefined) {
    // Older dashboards only know one flat role list; keep it in the first rule.
    if (
      !Array.isArray(body.roleIds) ||
      body.roleIds.some((roleId) => typeof roleId !== 'string')
    ) {
      throw new HttpError(400, 'roleIds must be an array of role IDs.');
    }
    if (body.roleIds.length > MAX_ROLES_PER_RULE) {
      throw new HttpError(400, `A join role rule can have at most ${MAX_ROLES_PER_RULE} roles.`);
    }
    rules = body.roleIds.length
      ? [
          {
            ...(current.rules[0] ?? {
              id: 'rule-1',
              enabled: true,
              waitSeconds: DEFAULT_RULE_WAIT_SECONDS,
            }),
            roleIds: body.roleIds,
          },
        ]
      : [];
  }

  const invalidRoleIds = rules.flatMap(
    (rule) => analyzeJoinRoles(guild, rule.roleIds).invalidRoleIds,
  );
  if (invalidRoleIds.length) {
    throw new HttpError(400, oneOrMoreSelectedRolesDoNot);
  }

  const enabled = body.enabled === undefined ? current.enabled : Boolean(body.enabled);
  if (enabled && !rules.some((rule) => rule.enabled && rule.roleIds.length)) {
    throw new HttpError(400, pickAtLeastOneRole);
  }
  const waitForScreening =
    body.waitForScreening === undefined
      ? current.waitForScreening
      : Boolean(body.waitForScreening);

  const currentRecheck = current.recheck ?? {
    enabled: true,
    intervalMinutes: DEFAULT_RECHECK_INTERVAL_MINUTES,
    lastRecheckAt: null,
  };
  let recheck = currentRecheck;
  if (body.recheck !== undefined) {
    if (!body.recheck || typeof body.recheck !== 'object' || Array.isArray(body.recheck)) {
      throw new HttpError(400, 'recheck must be an object.');
    }
    const intervalMinutes =
      body.recheck.intervalMinutes === undefined
        ? currentRecheck.intervalMinutes
        : Number(body.recheck.intervalMinutes);
    if (
      !Number.isFinite(intervalMinutes) ||
      intervalMinutes < MIN_RECHECK_INTERVAL_MINUTES ||
      intervalMinutes > MAX_RECHECK_INTERVAL_MINUTES
    ) {
      throw new HttpError(
        400,
        `The check interval must be between ${MIN_RECHECK_INTERVAL_MINUTES} minutes and ${MAX_RECHECK_INTERVAL_MINUTES} minutes (once a day).`,
      );
    }
    recheck = {
      enabled:
        body.recheck.enabled === undefined
          ? currentRecheck.enabled
          : Boolean(body.recheck.enabled),
      intervalMinutes: Math.round(intervalMinutes),
    };
  }

  await context.joinRoles.update({
    guildId,
    enabled,
    rules,
    waitForScreening,
    recheck,
  });
  sendJson(res, 200, { joinRoles: joinRolesPayload(context, guild) });
}

/**
 * POST /api/guilds/:guildId/join-roles/recheck
 * Requires the "join-roles" dashboard area.
 */
export async function recheckJoinRoles(context, req, res, session, params) {
  const joinRolesRecheckMatch = params;

  const guildId = decodeURIComponent(joinRolesRecheckMatch[1]);
  const guild = requireGuild(context, session, guildId);
  const state = context.joinRoles.get(guildId);

  if (!state.enabled) {
    throw new HttpError(409, joinRolesAreSwitchedOff);
  }
  if (!state.rules.some((rule) => rule.enabled && rule.roleIds.length)) {
    throw new HttpError(409, switchOnAJoinRoleRule);
  }
  if (!context.client.isReady()) {
    throw new HttpError(503, fableIsNotReadyYetTryAgain);
  }
  if (typeof context.runJoinRoleRecheck !== 'function') {
    throw new HttpError(503, missedJoinCheckIsUnavailable);
  }

  let result;
  try {
    result = await context.runJoinRoleRecheck(guild);
  } catch (error) {
    console.error(`[join-roles] Manual check failed on ${guild.name}:`, error);
    throw new HttpError(502, couldNotRunTheMissedJoinCheck);
  }
  if (!result) {
    throw new HttpError(409, missedJoinCheckIsAlreadyRunning);
  }

  sendJson(res, 200, { recheck: result });
}
