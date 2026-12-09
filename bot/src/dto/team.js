/**
 * Team roles, member candidates and the member refresh.
 */

import { memberRoleIds } from './access.js';
import { isOwner } from '../http/owner.js';
import { normalizeTierConfig, resolveTeamTier } from '../lib/team/index.js';
import { memberListIsTemporarilyUnavailable } from './replies.js';

/** Drops team roles that were deleted, managed or are @everyone. */
export function validTeamRoleIds(guild, roleIds) {
  return (Array.isArray(roleIds) ? roleIds : []).filter((roleId) => {
    const role = guild.roles.cache.get(roleId);
    return role && role.id !== guild.id && !role.managed;
  });
}

export function teamPayload(guild, team, config) {
  return {
    guildId: team.guildId,
    roleIds: validTeamRoleIds(guild, team.roleIds),
    tiers: config?.tiers ?? normalizeTierConfig(null),
    updatedAt: team.updatedAt ?? null,
  };
}

export const MEMBER_REFRESH_COOLDOWN_MS = 60_000;

export const memberRefreshAt = new WeakMap();

/**
 * Refreshes the member cache at most once a minute. The gateway already keeps
 * the cache current; the extra fetch is only needed when it is incomplete.
 * If Discord rate-limits that fetch, the cached list is still usable.
 */
export async function refreshTeamMembers(guild) {
  const cached = guild.members?.cache?.size ?? 0;
  const total = Number(guild.memberCount);
  if (Number.isInteger(total) && (total === 0 || cached >= total)) return;

  const lastAttempt = memberRefreshAt.get(guild) ?? 0;
  if (Date.now() - lastAttempt < MEMBER_REFRESH_COOLDOWN_MS) {
    if (!cached) throw new Error(memberListIsTemporarilyUnavailable);
    return;
  }

  memberRefreshAt.set(guild, Date.now());
  try {
    await guild.members.fetch();
  } catch (error) {
    if (!cached) throw error;
    console.warn(
      `[team] Using cached members of ${guild.name}: ${error.message}`,
    );
  }
}

/**
 * Everyone who belongs on the team page: members with a team role, plus the
 * server owner, who is always listed even without a role.
 */
export function teamMemberCandidates(guild, roleIds) {
  const position = (roleId) => (roleId ? guild.roles.cache.get(roleId)?.position ?? -1 : -1);
  return [...guild.members.cache.values()]
    .filter((member) => !member.user?.bot)
    .map((member) => {
      const memberRoleIds = roleIds
        .filter((roleId) => member.roles?.cache?.has(roleId))
        .sort((a, b) => position(b) - position(a));
      const isOwner = member.id === guild.ownerId;
      if (!memberRoleIds.length && !isOwner) return null;
      return { member, roleIds: memberRoleIds, isOwner, topRoleId: memberRoleIds[0] ?? '' };
    })
    .filter(Boolean)
    .sort(
      (a, b) =>
        position(b.roleIds[0]) - position(a.roleIds[0]) ||
        a.member.displayName.localeCompare(b.member.displayName),
    );
}

/**
 * Resolves the current category of every candidate from the saved rules and
 * stores automatic moves. A manual assignment always wins. Members who have
 * outgrown Junior leave the monitoring junior list.
 */
export async function resolveTeamTiers(context, guild, candidates) {
  const guildId = guild.id;
  const now = Date.now();
  const config = context.team.getConfig(guildId).tiers;
  await context.team.ensureMembers({
    guildId,
    users: candidates.map((entry) => ({ id: entry.member.id, roleId: entry.topRoleId })),
  });

  const juniors = new Set(
    (context.teamMonitoring?.listJuniors(guildId) ?? []).map((junior) => junior.userId),
  );
  const states = new Map();

  for (const entry of candidates) {
    const record = context.team.getMember(guildId, entry.member.id);
    if (!record) continue;

    const tier = resolveTeamTier(record, config, now);
    const tierSince = tier === record.tier ? record.tierSince : new Date(now).toISOString();
    const state =
      tier === record.tier && entry.topRoleId === record.roleId
        ? record
        : await context.team.setMember({
            guildId,
            userId: record.userId,
            tier,
            setBy: record.setBy,
            roleId: entry.topRoleId,
            teamSince: record.teamSince,
            tierSince,
          });

    if (config.enabled && tier !== 'junior' && juniors.has(record.userId)) {
      await context.teamMonitoring?.clearJunior(guildId, record.userId).catch(() => {});
    }

    states.set(record.userId, { ...state, tier });
  }
  return states;
}

/** The team directory, ordered by the Discord role position. */
export async function teamDirectoryPayload(context, guild, roleIds) {
  const candidates = teamMemberCandidates(guild, roleIds);
  const states = await resolveTeamTiers(context, guild, candidates);
  const juniorRoleIds = new Map(
    (context.teamMonitoring?.listJuniors(guild.id) ?? []).map((junior) => [
      junior.userId,
      junior.roleId,
    ]),
  );
  return candidates.map(({ member, roleIds: memberRoleIds, isOwner }) => {
    const state = states.get(member.id);
    const username = member.user?.username || '';
    const joinedAt = member.joinedAt ? new Date(member.joinedAt) : null;
    return {
      id: member.id,
      name: member.displayName || username || 'Unknown member',
      username,
      avatarUrl:
        typeof member.displayAvatarURL === 'function'
          ? member.displayAvatarURL({ size: 128 })
          : null,
      roleIds: memberRoleIds,
      isOwner,
      tier: state?.tier ?? 'member',
      tierSetBy: state?.setBy ?? 'auto',
      teamSince: state?.teamSince ?? null,
      juniorRoleId: juniorRoleIds.get(member.id) ?? null,
      joinedAt:
        joinedAt && !Number.isNaN(joinedAt.getTime()) ? joinedAt.toISOString() : null,
    };
  });
}

export function memberAvatar(member) {
  return typeof member?.displayAvatarURL === 'function'
    ? member.displayAvatarURL({ size: 128 })
    : typeof member?.user?.displayAvatarURL === 'function'
      ? member.user.displayAvatarURL({ size: 128 })
      : null;
}
