
import { SERVER_REQUIRED } from '../shared/messages.js';
import {
  DEFAULT_WARNING_RETENTION_DAYS,
  warningRetentionDays as normalizeWarningRetentionDays,
} from './warnings.js';

/** Timeout durations offered by /timeout, in seconds. */
export const TIMEOUT_CHOICES = Object.freeze([
  { name: '1 minute', value: 60 },
  { name: '5 minutes', value: 300 },
  { name: '10 minutes', value: 600 },
  { name: '30 minutes', value: 1800 },
  { name: '1 hour', value: 3600 },
  { name: '6 hours', value: 21600 },
  { name: '12 hours', value: 43200 },
  { name: '1 day', value: 86400 },
  { name: '7 days', value: 604800 },
  { name: '14 days', value: 1209600 },
  { name: '28 days', value: 2419200 },
]);

/**
 * Message history that /ban may delete, in seconds. Discord accepts 0 to
 * 604800 seconds (7 days) and only removes messages from the banned member.
 */
export const DELETE_MESSAGE_CHOICES = Object.freeze([
  { name: 'Last hour', value: 3600 },
  { name: 'Last 6 hours', value: 21600 },
  { name: 'Last 12 hours', value: 43200 },
  { name: 'Last 24 hours', value: 86400 },
  { name: 'Last 3 days', value: 259200 },
  { name: 'Last 7 days', value: 604800 },
]);

/** Actions that count toward the moderation summary. Warnings do not. */
const MODERATION_ACTIONS = new Set(['timeout', 'kick', 'ban']);

/** The UTC day key used by the moderation rows, e.g. 2026-12-03. */
function moderationDay(date = new Date()) {
  return new Date(date).toISOString().slice(0, 10);
}

/** Formats a timeout length (in seconds) for direct messages and log entries. */
export function formatDuration(seconds) {
  const value = Math.round(Number(seconds));
  if (!Number.isFinite(value) || value <= 0) return '0 seconds';

  for (const [unit, size] of [
    ['day', 86400],
    ['hour', 3600],
    ['minute', 60],
  ]) {
    if (value >= size) {
      const amount = Math.round(value / size);
      return `${amount} ${unit}${amount === 1 ? '' : 's'}`;
    }
  }

  return `${value} second${value === 1 ? '' : 's'}`;
}

/**
 * Stores the moderation settings of each server: whether the moderation
 * commands are enabled, whether warnings are enabled, how long warnings are
 * kept, and where the actions are logged. Moderation is server-scoped, so
 * every server has its own switch and channel; the rows are removed with the
 * rest of a server's data after the retention period.
 */
export class ModerationStore {
  constructor(db) {
    this.db = db;
    /** @type {Map<string, {enabled: boolean, channelId: string, warningsEnabled: boolean, warningRetentionDays: number | null}>} */
    this.states = new Map();
  }

  async load() {
    try {
      const rows = this.db
        .prepare(
          `SELECT guild_id, log_channel_id, enabled, warnings_enabled, warning_retention_days
           FROM guild_moderation`,
        )
        .all();
      this.states = new Map(
        rows.map((row) => [
          row.guild_id,
          {
            enabled: row.enabled !== 0,
            channelId: row.log_channel_id,
            reportChannelId: row.report_channel_id ?? '',
            warningsEnabled: row.warnings_enabled !== 0,
            warningRetentionDays: normalizeWarningRetentionDays(row.warning_retention_days),
          },
        ]),
      );
    } catch (error) {
      console.warn('[moderation] Could not load the moderation settings:', error.message);
    }
    return this;
  }

  /** The moderation settings of a server. Moderation and warnings default to on. */
  stateFor(guildId) {
    const guild = String(guildId ?? '');
    const state = this.states.get(guild);
    return {
      guildId: guild,
      enabled: state ? state.enabled : true,
      channelId: state ? state.channelId : '',
      reportChannelId: state ? (state.reportChannelId ?? '') : '',
      warningsEnabled: state ? state.warningsEnabled : true,
      warningRetentionDays: state ? state.warningRetentionDays : DEFAULT_WARNING_RETENTION_DAYS,
    };
  }

  isWarningsEnabled(guildId) {
    return this.stateFor(guildId).warningsEnabled;
  }

  isEnabled(guildId) {
    return this.stateFor(guildId).enabled;
  }

  /** The log channel of a server, or an empty string when none is set. */
  getLogChannelId(guildId) {
    return this.stateFor(guildId).channelId;
  }

  async setLogChannel(guildId, channelId) {
    const state = this.stateFor(guildId);
    return this.update({ guildId, enabled: state.enabled, channelId });
  }

  async clearLogChannel(guildId) {
    const state = this.stateFor(guildId);
    return this.update({ guildId, enabled: state.enabled, channelId: '' });
  }

  async setEnabled(guildId, enabled) {
    const state = this.stateFor(guildId);
    return this.update({ guildId, enabled: Boolean(enabled), channelId: state.channelId });
  }

