import { PermissionsBitField } from 'discord.js';
import { COLOR_HEX } from '../shared/colors.js';
import { SERVER_REQUIRED } from '../shared/messages.js';

/** How many join-role rules one server may have. */
export const MAX_JOIN_RULES = 2;

/** How many roles one rule can assign. */
export const MAX_ROLES_PER_RULE = 3;

/** The dashboard's wait slider ends at 30 seconds. */
export const MAX_RULE_WAIT_SECONDS = 30;

/** Discord's membership gate can take a moment; never add roles immediately. */
export const DEFAULT_RULE_WAIT_SECONDS = 5;

/** The shortest interval for the missed-join check. */
export const MIN_RECHECK_INTERVAL_MINUTES = 5;

/** The longest interval: once a day. */
export const MAX_RECHECK_INTERVAL_MINUTES = 24 * 60;

/** The dashboard starts the missed-join check at five minutes. */
export const DEFAULT_RECHECK_INTERVAL_MINUTES = 5;

/**
 * Permissions that can affect the whole server. They are warnings, not a
 * reason to reject a role: a server may deliberately give a powerful role.
 * The labels match the permission names shown in Discord's role editor.
 */
const DANGEROUS_PERMISSIONS = Object.freeze([
  ['Administrator', PermissionsBitField.Flags.Administrator],
  ['Ban Members', PermissionsBitField.Flags.BanMembers],
  ['Kick Members', PermissionsBitField.Flags.KickMembers],
  ['Manage Roles', PermissionsBitField.Flags.ManageRoles],
  ['Manage Server', PermissionsBitField.Flags.ManageGuild],
  ['Manage Channels', PermissionsBitField.Flags.ManageChannels],
  ['Manage Webhooks', PermissionsBitField.Flags.ManageWebhooks],
  ['Mention Everyone', PermissionsBitField.Flags.MentionEveryone],
  ['Moderate Members', PermissionsBitField.Flags.ModerateMembers],
]);

/** Whether the server has Discord's rules screen enabled. */
export function hasMembershipScreening(guild) {
  return Boolean(
    guild &&
      Array.isArray(guild.features) &&
      guild.features.includes('MEMBER_VERIFICATION_GATE_ENABLED'),
  );
}

function uniqueRoleIds(roleIds, limit = MAX_ROLES_PER_RULE) {
  return [
    ...new Set(
      (Array.isArray(roleIds) ? roleIds : [])
        .map((roleId) => String(roleId ?? '').slice(0, 32))
        .filter(Boolean),
    ),
  ].slice(0, limit);
}

/** Turns any stored or posted wait time into a whole number of seconds. */
export function ruleWaitSeconds(value) {
  const seconds = Number(value);
  if (!Number.isFinite(seconds)) return DEFAULT_RULE_WAIT_SECONDS;
  return Math.min(MAX_RULE_WAIT_SECONDS, Math.max(0, Math.round(seconds)));
}

/** Turns any stored or posted check interval into whole minutes. */
export function recheckIntervalMinutes(value) {
  const minutes = Number(value);
  if (!Number.isFinite(minutes)) return DEFAULT_RECHECK_INTERVAL_MINUTES;
  return Math.min(
    MAX_RECHECK_INTERVAL_MINUTES,
    Math.max(MIN_RECHECK_INTERVAL_MINUTES, Math.round(minutes)),
  );
}

/** The default global recovery setting of an unsaved server. */
function defaultRecheck() {
  return {
    enabled: true,
    intervalMinutes: DEFAULT_RECHECK_INTERVAL_MINUTES,
    lastRecheckAt: null,
  };
}

function normalizeRule(rule, index) {
  return {
    id: String(rule?.id || `rule-${index + 1}`).slice(0, 32),
    enabled: rule?.enabled === undefined ? true : Boolean(rule.enabled),
    roleIds: uniqueRoleIds(rule?.roleIds),
    waitSeconds: ruleWaitSeconds(rule?.waitSeconds),
  };
}

/**
 * Keeps at most two rules with three roles each. Posted rule lists are
 * normalized the same way as stored ones.
 */
export function normalizeRules(rules) {
  return (Array.isArray(rules) ? rules : []).slice(0, MAX_JOIN_RULES).map(normalizeRule);
}

