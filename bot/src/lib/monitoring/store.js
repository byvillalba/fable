import { cleanId, coerceText } from '../shared/text.js';
import { normalizeEscalationAction, normalizeMonitoringLimits, targetName } from './normalize.js';
import { incidentKey, mapConfig, mapEvent, mapIncident, mapJunior } from './rows.js';
import {
  DEFAULT_ESCALATION_ACTION,
  DEFAULT_MONITORING_LIMITS,
  MAX_JUNIOR_ACTIVITY,
} from './constants.js';
import { MonitoringActions } from './actions.js';
import { serverMemberAndRoleAreRequired, unknownIncidentStatus } from './messages.js';

export class TeamMonitoring extends MonitoringActions {
  constructor(db, client = null, team = null, moderation = null) {
    super();
    this.db = db;
    this.client = client;
    /** The team store, so an automatic Junior also gets a team tier. */
    this.team = team;
    /** Counts a successful escalation in the moderation summary. */
    this.moderation = moderation;
    /** @type {Map<string, ReturnType<typeof mapConfig>>} */
    this.configs = new Map();
    /** @type {Map<string, ReturnType<typeof mapJunior>>} */
    this.juniors = new Map();
  }

  async load() {
    try {
      const configRows = this.db
        .prepare(
          'SELECT guild_id, enabled, review_channel_id, auto_junior_on_accept, escalation_action, limits_json, updated_at FROM guild_team_monitoring',
        )
        .all();
      this.configs = new Map(
        configRows.map((row) => [row.guild_id, mapConfig(row)]),
      );

      const juniorRows = this.db
        .prepare(
          'SELECT guild_id, user_id, role_id, created_at, updated_at FROM guild_team_juniors',
        )
        .all();
      this.juniors = new Map(
        juniorRows.map((row) => {
          const junior = mapJunior(row);
          return [incidentKey(junior.guildId, junior.userId), junior];
        }),
      );
    } catch (error) {
      console.warn('[team-monitoring] Could not load monitoring data:', error.message);
    }
    return this;
  }

  getConfig(guildId) {
    const guild = String(guildId ?? '');
    return (
      this.configs.get(guild) ?? {
        guildId: guild,
        enabled: false,
        reviewChannelId: '',
        autoJuniorOnAccept: false,
        escalationAction: DEFAULT_ESCALATION_ACTION,
        limits: { ...DEFAULT_MONITORING_LIMITS },
        updatedAt: null,
      }
    );
  }

  async saveConfig({
    guildId,
    enabled,
    reviewChannelId,
    autoJuniorOnAccept,
    escalationAction,
    limits,
  }) {
    const current = this.getConfig(guildId);
    const next = {
      guildId: String(guildId),
      enabled: enabled === undefined ? current.enabled : Boolean(enabled),
      reviewChannelId:
        reviewChannelId === undefined
          ? current.reviewChannelId
          : String(reviewChannelId ?? '').slice(0, 32),
      autoJuniorOnAccept:
        autoJuniorOnAccept === undefined
          ? current.autoJuniorOnAccept
          : Boolean(autoJuniorOnAccept),
      escalationAction:
        escalationAction === undefined
          ? current.escalationAction
          : normalizeEscalationAction(escalationAction),
      limits:
        limits === undefined
          ? { ...current.limits }
          : normalizeMonitoringLimits(limits, current.limits),
      updatedAt: new Date().toISOString(),
    };
    this.db
      .prepare(
        `INSERT INTO guild_team_monitoring (
          guild_id, enabled, review_channel_id, auto_junior_on_accept,
          escalation_action, limits_json, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (guild_id) DO UPDATE SET
          enabled = excluded.enabled,
          review_channel_id = excluded.review_channel_id,
          auto_junior_on_accept = excluded.auto_junior_on_accept,
          escalation_action = excluded.escalation_action,
          limits_json = excluded.limits_json,
          updated_at = excluded.updated_at`,
      )
      .run(
        next.guildId,
        next.enabled ? 1 : 0,
        next.reviewChannelId,
        next.autoJuniorOnAccept ? 1 : 0,
        next.escalationAction,
        JSON.stringify(next.limits),
        next.updatedAt,
      );
    this.configs.set(next.guildId, next);
    return { ...next, limits: { ...next.limits } };
  }