  /** Saves the moderation and warning settings of a server. */
  async update({
    guildId,
    enabled,
    channelId,
    reportChannelId,
    warningsEnabled,
    warningRetentionDays,
  }) {
    const guild = String(guildId ?? '').slice(0, 32);
    if (!guild) {
      throw new Error(SERVER_REQUIRED);
    }

    const current = this.stateFor(guild);
    const channel = String(channelId ?? current.channelId).slice(0, 32);
    const state = {
      enabled: enabled === undefined ? current.enabled : Boolean(enabled),
      channelId: channel,
      reportChannelId: String(reportChannelId ?? current.reportChannelId ?? '').slice(0, 32),
      warningsEnabled:
        warningsEnabled === undefined ? current.warningsEnabled : Boolean(warningsEnabled),
      warningRetentionDays:
        warningRetentionDays === undefined
          ? current.warningRetentionDays
          : normalizeWarningRetentionDays(warningRetentionDays),
    };
    this.db
      .prepare(
        `INSERT INTO guild_moderation (
           guild_id, log_channel_id, report_channel_id, enabled, warnings_enabled, warning_retention_days, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (guild_id) DO UPDATE SET
           log_channel_id = excluded.log_channel_id,
           report_channel_id = excluded.report_channel_id,
           enabled = excluded.enabled,
           warnings_enabled = excluded.warnings_enabled,
           warning_retention_days = excluded.warning_retention_days,
           updated_at = excluded.updated_at`,
      )
      .run(
        guild,
        channel,
        state.reportChannelId,
        state.enabled ? 1 : 0,
        state.warningsEnabled ? 1 : 0,
        state.warningRetentionDays ?? 0,
        new Date().toISOString(),
      );
    this.states.set(guild, state);
    return { guildId: guild, ...state };
  }

  /**
   * Counts one action Fable executed. Only actions that actually happened are
   * recorded; failed or cancelled commands never reach this method.
   */
  recordAction(guildId, action, now = new Date()) {
    const guild = String(guildId ?? '').slice(0, 32);
    if (!guild || !MODERATION_ACTIONS.has(action)) return false;
    const column =
      action === 'timeout' ? 'timeouts' : action === 'kick' ? 'kicks' : 'bans';
    try {
      this.db
        .prepare(
          `INSERT INTO guild_moderation_daily (guild_id, day, ${column})
           VALUES (?, ?, 1)
           ON CONFLICT (guild_id, day) DO UPDATE SET
             ${column} = guild_moderation_daily.${column} + 1`,
        )
        .run(guild, moderationDay(now));
      return true;
    } catch (error) {
      console.warn('[moderation] Could not count the moderation action:', error.message);
      return false;
    }
  }

  /** How many timeouts, kicks and bans Fable executed in the last N days. */
  actionSummary(guildId, windowDays = 30, now = new Date()) {
    const guild = String(guildId ?? '');
    const days = Math.min(365, Math.max(1, Math.trunc(Number(windowDays)) || 30));
    const end = new Date(now);
    const start = new Date(
      Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), end.getUTCDate()),
    );
    start.setUTCDate(start.getUTCDate() - (days - 1));

    try {
      const row = this.db
        .prepare(
          `SELECT COALESCE(SUM(timeouts), 0) AS timeouts,
                  COALESCE(SUM(kicks), 0) AS kicks,
                  COALESCE(SUM(bans), 0) AS bans
           FROM guild_moderation_daily
           WHERE guild_id = ? AND day >= ?`,
        )
        .get(guild, moderationDay(start));
      const timeouts = Number(row?.timeouts ?? 0);
      const kicks = Number(row?.kicks ?? 0);
      const bans = Number(row?.bans ?? 0);
      return { timeouts, kicks, bans, total: timeouts + kicks + bans, windowDays: days };
    } catch (error) {
      console.warn('[moderation] Could not read the moderation summary:', error.message);
      return { timeouts: 0, kicks: 0, bans: 0, total: 0, windowDays: days };
    }
  }

  /** Removes the settings of a server after the retention period. */
  async removeForGuild(guildId) {
    const guild = String(guildId ?? '');
    this.db.prepare('DELETE FROM guild_moderation WHERE guild_id = ?').run(guild);
    this.db.prepare('DELETE FROM guild_moderation_daily WHERE guild_id = ?').run(guild);
    this.states.delete(guild);
  }

  /** Every server with moderation settings or recorded actions. */
  listGuildIds() {
    const ids = new Set(this.states.keys());
    try {
      for (const row of this.db
        .prepare('SELECT DISTINCT guild_id FROM guild_moderation_daily')
        .all()) {
        ids.add(row.guild_id);
      }
    } catch (error) {
      console.warn('[moderation] Could not list the action counters:', error.message);
    }
    return [...ids];
  }
}

export { DEFAULT_WARNING_RETENTION_DAYS, WARNING_RETENTION_DAYS, WarningStore, warningExpiresAt, warningRetentionDays } from './warnings.js';
export {
  WARNINGS_ACTION_PREFIX,
  handleWarningsComponent,
  isWarningsAction,
  runWarnCommand,
  runWarningsCommand,
} from './warningCommands.js';