/**
 * Checks the selected roles without blocking dangerous choices. The returned
 * warnings explain why Fable may not be able to assign a role.
 */
export function analyzeJoinRoles(guild, roleIds) {
  const selected = uniqueRoleIds(roleIds);
  const me = guild?.members?.me;
  const canManageRoles = Boolean(
    me?.permissions?.has(PermissionsBitField.Flags.ManageRoles),
  );
  const highestRole = me?.roles?.highest;
  const roles = [];
  const warnings = [];
  const invalidRoleIds = [];

  for (const roleId of selected) {
    const role = guild?.roles?.cache?.get(roleId);
    if (!role || role.id === guild.id || role.managed) {
      invalidRoleIds.push(roleId);
      continue;
    }

    const dangerousPermissions = role.permissions?.has(
      PermissionsBitField.Flags.Administrator,
    )
      ? ['Administrator']
      : DANGEROUS_PERMISSIONS.filter(([, flag]) => role.permissions?.has(flag)).map(
          ([label]) => label,
        );
    const assignable = Boolean(
      canManageRoles && highestRole && role.position < highestRole.position,
    );

    roles.push({
      id: role.id,
      name: role.name,
      color: role.hexColor === COLOR_HEX.roleNone ? null : role.hexColor,
      dangerousPermissions,
      assignable,
    });

    if (dangerousPermissions.length) {
      warnings.push(
        `Role "${role.name}" has dangerous permissions: ${dangerousPermissions.join(', ')}.`,
      );
    }
    if (!assignable) {
      warnings.push(
        `Fable cannot assign role "${role.name}" yet. It needs Manage Roles and its highest role must be above this role.`,
      );
    }
  }

  return { roles, warnings, invalidRoleIds };
}

