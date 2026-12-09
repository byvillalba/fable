/**
 * Warning retention: the choices the dashboard offers and the default.
 *
 * A warning expires after the chosen number of days; "Never" keeps it.
 */

import { SERVER_REQUIRED, USER_REQUIRED } from '../shared/messages.js';

/** Warning retention choices offered by the dashboard, in days. */
export const WARNING_RETENTION_DAYS = Object.freeze([7, 30, 90, 180, 365]);

/** Warnings expire after this many days unless the server chooses "Never". */
export const DEFAULT_WARNING_RETENTION_DAYS = 30;

/**
 * Converts a stored or submitted value to days, or null for "Never".
 * Invalid values fall back to the default retention.
 */
export function warningRetentionDays(value) {
  if (value === null || value === 'never' || value === 0) return null;
  const days = Number(value);
  return WARNING_RETENTION_DAYS.includes(days) ? days : DEFAULT_WARNING_RETENTION_DAYS;
}

/** The moment a warning becomes inactive, or null when it never expires. */
export function warningExpiresAt(createdAt, retentionDays) {
  const days = warningRetentionDays(retentionDays);
  if (days === null) return null;
  const date = new Date(createdAt);
  if (Number.isNaN(date.getTime())) return null;
  return new Date(date.getTime() + days * 24 * 60 * 60 * 1000);
}

/** The first instant that is still inside the retention window. */
function retentionCutoff(retentionDays, now = new Date()) {
  const days = warningRetentionDays(retentionDays);
  if (days === null) return null;
  return new Date(now.getTime() - days * 24 * 60 * 60 * 1000).toISOString();
}

function rowToWarning(row) {
  return {
    id: Number(row.id),
    guildId: row.guild_id,
    userId: row.user_id,
    userName: row.user_name || row.user_id,
    moderatorId: row.moderator_id,
    reason: row.reason,
    createdAt: row.created_at,
  };
}

/**
 * Stores one row per warning so the dashboard can count active warnings per
 * user and /warnings can show every timestamp. Rows are server-scoped and are
 * removed by the normal server retention after the bot leaves.
 */
export class WarningStore {
  constructor(db) {
    this.db = db;
  }

  async load() {
    // Warnings are read directly; there is no cache to warm up.
    return this;
  }

  /** Adds a warning and returns the stored row. */
  add(
    guildId,
    {
      userId,
      userName = '',
      moderatorId = '',
      reason = '',
      createdAt = new Date(),
    } = {},
  ) {
    const guild = String(guildId ?? '').slice(0, 32);
    const user = String(userId ?? '').slice(0, 32);
    if (!guild) throw new Error(SERVER_REQUIRED);
    if (!user) throw new Error(USER_REQUIRED);

    const date = new Date(createdAt);
    const timestamp = Number.isNaN(date.getTime()) ? new Date() : date;
    const result = this.db
      .prepare(
        `INSERT INTO guild_warnings (
          guild_id, user_id, user_name, moderator_id, reason, created_at
        ) VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        guild,
        user,
        String(userName ?? '').slice(0, 100),
        String(moderatorId ?? '').slice(0, 32),
        String(reason ?? '').slice(0, 512),
        timestamp.toISOString(),
      );

    return {
      id: Number(result.lastInsertRowid),
      guildId: guild,
      userId: user,
      userName: String(userName ?? '').slice(0, 100) || user,
      moderatorId: String(moderatorId ?? '').slice(0, 32),
      reason: String(reason ?? '').slice(0, 512),
      createdAt: timestamp.toISOString(),
    };
  }

  /** All active warnings of one user, newest first. */
  listForUser(guildId, userId, retentionDays, now = new Date()) {
    const guild = String(guildId ?? '').slice(0, 32);
    const user = String(userId ?? '').slice(0, 32);
    if (!guild || !user) return [];
    this.prune(guild, retentionDays, now);

    const cutoff = retentionCutoff(retentionDays, now);
    const rows = cutoff
      ? this.db
          .prepare(
            `SELECT id, guild_id, user_id, user_name, moderator_id, reason, created_at
             FROM guild_warnings
             WHERE guild_id = ? AND user_id = ? AND created_at >= ?
             ORDER BY created_at DESC, id DESC`,
          )
          .all(guild, user, cutoff)
      : this.db
          .prepare(
            `SELECT id, guild_id, user_id, user_name, moderator_id, reason, created_at
             FROM guild_warnings
             WHERE guild_id = ? AND user_id = ?
             ORDER BY created_at DESC, id DESC`,
          )
          .all(guild, user);

    return rows.map(rowToWarning);
  }

  /** Active warning counts per user, highest count first. */
  counts(guildId, retentionDays, now = new Date()) {
    const guild = String(guildId ?? '').slice(0, 32);
    if (!guild) return [];
    this.prune(guild, retentionDays, now);

    const cutoff = retentionCutoff(retentionDays, now);
    const rows = cutoff
      ? this.db
          .prepare(
            `SELECT user_id, MAX(user_name) AS user_name, COUNT(*) AS warning_count
             FROM guild_warnings
             WHERE guild_id = ? AND created_at >= ?
             GROUP BY user_id
             ORDER BY warning_count DESC, user_name COLLATE NOCASE ASC`,
          )
          .all(guild, cutoff)
      : this.db
          .prepare(
            `SELECT user_id, MAX(user_name) AS user_name, COUNT(*) AS warning_count
             FROM guild_warnings
             WHERE guild_id = ?
             GROUP BY user_id
             ORDER BY warning_count DESC, user_name COLLATE NOCASE ASC`,
          )
          .all(guild);

    return rows.map((row) => ({
      userId: row.user_id,
      name: row.user_name || row.user_id,
      count: Number(row.warning_count) || 0,
    }));
  }

  /** Deletes warnings older than the server's retention setting. */
  prune(guildId, retentionDays, now = new Date()) {
    const guild = String(guildId ?? '').slice(0, 32);
    if (!guild) return 0;
    const cutoff = retentionCutoff(retentionDays, now);
    if (!cutoff) return 0;
    const result = this.db
      .prepare('DELETE FROM guild_warnings WHERE guild_id = ? AND created_at < ?')
      .run(guild, cutoff);
    return Number(result.changes ?? 0);
  }

  /** Deletes the newest active warning of one user and returns how many went away. */
  removeLatest(guildId, userId, retentionDays, now = new Date()) {
    const active = this.listForUser(guildId, userId, retentionDays, now);
    const latest = active[0];
    if (!latest) return 0;
    const result = this.db
      .prepare('DELETE FROM guild_warnings WHERE id = ? AND guild_id = ?')
      .run(latest.id, String(guildId ?? '').slice(0, 32));
    return Number(result.changes ?? 0);
  }

  /** Deletes every stored warning of one user. */
  removeAllForUser(guildId, userId) {
    const result = this.db
      .prepare('DELETE FROM guild_warnings WHERE guild_id = ? AND user_id = ?')
      .run(String(guildId ?? '').slice(0, 32), String(userId ?? '').slice(0, 32));
    return Number(result.changes ?? 0);
  }

  /** Removes every warning of a server after the normal server retention. */
  removeForGuild(guildId) {
    const result = this.db
      .prepare('DELETE FROM guild_warnings WHERE guild_id = ?')
      .run(String(guildId ?? ''));
    return Number(result.changes ?? 0);
  }

  /** Every server with stored warnings. */
  listGuildIds() {
    return this.db
      .prepare('SELECT DISTINCT guild_id FROM guild_warnings')
      .all()
      .map((row) => String(row.guild_id));
  }
}
