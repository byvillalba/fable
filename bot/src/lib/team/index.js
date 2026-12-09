import { defaultTierConfig, normalizeTierConfig } from './tiers.js';
import { cleanId } from '../shared/text.js';
import { SERVER_REQUIRED } from '../shared/messages.js';
import { serverAndAMemberAreRequired } from './messages.js';

/** The most roles a server can mark as team roles. */
export const MAX_TEAM_ROLES = 100;

function roleIds(value) {
  return [...new Set((Array.isArray(value) ? value : []).map(String).filter(Boolean))].slice(
    0,
    MAX_TEAM_ROLES,
  );
}

function memberKey(guildId, userId) {
  return `${guildId}:${userId}`;
}

function emptyTiers() {
  return defaultTierConfig();
}

function mapMember(row) {
  return {
    guildId: row.guild_id,
    userId: row.user_id,
    tier: typeof row.tier === 'string' && row.tier.trim() ? row.tier.trim() : 'member',
    setBy: row.set_by === 'manual' ? 'manual' : 'auto',
    roleId: row.role_id ?? '',
    teamSince: row.team_since,
    tierSince: row.tier_since,
    updatedAt: row.updated_at,
  };
}

/**
 * Stores which roles belong to a server's team, the Fable-only tier rules and
 * the tier of every known team member. The rows are removed with the rest of a
 * server's data after the retention period.
 */
export class TeamStore {
  constructor(db) {
    this.db = db;
    /** @type {Map<string, {roleIds: string[], updatedAt: string}>} */
    this.states = new Map();
    /** @type {Map<string, {tiers: ReturnType<typeof emptyTiers>, updatedAt: string}>} */
    this.tierConfigs = new Map();
    /** @type {Map<string, ReturnType<typeof mapMember>>} */
    this.members = new Map();
  }

  async load() {
    try {
      const rows = this.db
        .prepare('SELECT guild_id, role_ids_json, updated_at FROM guild_team')
        .all();
      this.states = new Map(
        rows.map((row) => {
          let stored = [];
          try {
            stored = JSON.parse(row.role_ids_json);
          } catch {
            // A broken row should not prevent the server from loading.
          }
          return [
            row.guild_id,
            {
              roleIds: roleIds(stored),
              updatedAt: row.updated_at,
            },
          ];
        }),
      );

      const tierRows = this.db
        .prepare('SELECT guild_id, config_json, updated_at FROM guild_team_tiers')
        .all();
      this.tierConfigs = new Map(
        tierRows.map((row) => {
          let tiers = emptyTiers();
          try {
            tiers = normalizeTierConfig(JSON.parse(row.config_json));
          } catch {
            // Invalid or older data falls back to the current defaults.
          }
          return [row.guild_id, { tiers, updatedAt: row.updated_at }];
        }),
      );

      const memberRows = this.db
        .prepare(
          `SELECT guild_id, user_id, tier, set_by, role_id, team_since, tier_since, updated_at
           FROM guild_team_members`,
        )
        .all();
      this.members = new Map(
        memberRows.map((row) => {
          const member = mapMember(row);
          return [memberKey(member.guildId, member.userId), member];
        }),
      );
    } catch (error) {
      console.warn('[team] Could not load the team data:', error.message);
    }
    return this;
  }

  /** The saved team roles of a server. */
  get(guildId) {
    const guild = String(guildId ?? '');
    const state = this.states.get(guild);
    return {
      guildId: guild,
      roleIds: state ? [...state.roleIds] : [],
      updatedAt: state?.updatedAt ?? null,
    };
  }

  /** Saves the team roles of a server. */
  async update({ guildId, roleIds: nextRoleIds }) {
    const guild = String(guildId ?? '').slice(0, 32);
    if (!guild) throw new Error(SERVER_REQUIRED);

    const next = roleIds(nextRoleIds);
    const updatedAt = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO guild_team (guild_id, role_ids_json, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT (guild_id) DO UPDATE SET
           role_ids_json = excluded.role_ids_json,
           updated_at = excluded.updated_at`,
      )
      .run(guild, JSON.stringify(next), updatedAt);
    this.states.set(guild, { roleIds: next, updatedAt });
    return this.get(guild);
  }

  /** The automatic tier rules of a server. */
  getConfig(guildId) {
    const guild = String(guildId ?? '');
    const state = this.tierConfigs.get(guild);
    return {
      guildId: guild,
      tiers: state
        ? {
            enabled: state.tiers.enabled,
            categories: state.tiers.categories.map((category) => ({ ...category })),
          }
        : emptyTiers(),
      updatedAt: state?.updatedAt ?? null,
    };
  }

  /** Saves the automatic tier rules of a server. */
  async saveConfig({ guildId, tiers }) {
    const guild = String(guildId ?? '').slice(0, 32);
    if (!guild) throw new Error(SERVER_REQUIRED);

    const current = this.getConfig(guild);
    const next = normalizeTierConfig(tiers ?? {}, current.tiers);
    const updatedAt = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO guild_team_tiers (guild_id, config_json, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT (guild_id) DO UPDATE SET
           config_json = excluded.config_json,
           updated_at = excluded.updated_at`,
      )
      .run(guild, JSON.stringify(next), updatedAt);
    this.tierConfigs.set(guild, { tiers: next, updatedAt });
    return this.getConfig(guild);
  }

