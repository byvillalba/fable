/**
 * Counts the messages Fable sent from the message library and the custom
 * button actions users executed, per server. The lifetime counters and the
 * daily rows live in SQLite so they survive restarts.
 *
 * The lifetime counters are still kept for older dashboards. The Overview uses
 * `daily`, because a single number that only grows says nothing about whether
 * the server is active right now.
 */

/** At most this many days are read, so a bad request cannot scan forever. */
const MAX_DAILY_DAYS = 60;
const DEFAULT_DAILY_DAYS = 14;

/** The UTC day key used by the daily rows, e.g. 2026-12-03. */
export function statsDay(date = new Date()) {
  return new Date(date).toISOString().slice(0, 10);
}

function startOfUtcDay(date = new Date()) {
  const value = new Date(date);
  return new Date(Date.UTC(value.getUTCFullYear(), value.getUTCMonth(), value.getUTCDate()));
}

function addUtcDays(date, amount) {
  const value = new Date(date);
  value.setUTCDate(value.getUTCDate() + amount);
  return value;
}

export class GuildStatsStore {
  constructor(db) {
    this.db = db;
    this.read = db.prepare(
      'SELECT messages_sent, action_runs FROM guild_stats WHERE guild_id = ?',
    );
    this.addMessages = db.prepare(
      `INSERT INTO guild_stats (guild_id, messages_sent, action_runs, updated_at)
       VALUES (?, ?, 0, ?)
       ON CONFLICT (guild_id) DO UPDATE SET
         messages_sent = guild_stats.messages_sent + excluded.messages_sent,
         updated_at = excluded.updated_at`,
    );
    this.addActions = db.prepare(
      `INSERT INTO guild_stats (guild_id, messages_sent, action_runs, updated_at)
       VALUES (?, 0, ?, ?)
       ON CONFLICT (guild_id) DO UPDATE SET
         action_runs = guild_stats.action_runs + excluded.action_runs,
         updated_at = excluded.updated_at`,
    );
    this.addDailyMessages = db.prepare(
      `INSERT INTO guild_stats_daily (guild_id, day, messages_sent, action_runs)
       VALUES (?, ?, ?, 0)
       ON CONFLICT (guild_id, day) DO UPDATE SET
         messages_sent = guild_stats_daily.messages_sent + excluded.messages_sent`,
    );
    this.addDailyActions = db.prepare(
      `INSERT INTO guild_stats_daily (guild_id, day, messages_sent, action_runs)
       VALUES (?, ?, 0, ?)
       ON CONFLICT (guild_id, day) DO UPDATE SET
         action_runs = guild_stats_daily.action_runs + excluded.action_runs`,
    );
    this.readDaily = db.prepare(
      `SELECT day, messages_sent, action_runs FROM guild_stats_daily
       WHERE guild_id = ? AND day >= ?
       ORDER BY day ASC`,
    );
    this.remove = db.prepare('DELETE FROM guild_stats WHERE guild_id = ?');
    this.removeDaily = db.prepare('DELETE FROM guild_stats_daily WHERE guild_id = ?');
    this.list = db.prepare(
      'SELECT guild_id FROM guild_stats UNION SELECT guild_id FROM guild_stats_daily',
    );
  }

  /** The lifetime counters of one server, defaulting to zero. */
  forGuild(guildId) {
    const id = String(guildId ?? '');
    if (!id) return { messagesSent: 0, actionRuns: 0 };
    try {
      const row = this.read.get(id);
      return {
        messagesSent: Number(row?.messages_sent ?? 0),
        actionRuns: Number(row?.action_runs ?? 0),
      };
    } catch (error) {
      console.warn('[stats] Could not read the server counters:', error.message);
      return { messagesSent: 0, actionRuns: 0 };
    }
  }

  /**
   * The last `days` UTC days, oldest first. Days without activity are filled
   * with zeros, so the dashboard can draw a stable chart and compare the last
   * seven days with the seven before.
   */
  daily(guildId, days = DEFAULT_DAILY_DAYS, now = new Date()) {
    const id = String(guildId ?? '');
    if (!id) return [];
    const count = Math.min(
      MAX_DAILY_DAYS,
      Math.max(1, Math.trunc(Number(days)) || DEFAULT_DAILY_DAYS),
    );
    const end = startOfUtcDay(now);
    const start = addUtcDays(end, -(count - 1));
    const rows = new Map();
    try {
      for (const row of this.readDaily.all(id, statsDay(start))) {
        rows.set(row.day, {
          messagesSent: Number(row.messages_sent ?? 0),
          actionRuns: Number(row.action_runs ?? 0),
        });
      }
    } catch (error) {
      console.warn('[stats] Could not read the daily counters:', error.message);
    }

    const result = [];
    for (let index = 0; index < count; index += 1) {
      const day = statsDay(addUtcDays(start, index));
      const row = rows.get(day);
      result.push({
        day,
        messagesSent: Number(row?.messagesSent ?? 0),
        actionRuns: Number(row?.actionRuns ?? 0),
      });
    }
    return result;
  }

  /** One message from the message library was delivered. */
  addMessagesSent(guildId, count = 1, now = new Date()) {
    this.increment(this.addMessages, guildId, count, 'messages');
    this.incrementDaily(this.addDailyMessages, guildId, count, 'daily messages', now);
  }

  /** One custom button or select action was executed. */
  addActionRun(guildId, count = 1, now = new Date()) {
    this.increment(this.addActions, guildId, count, 'actions');
    this.incrementDaily(this.addDailyActions, guildId, count, 'daily actions', now);
  }

  increment(statement, guildId, count, label) {
    const id = String(guildId ?? '');
    const amount = Math.trunc(Number(count));
    if (!id || !Number.isFinite(amount) || amount <= 0) return;
    try {
      statement.run(id, amount, new Date().toISOString());
    } catch (error) {
      console.warn(`[stats] Could not count ${label}:`, error.message);
    }
  }

  incrementDaily(statement, guildId, count, label, now) {
    const id = String(guildId ?? '');
    const amount = Math.trunc(Number(count));
    if (!id || !Number.isFinite(amount) || amount <= 0) return;
    try {
      statement.run(id, statsDay(now), amount);
    } catch (error) {
      console.warn(`[stats] Could not count ${label}:`, error.message);
    }
  }

  /** Removes the counters after the server retention period. */
  removeForGuild(guildId) {
    const id = String(guildId ?? '');
    this.removeDaily.run(id);
    this.remove.run(id);
  }

  listGuildIds() {
    try {
      return this.list.all().map((row) => row.guild_id);
    } catch (error) {
      console.warn('[stats] Could not list the servers:', error.message);
      return [];
    }
  }
}
