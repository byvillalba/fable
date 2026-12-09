/**
 * Team roles, members and juniors (area: team).
 */

import { memberRoleIds } from '../dto/access.js';
import {
  refreshTeamMembers,
  teamDirectoryPayload,
  teamPayload,
  validTeamRoleIds,
} from '../dto/team.js';
import { HttpError } from '../http/errors.js';
import { requireGuild } from '../http/guildAccess.js';
import { readJsonBody, sendJson } from '../http/respond.js';
import { MAX_TEAM_ROLES, normalizeTierConfig, resolveTeamTier } from '../lib/team/index.js';
import { readText } from '../messages/compose.js';
import {
  MEMBERS_LOAD_FAILED,
  MEMBER_LIST_UNAVAILABLE,
  MONITORING_NOT_READY,
} from '../lib/shared/messages.js';
import {
  botsCannotBeJuniorTeamMembers,
  botsCannotHaveATeamTier,
  juniorRoleMustBeOne,
  memberDoesNotHaveATeamRole,
  memberDoesNotHaveThatTeamRole,
  oneOrMoreSelectedRolesCannotBe,
  serverOwnerAlwaysStaysAtTheTop,
  teamCategoriesAreTurnedOff,
  thatMemberIsNoLonger,
} from './replies.js';

/**
 * GET /api/guilds/:guildId/team
 * Requires the "team" dashboard area.
 */
export async function getTeam(context, req, res, session, params) {
  const teamMatch = params;

  const guildId = decodeURIComponent(teamMatch[1]);
  const guild = requireGuild(context, session, guildId);
  sendJson(res, 200, {
    team: teamPayload(guild, context.team.get(guildId), context.team.getConfig(guildId)),
  });
}

/**
 * POST /api/guilds/:guildId/team
 * Requires the "team" dashboard area.
 */
export async function saveTeam(context, req, res, session, params) {
  const teamMatch = params;

  const guildId = decodeURIComponent(teamMatch[1]);
  const guild = requireGuild(context, session, guildId);
  const body = await readJsonBody(req);
  if (
    !Array.isArray(body.roleIds) ||
    body.roleIds.some((roleId) => typeof roleId !== 'string')
  ) {
    throw new HttpError(400, 'roleIds must be an array of role IDs.');
  }

  const roleIds = [...new Set(body.roleIds.map((roleId) => roleId.trim()).filter(Boolean))];
  if (roleIds.length > MAX_TEAM_ROLES) {
    throw new HttpError(400, `A team can have at most ${MAX_TEAM_ROLES} roles.`);
  }
  for (const roleId of roleIds) {
    const role = guild.roles.cache.get(roleId);
    if (!role || role.id === guild.id || role.managed) {
      throw new HttpError(400, oneOrMoreSelectedRolesCannotBe);
    }
  }

  let tiers;
  if (body.tiers !== undefined) {
    try {
      tiers = normalizeTierConfig(body.tiers, context.team.getConfig(guildId).tiers);
    } catch (error) {
      throw new HttpError(400, error.message);
    }
  }

  const team = await context.team.update({ guildId, roleIds });
  if (tiers) await context.team.saveConfig({ guildId, tiers });
  sendJson(res, 200, {
    team: teamPayload(guild, team, context.team.getConfig(guildId)),
  });
}

/**
 * GET /api/guilds/:guildId/team/members
 * Requires the "team" dashboard area.
 */
export async function getTeamMembers(context, req, res, session, params) {
  const teamMembersMatch = params;

  const guildId = decodeURIComponent(teamMembersMatch[1]);
  const guild = requireGuild(context, session, guildId);
  const roleIds = validTeamRoleIds(guild, context.team.get(guildId).roleIds);
  if (roleIds.length && typeof guild.members?.fetch !== 'function') {
    throw new HttpError(503, MEMBER_LIST_UNAVAILABLE);
  }
  if (roleIds.length) {
    try {
      await refreshTeamMembers(guild);
    } catch (error) {
      console.error(`[team] Could not load members of ${guild.name}:`, error.message);
      throw new HttpError(502, MEMBERS_LOAD_FAILED);
    }
  }
  sendJson(res, 200, { members: await teamDirectoryPayload(context, guild, roleIds) });
}

/**
 * POST /api/guilds/:guildId/team/members/:userId
 * Requires the "team" dashboard area.
 */
