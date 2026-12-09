/**
 * Payload and validation for the join-role page.
 */

import { HttpError } from '../http/errors.js';
import {
  DEFAULT_RECHECK_INTERVAL_MINUTES,
  DEFAULT_RULE_WAIT_SECONDS,
  MAX_JOIN_RULES,
  MAX_ROLES_PER_RULE,
  MAX_RULE_WAIT_SECONDS,
  analyzeJoinRoles,
  hasMembershipScreening,
} from '../lib/joinRoles/index.js';

export function joinRolesPayload(context, guild) {
  const config = context.joinRoles.get(guild.id);
  const warnings = [];
  const roles = [];
  const seenRoleIds = new Set();
  let invalidCount = 0;

  const rules = config.rules.map((rule) => {
    const analysis = analyzeJoinRoles(guild, rule.roleIds);
    invalidCount += analysis.invalidRoleIds.length;
    for (const warning of analysis.warnings) {
      if (!warnings.includes(warning)) warnings.push(warning);
    }
    for (const role of analysis.roles) {
      if (seenRoleIds.has(role.id)) continue;
      seenRoleIds.add(role.id);
      roles.push(role);
    }
    return {
      ...rule,
      roleIds: analysis.roles.map((role) => role.id),
      roles: analysis.roles,
    };
  });

  if (invalidCount) {
    warnings.push(
      `${invalidCount} selected role${invalidCount === 1 ? ' no longer exists' : 's no longer exist'} and will be ignored.`,
    );
  }

  return {
    guildId: guild.id,
    enabled: config.enabled,
    waitForScreening: config.waitForScreening,
    screeningAvailable: hasMembershipScreening(guild),
    recheck: config.recheck ?? {
      enabled: true,
      intervalMinutes: DEFAULT_RECHECK_INTERVAL_MINUTES,
      lastRecheckAt: null,
    },
    rules,
    // The flat list keeps older dashboards working; new ones read rules.
    roleIds: roles.map((role) => role.id),
    roles,
    warnings,
  };
}

/** Validates the rule list of a dashboard save request. */
export function readJoinRules(value) {
  if (!Array.isArray(value)) {
    throw new HttpError(400, 'rules must be an array.');
  }
  if (value.length > MAX_JOIN_RULES) {
    throw new HttpError(400, `A server can have at most ${MAX_JOIN_RULES} join role rules.`);
  }

  return value.map((rule, index) => {
    if (!rule || typeof rule !== 'object' || Array.isArray(rule)) {
      throw new HttpError(400, `Join role rule ${index + 1} is invalid.`);
    }
    if (
      rule.roleIds !== undefined &&
      (!Array.isArray(rule.roleIds) || rule.roleIds.some((roleId) => typeof roleId !== 'string'))
    ) {
      throw new HttpError(400, 'roleIds must be an array of role IDs.');
    }
    if (Array.isArray(rule.roleIds) && rule.roleIds.length > MAX_ROLES_PER_RULE) {
      throw new HttpError(
        400,
        `A join role rule can have at most ${MAX_ROLES_PER_RULE} roles.`,
      );
    }
    if (
      rule.waitSeconds !== undefined &&
      (!Number.isFinite(Number(rule.waitSeconds)) ||
        Number(rule.waitSeconds) < 0 ||
        Number(rule.waitSeconds) > MAX_RULE_WAIT_SECONDS)
    ) {
      throw new HttpError(
        400,
        `The wait time must be between 0 and ${MAX_RULE_WAIT_SECONDS} seconds.`,
      );
    }

    return {
      id: typeof rule.id === 'string' && rule.id ? rule.id : `rule-${index + 1}`,
      enabled: rule.enabled === undefined ? true : Boolean(rule.enabled),
      roleIds: rule.roleIds ?? [],
      waitSeconds:
        rule.waitSeconds === undefined ? DEFAULT_RULE_WAIT_SECONDS : Number(rule.waitSeconds),
    };
  });
}