function parseJsonArray(value) {
  if (typeof value !== 'string') return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function parseRoleIds(value) {
  return uniqueRoleIds(parseJsonArray(value));
}

function parseRules(value) {
  return normalizeRules(parseJsonArray(value));
}

/**
 * Stores the join-role rules of a server. Rows are removed with the rest of a
 * server's data after Fable has been absent for the retention time.
 */
export class JoinRolesStore {
  constructor(db) {
    this.db = db;
    /** @type {Map<string, {enabled: boolean, rules: Array<{id: string, enabled: boolean, roleIds: string[], waitSeconds: number}>, waitForScreening: boolean}>} */
    this.states = new Map();
  }

  /**
   * Rows from before multiple rules kept one flat role list. Turn it into the
   * first rule and store the result, so a later restart does not bring back
   * rules that were deleted in the meantime.
   */
  migrateLegacyRule(row) {
    const roleIds = parseRoleIds(row.roles_json);
    const rules = roleIds.length ? normalizeRules([{ roleIds }]) : [];
    try {
      this.db
        .prepare('UPDATE guild_join_roles SET rules_json = ? WHERE guild_id = ?')
        .run(JSON.stringify(rules), row.guild_id);
    } catch (error) {
      console.warn('[join-roles] Could not migrate the saved rule:', error.message);
    }
    return rules;
  }

  async load() {
    try {
      const rows = this.db
        .prepare(
          'SELECT guild_id, enabled, roles_json, rules_json, wait_for_screening, recheck_enabled, recheck_interval_minutes, last_recheck_at FROM guild_join_roles',
        )
        .all();
      this.states = new Map(
        rows.map((row) => [
          row.guild_id,
          {
            enabled: row.enabled !== 0,
            rules:
              row.rules_json == null
                ? this.migrateLegacyRule(row)
                : parseRules(row.rules_json),
            waitForScreening: row.wait_for_screening !== 0,
            recheck: {
              enabled: row.recheck_enabled !== 0,
              intervalMinutes: recheckIntervalMinutes(row.recheck_interval_minutes),
              lastRecheckAt: row.last_recheck_at ?? null,
            },
          },
        ]),
      );
    } catch (error) {
      this.states = new Map();
      console.warn('[join-roles] Could not load the saved settings:', error.message);
    }
    return this;
  }

  get(guildId) {
    const guild = String(guildId ?? '');
    const state = this.states.get(guild);
    return {
      guildId: guild,
      enabled: state ? state.enabled : false,
      rules: state
        ? state.rules.map((rule) => ({ ...rule, roleIds: [...rule.roleIds] }))
        : [],
      waitForScreening: state ? state.waitForScreening : true,
      recheck: state ? { ...state.recheck } : defaultRecheck(),
    };
  }

  async update({ guildId, enabled, rules, waitForScreening, recheck }) {
    const guild = String(guildId ?? '').slice(0, 32);
    if (!guild) throw new Error(SERVER_REQUIRED);

    const current = this.get(guild);
    const nextEnabled = enabled === undefined ? current.enabled : Boolean(enabled);
    const nextRecheck = {
      enabled:
        recheck?.enabled === undefined ? current.recheck.enabled : Boolean(recheck.enabled),
      intervalMinutes:
        recheck?.intervalMinutes === undefined
          ? current.recheck.intervalMinutes
          : recheckIntervalMinutes(recheck.intervalMinutes),
      lastRecheckAt: current.recheck.lastRecheckAt,
    };

    // Switching the module or the check back on starts a fresh window; members
    // who joined while it was off are not back-filled.
    if (
      (!current.enabled && nextEnabled) ||
      (!current.recheck.enabled && nextRecheck.enabled)
    ) {
      nextRecheck.lastRecheckAt = null;
    }

    const state = {
      enabled: nextEnabled,
      rules: normalizeRules(rules === undefined ? current.rules : rules),
      waitForScreening:
        waitForScreening === undefined
          ? current.waitForScreening
          : Boolean(waitForScreening),
      recheck: nextRecheck,
    };

    // Keep the old flat list in sync for dashboards and bots that still read it.
    const legacyRoleIds = [...new Set(state.rules.flatMap((rule) => rule.roleIds))].slice(0, 20);

    this.db
      .prepare(
        `INSERT INTO guild_join_roles (
           guild_id, enabled, roles_json, rules_json, wait_for_screening,
           recheck_enabled, recheck_interval_minutes, last_recheck_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (guild_id) DO UPDATE SET
           enabled = excluded.enabled,
           roles_json = excluded.roles_json,
           rules_json = excluded.rules_json,
           wait_for_screening = excluded.wait_for_screening,
           recheck_enabled = excluded.recheck_enabled,
           recheck_interval_minutes = excluded.recheck_interval_minutes,
           last_recheck_at = excluded.last_recheck_at,
           updated_at = excluded.updated_at`,
      )
      .run(
        guild,
        state.enabled ? 1 : 0,
        JSON.stringify(legacyRoleIds),
        JSON.stringify(state.rules),
        state.waitForScreening ? 1 : 0,
        state.recheck.enabled ? 1 : 0,
        state.recheck.intervalMinutes,
        state.recheck.lastRecheckAt,
        new Date().toISOString(),
      );
    this.states.set(guild, state);
    return { guildId: guild, ...state, recheck: { ...state.recheck } };
  }

  /** Remembers when a server's recent joins were checked last. */
  markRecheck(guildId, at = new Date()) {
    const guild = String(guildId ?? '');
    const state = this.states.get(guild);
    if (!state) return null;
    const iso = (at instanceof Date ? at : new Date(at)).toISOString();
    state.recheck.lastRecheckAt = iso;
    try {
      this.db
        .prepare('UPDATE guild_join_roles SET last_recheck_at = ? WHERE guild_id = ?')
        .run(iso, guild);
    } catch (error) {
      console.warn('[join-roles] Could not save the last check time:', error.message);
    }
    return iso;
  }

  /** Every server with a join-role row, so retention can clean it up. */
  listGuildIds() {
    return this.db
      .prepare('SELECT DISTINCT guild_id FROM guild_join_roles')
      .all()
      .map((row) => String(row.guild_id));
  }

  removeForGuild(guildId) {
    const result = this.db
      .prepare('DELETE FROM guild_join_roles WHERE guild_id = ?')
      .run(String(guildId ?? ''));
    return Number(result.changes ?? 0);
  }
}

export { MAX_RECHECK_LOOKBACK_MS, RECHECK_TICK_MS, isJoinRoleRecheckDue, joinRoleRecheckLookbackMs, missingJoinRoleIds, recentJoinRoleCandidates } from './recheck.js';