export async function setTeamMember(context, req, res, session, params) {
  const teamMemberMatch = params;

  const guildId = decodeURIComponent(teamMemberMatch[1]);
  const guild = requireGuild(context, session, guildId);
  const userId = decodeURIComponent(teamMemberMatch[2]);
  const body = await readJsonBody(req);
  const config = context.team.getConfig(guildId).tiers;
  const categoryIds = config.categories.map((category) => category.id);
  if (!config.enabled) {
    throw new HttpError(400, teamCategoriesAreTurnedOff);
  }
  if (
    typeof body.tier !== 'string' ||
    (body.tier !== 'auto' && !categoryIds.includes(body.tier))
  ) {
    throw new HttpError(400, 'tier must be auto or one of the team categories.');
  }
  if (userId === guild.ownerId) {
    throw new HttpError(400, serverOwnerAlwaysStaysAtTheTop);
  }

  const teamRoleIds = validTeamRoleIds(guild, context.team.get(guildId).roleIds);
  let member = guild.members?.cache?.get?.(userId) ?? null;
  if (!member && typeof guild.members?.fetch === 'function') {
    member = await guild.members.fetch(userId).catch(() => null);
  }
  if (!member) throw new HttpError(404, thatMemberIsNoLonger);
  if (member.user?.bot) throw new HttpError(400, botsCannotHaveATeamTier);
  const memberRoleIds = teamRoleIds.filter((roleId) => member.roles?.cache?.has?.(roleId));
  if (!memberRoleIds.length) {
    throw new HttpError(400, memberDoesNotHaveATeamRole);
  }

  if (body.tier === 'junior') {
    await context.teamMonitoring
      ?.setJunior({ guildId, userId, roleId: memberRoleIds[0] })
      .catch(() => {});
  } else {
    await context.teamMonitoring?.clearJunior(guildId, userId).catch(() => {});
  }

  const record = context.team.getMember(guildId, userId);
  await context.team.setMember({
    guildId,
    userId,
    tier:
      body.tier === 'auto'
        ? resolveTeamTier(record, config, Date.now())
        : body.tier,
    setBy: body.tier === 'auto' ? 'auto' : 'manual',
    roleId: memberRoleIds[0],
    tierSince: new Date().toISOString(),
  });

  sendJson(res, 200, { members: await teamDirectoryPayload(context, guild, teamRoleIds) });
}

/**
 * POST /api/guilds/:guildId/team/juniors
 * Requires the "team" dashboard area.
 */
export async function setTeamJunior(context, req, res, session, params) {
  const teamJuniorMatch = params;

  const guildId = decodeURIComponent(teamJuniorMatch[1]);
  const guild = requireGuild(context, session, guildId);
  if (!context.teamMonitoring) {
    throw new HttpError(503, MONITORING_NOT_READY);
  }
  const body = await readJsonBody(req);
  const userId = readText(body.userId, 32, 'userId', { required: true });
  if (typeof body.junior !== 'boolean') {
    throw new HttpError(400, 'junior must be true or false.');
  }

  if (!body.junior) {
    await context.teamMonitoring.clearJunior(guildId, userId);
    // The Team page mirrors the status, but a manual tier is left alone.
    const record = context.team.getMember(guildId, userId);
    if (record?.tier === 'junior' && record.setBy !== 'manual') {
      await context.team
        .setMember({ guildId, userId, tier: 'member', setBy: 'auto' })
        .catch(() => {});
    }
    sendJson(res, 200, { junior: null });
    return;
  }

  const roleId = readText(body.roleId, 32, 'roleId', { required: true });
  const teamRoleIds = validTeamRoleIds(guild, context.team.get(guildId).roleIds);
  if (!teamRoleIds.includes(roleId)) {
    throw new HttpError(400, juniorRoleMustBeOne);
  }

  let member = guild.members?.cache?.get?.(userId) ?? null;
  if (!member && typeof guild.members?.fetch === 'function') {
    member = await guild.members.fetch(userId).catch(() => null);
  }
  if (!member) throw new HttpError(404, thatMemberIsNoLonger);
  if (member.user?.bot) throw new HttpError(400, botsCannotBeJuniorTeamMembers);
  if (!member.roles?.cache?.has?.(roleId)) {
    throw new HttpError(400, memberDoesNotHaveThatTeamRole);
  }

  const junior = await context.teamMonitoring.setJunior({ guildId, userId, roleId });
  // The Team page shows the same status; keep both in sync.
  await context.team
    .setMember({
      guildId,
      userId,
      tier: 'junior',
      setBy: 'auto',
      roleId,
      tierSince: junior.createdAt,
    })
    .catch(() => {});
  sendJson(res, 200, { junior });
}