  getJunior(guildId, userId) {
    return (
      this.juniors.get(incidentKey(String(guildId ?? ''), String(userId ?? ''))) ?? null
    );
  }

  listJuniors(guildId) {
    const guild = String(guildId ?? '');
    return [...this.juniors.values()]
      .filter((junior) => junior.guildId === guild)
      .sort((a, b) => a.userId.localeCompare(b.userId));
  }

  async setJunior({ guildId, userId, roleId }) {
    const guild = cleanId(guildId);
    const user = cleanId(userId);
    const role = cleanId(roleId);
    if (!guild || !user || !role) throw new Error(serverMemberAndRoleAreRequired);
    const existing = this.getJunior(guild, user);
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO guild_team_juniors (guild_id, user_id, role_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (guild_id, user_id) DO UPDATE SET
           role_id = excluded.role_id,
           updated_at = excluded.updated_at`,
      )
      .run(guild, user, role, existing?.createdAt ?? now, now);
    const next = {
      guildId: guild,
      userId: user,
      roleId: role,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    this.juniors.set(incidentKey(guild, user), next);
    return { ...next };
  }

  async clearJunior(guildId, userId) {
    const guild = cleanId(guildId);
    const user = cleanId(userId);
    const result = this.db
      .prepare('DELETE FROM guild_team_juniors WHERE guild_id = ? AND user_id = ?')
      .run(guild, user);
    this.juniors.delete(incidentKey(guild, user));
    return Number(result.changes ?? 0) > 0;
  }

  listGuildIds() {
    return [...new Set([
      ...this.configs.keys(),
      ...[...this.juniors.values()].map((junior) => junior.guildId),
    ])];
  }

  removeForGuild(guildId) {
    const guild = cleanId(guildId);
    for (const table of [
      'guild_team_juniors',
      'guild_team_events',
      'guild_team_incidents',
      'guild_team_monitoring',
    ]) {
      this.db.prepare(`DELETE FROM ${table} WHERE guild_id = ?`).run(guild);
    }
    this.configs.delete(guild);
    for (const [key, junior] of this.juniors) {
      if (junior.guildId === guild) this.juniors.delete(key);
    }
    return true;
  }

  recordEvent({
    guildId,
    userId,
    action,
    count = 1,
    targetId = '',
    targetName: eventTarget = '',
    channelId = '',
    auditEntryId = '',
    createdAt = new Date().toISOString(),
  }) {
    const result = this.db
      .prepare(
        `INSERT OR IGNORE INTO guild_team_events (
          guild_id, user_id, action, count, target_id, target_name,
          channel_id, audit_entry_id, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        cleanId(guildId),
        cleanId(userId),
        coerceText(action, 40),
        Math.max(1, Number(count) || 1),
        cleanId(targetId),
        coerceText(eventTarget),
        cleanId(channelId),
        coerceText(auditEntryId, 64),
        createdAt,
      );
    if (!Number(result.changes)) return null;
    const row = this.db
      .prepare('SELECT * FROM guild_team_events WHERE id = ?')
      .get(result.lastInsertRowid);
    return mapEvent(row);
  }

  eventsSince(guildId, userId, action, since) {
    return this.db
      .prepare(
        `SELECT * FROM guild_team_events
         WHERE guild_id = ? AND user_id = ? AND action = ? AND created_at >= ?
         ORDER BY created_at ASC, id ASC`,
      )
      .all(cleanId(guildId), cleanId(userId), coerceText(action, 40), since)
      .map(mapEvent);
  }

  /** The most recent recorded actions for one junior, newest first. */
  listRecentEvents(guildId, userId, limit = MAX_JUNIOR_ACTIVITY) {
    const max = Math.min(
      MAX_JUNIOR_ACTIVITY,
      Math.max(1, Number(limit) || MAX_JUNIOR_ACTIVITY),
    );
    return this.db
      .prepare(
        `SELECT * FROM guild_team_events
         WHERE guild_id = ? AND user_id = ?
         ORDER BY created_at DESC, id DESC
         LIMIT ?`,
      )
      .all(cleanId(guildId), cleanId(userId), max)
      .map(mapEvent);
  }

  findIncidentInWindow(guildId, userId, action, since) {
    const row = this.db
      .prepare(
        `SELECT * FROM guild_team_incidents
         WHERE guild_id = ? AND user_id = ? AND action = ? AND created_at >= ?
         ORDER BY created_at DESC, id DESC LIMIT 1`,
      )
      .get(cleanId(guildId), cleanId(userId), coerceText(action, 40), since);
    return mapIncident(row);
  }

  incidentInWindow(guildId, userId, action, since) {
    return Boolean(this.findIncidentInWindow(guildId, userId, action, since));
  }

  createIncident({
    guildId,
    userId,
    roleId,
    action,
    count,
    windowStart,
    windowEnd,
    details = [],
  }) {
    const now = new Date().toISOString();
    const result = this.db
      .prepare(
        `INSERT INTO guild_team_incidents (
          guild_id, user_id, role_id, action, count, window_start,
          window_end, details_json, status, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'open', ?)`,
      )
      .run(
        cleanId(guildId),
        cleanId(userId),
        cleanId(roleId),
        coerceText(action, 40),
        Math.max(1, Number(count) || 1),
        windowStart,
        windowEnd,
        JSON.stringify(details.slice(0, 20)),
        now,
      );
    return this.getIncident(guildId, result.lastInsertRowid);
  }

  getIncident(guildId, incidentId) {
    const row = this.db
      .prepare('SELECT * FROM guild_team_incidents WHERE guild_id = ? AND id = ?')
      .get(cleanId(guildId), Number(incidentId));
    return mapIncident(row);
  }

  listIncidents(guildId, { status = 'all', limit = 50 } = {}) {
    const max = Math.min(100, Math.max(1, Number(limit) || 50));
    const guild = cleanId(guildId);
    const rows =
      status === 'all'
        ? this.db
            .prepare(
              `SELECT * FROM guild_team_incidents WHERE guild_id = ?
               ORDER BY CASE status WHEN 'open' THEN 0 ELSE 1 END, created_at DESC
               LIMIT ?`,
            )
            .all(guild, max)
        : this.db
            .prepare(
              `SELECT * FROM guild_team_incidents WHERE guild_id = ? AND status = ?
               ORDER BY created_at DESC LIMIT ?`,
            )
            .all(guild, status, max);
    return rows.map(mapIncident);
  }

  setIncidentMessage(guildId, incidentId, channelId, messageId) {
    this.db
      .prepare(
        `UPDATE guild_team_incidents
         SET channel_id = ?, message_id = ? WHERE guild_id = ? AND id = ?`,
      )
      .run(
        cleanId(channelId),
        cleanId(messageId),
        cleanId(guildId),
        Number(incidentId),
      );
  }

  setIncidentStatus(guildId, incidentId, status, reviewerId) {
    const allowed = new Set(['reviewed', 'dismissed']);
    if (!allowed.has(status)) throw new Error(unknownIncidentStatus);
    this.db
      .prepare(
        `UPDATE guild_team_incidents
         SET status = ?, reviewed_by = ?, reviewed_at = ?
         WHERE guild_id = ? AND id = ? AND status = 'open'`,
      )
      .run(
        status,
        cleanId(reviewerId) || null,
        new Date().toISOString(),
        cleanId(guildId),
        Number(incidentId),
      );
    return this.getIncident(guildId, incidentId);
  }

  /**
   * Checks a recorded action against the rolling limit. The first action that
   * crosses the limit creates one open incident for that window. One more
   * action after that warning applies the configured escalation once.
   */
}