  /** Every known member of a server's team. */
  listMembers(guildId) {
    const guild = String(guildId ?? '');
    return [...this.members.values()]
      .filter((member) => member.guildId === guild)
      .sort((a, b) => a.teamSince.localeCompare(b.teamSince));
  }

  /** One known member of a server's team. */
  getMember(guildId, userId) {
    return (
      this.members.get(memberKey(String(guildId ?? ''), String(userId ?? ''))) ?? null
    );
  }

  /**
   * Records every current team member that Fable has not seen yet, so their
   * team tenure starts counting from the first time they appear in the team.
   */
  async ensureMembers({ guildId, users }) {
    const guild = cleanId(guildId);
    if (!guild || !Array.isArray(users) || !users.length) return;

    const now = new Date().toISOString();
    const insert = this.db.prepare(
      `INSERT OR IGNORE INTO guild_team_members (
        guild_id, user_id, tier, set_by, role_id, team_since, tier_since, updated_at
      ) VALUES (?, ?, 'member', 'auto', ?, ?, ?, ?)`,
    );

    for (const user of users) {
      const userId = cleanId(user?.id);
      if (!userId || this.members.has(memberKey(guild, userId))) continue;
      const roleId = cleanId(user?.roleId);
      insert.run(guild, userId, roleId, now, now, now);
      this.members.set(memberKey(guild, userId), {
        guildId: guild,
        userId,
        tier: 'member',
        setBy: 'auto',
        roleId,
        teamSince: now,
        tierSince: now,
        updatedAt: now,
      });
    }
  }

  /** Saves the tier of one member. */
  async setMember({
    guildId,
    userId,
    tier = 'member',
    setBy = 'auto',
    roleId,
    teamSince,
    tierSince,
  }) {
    const guild = cleanId(guildId);
    const user = cleanId(userId);
    if (!guild || !user) throw new Error(serverAndAMemberAreRequired);

    const current = this.getMember(guild, user);
    const now = new Date().toISOString();
    const next = {
      guildId: guild,
      userId: user,
      tier: typeof tier === 'string' && tier.trim() ? tier.trim().slice(0, 32) : 'member',
      setBy: setBy === 'manual' ? 'manual' : 'auto',
      roleId: roleId === undefined ? current?.roleId ?? '' : cleanId(roleId),
      teamSince: teamSince ?? current?.teamSince ?? now,
      tierSince: tierSince ?? current?.tierSince ?? now,
      updatedAt: now,
    };

    this.db
      .prepare(
        `INSERT INTO guild_team_members (
          guild_id, user_id, tier, set_by, role_id, team_since, tier_since, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (guild_id, user_id) DO UPDATE SET
          tier = excluded.tier,
          set_by = excluded.set_by,
          role_id = excluded.role_id,
          team_since = excluded.team_since,
          tier_since = excluded.tier_since,
          updated_at = excluded.updated_at`,
      )
      .run(
        next.guildId,
        next.userId,
        next.tier,
        next.setBy,
        next.roleId,
        next.teamSince,
        next.tierSince,
        next.updatedAt,
      );
    this.members.set(memberKey(guild, user), next);
    return { ...next };
  }

  /** Every server with stored team data. */
  listGuildIds() {
    return [
      ...new Set([
        ...this.states.keys(),
        ...this.tierConfigs.keys(),
        ...[...this.members.values()].map((member) => member.guildId),
      ]),
    ];
  }

  /** Removes the team data of a server after the retention period. */
  removeForGuild(guildId) {
    const guild = String(guildId ?? '');
    const removed = this.db
      .prepare('DELETE FROM guild_team WHERE guild_id = ?')
      .run(guild);
    this.db.prepare('DELETE FROM guild_team_tiers WHERE guild_id = ?').run(guild);
    this.db.prepare('DELETE FROM guild_team_members WHERE guild_id = ?').run(guild);

    this.states.delete(guild);
    this.tierConfigs.delete(guild);
    for (const [key, member] of this.members) {
      if (member.guildId === guild) this.members.delete(key);
    }
    return Number(removed.changes ?? 0);
  }
}

export { DEFAULT_TEAM_CATEGORIES, DEFAULT_TIER_CONFIG, MAX_CATEGORY_NAME, MAX_TEAM_CATEGORIES, MAX_TIER_DAYS, MIN_TEAM_CATEGORIES, TEAM_CATEGORY_IDS, daysSince, defaultTierConfig, normalizeTierConfig, resolveTeamTier } from './tiers.js';
export { buildTeamLinkMessage, postTeamLinkMessage, removeTeamLinkMessage, renewTeamChannels, teamLinkJoinUrl } from './linkChannel.js';
