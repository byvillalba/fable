import { ChannelType } from 'discord.js';
import { clampInteger } from '../shared/text.js';
import { SERVER_REQUIRED } from '../shared/messages.js';
import { dynamicSlowModeTurnedOff } from './messages.js';

/**
 * Dynamic slow mode for one text channel per server.
 *
 * Fable counts the human messages inside a rolling window and scales Discord's
 * slow mode between a quiet value and a busy value. Online counts are never
 * used: only real messages in the configured channel matter. While a channel is
 * quiet there are no message events, so a periodic sweep lowers the slow mode
 * again after the activity has stopped.
 */

/** The feature supports one channel per server for now. */
export const MAX_DYNAMIC_SLOW_MODE_CHANNELS = 1;
/** Discord accepts 0 to 21600 seconds; the feature stays at ten minutes. */
export const MIN_SLOW_MODE_SECONDS = 0;
export const MAX_SLOW_MODE_SECONDS = 600;
export const MAX_SLOW_MODE_RATE = 120;
export const MIN_WINDOW_MINUTES = 1;
export const MAX_WINDOW_MINUTES = 30;
export const DEFAULT_QUIET_SECONDS = 2;
export const DEFAULT_BUSY_SECONDS = 6;
export const DEFAULT_QUIET_RATE = 3;
export const DEFAULT_BUSY_RATE = 12;
export const DEFAULT_WINDOW_MINUTES = 5;
/** One channel edit per channel at most this often, to stay kind to Discord. */
export const APPLY_COOLDOWN_MS = 45_000;
/** The periodic sweep lowers the slow mode again when a channel goes quiet. */
export const SWEEP_INTERVAL_MS = 2 * 60 * 1000;

const MAX_ID_LENGTH = 32;

const SENDABLE_CHANNEL_TYPES = new Set([ChannelType.GuildText, ChannelType.GuildAnnouncement]);

const DEFAULT_SETTINGS = Object.freeze({
  guildId: '',
  enabled: false,
  channelId: '',
  quietSeconds: DEFAULT_QUIET_SECONDS,
  busySeconds: DEFAULT_BUSY_SECONDS,
  quietRate: DEFAULT_QUIET_RATE,
  busyRate: DEFAULT_BUSY_RATE,
  windowMinutes: DEFAULT_WINDOW_MINUTES,
  appliedSeconds: null,
  previousSeconds: null,
  lastAppliedAt: null,
  updatedAt: null,
});

/**
 * Scales the slow mode between the quiet and the busy value.
 *
 * Below the quiet rate the quiet value applies, above the busy rate the busy
 * value; in between the value grows in a straight line. The result is a whole
 * number of seconds, clamped to the configured range.
 */
export function computeSlowModeSeconds({
  quietSeconds,
  busySeconds,
  quietRate,
  busyRate,
  rate,
} = {}) {
  const quiet = clampInteger(quietSeconds, MIN_SLOW_MODE_SECONDS, MAX_SLOW_MODE_SECONDS);
  const busy = Math.max(
    quiet,
    clampInteger(busySeconds, MIN_SLOW_MODE_SECONDS, MAX_SLOW_MODE_SECONDS),
  );
  const low = clampInteger(quietRate, 0, MAX_SLOW_MODE_RATE - 1);
  const high = Math.max(
    low + 1,
    clampInteger(busyRate, 1, MAX_SLOW_MODE_RATE),
  );
  const value = Number(rate);

  if (!Number.isFinite(value) || value <= low) return quiet;
  if (value >= high) return busy;

  const step = (busy - quiet) / (high - low);
  return Math.min(busy, Math.max(quiet, Math.round(quiet + step * (value - low))));
}

/** Cleans settings and keeps the rates and seconds in a usable order. */
export function normalizeSlowModeSettings(input = {}, fallback = DEFAULT_SETTINGS) {
  const base = fallback ?? DEFAULT_SETTINGS;
  const quietSeconds = clampInteger(
    input.quietSeconds === undefined ? base.quietSeconds : input.quietSeconds,
    MIN_SLOW_MODE_SECONDS,
    MAX_SLOW_MODE_SECONDS,
  );
  const busySeconds = Math.max(
    quietSeconds,
    clampInteger(
      input.busySeconds === undefined ? base.busySeconds : input.busySeconds,
      MIN_SLOW_MODE_SECONDS,
      MAX_SLOW_MODE_SECONDS,
    ),
  );
  const quietRate = clampInteger(
    input.quietRate === undefined ? base.quietRate : input.quietRate,
    0,
    MAX_SLOW_MODE_RATE - 1,
  );
  const busyRate = Math.max(
    quietRate + 1,
    clampInteger(
      input.busyRate === undefined ? base.busyRate : input.busyRate,
      1,
      MAX_SLOW_MODE_RATE,
    ),
  );

  return {
    guildId: String(input.guildId ?? base.guildId ?? '').slice(0, MAX_ID_LENGTH),
    enabled: input.enabled === undefined ? Boolean(base.enabled) : Boolean(input.enabled),
    channelId:
      input.channelId === undefined
        ? String(base.channelId ?? '')
        : String(input.channelId ?? '').slice(0, MAX_ID_LENGTH),
    quietSeconds,
    busySeconds,
    quietRate,
    busyRate,
    windowMinutes: clampInteger(
      input.windowMinutes === undefined ? base.windowMinutes : input.windowMinutes,
      MIN_WINDOW_MINUTES,
      MAX_WINDOW_MINUTES,
    ),
    appliedSeconds:
      input.appliedSeconds === undefined
        ? readNullableSeconds(base.appliedSeconds)
        : readNullableSeconds(input.appliedSeconds),
    previousSeconds:
      input.previousSeconds === undefined
        ? readNullableSeconds(base.previousSeconds)
        : readNullableSeconds(input.previousSeconds),
    lastAppliedAt:
      input.lastAppliedAt === undefined
        ? (typeof base.lastAppliedAt === 'string' ? base.lastAppliedAt : null)
        : typeof input.lastAppliedAt === 'string'
          ? input.lastAppliedAt
          : null,
    updatedAt: typeof input.updatedAt === 'string' ? input.updatedAt : null,
  };
}

/** True for a text channel that can have a slow mode. */
export function isSlowModeChannel(channel) {
  return Boolean(channel) && SENDABLE_CHANNEL_TYPES.has(channel.type);
}

/** Stores the dynamic slow mode settings of every server in SQLite. */
export class DynamicSlowModeStore {
  constructor(db) {
    this.db = db;
    /** @type {Map<string, object>} */
    this.guilds = new Map();
  }

  async load() {
    this.guilds = new Map();
    try {
      const rows = this.db
        .prepare(
          `SELECT guild_id, enabled, channel_id, quiet_seconds, busy_seconds, quiet_rate,
                  busy_rate, window_minutes, applied_seconds, previous_seconds,
                  last_applied_at, updated_at
           FROM guild_dynamic_slow_mode`,
        )
        .all();
      for (const row of rows) {
        this.guilds.set(
          row.guild_id,
          normalizeSlowModeSettings({
            guildId: row.guild_id,
            enabled: row.enabled !== 0,
            channelId: row.channel_id,
            quietSeconds: row.quiet_seconds,
            busySeconds: row.busy_seconds,
            quietRate: row.quiet_rate,
            busyRate: row.busy_rate,
            windowMinutes: row.window_minutes,
            appliedSeconds: row.applied_seconds,
            previousSeconds: row.previous_seconds,
            lastAppliedAt: row.last_applied_at,
            updatedAt: row.updated_at,
          }),
        );
      }
    } catch (error) {
      console.warn('[slow-mode] Could not load the dynamic slow mode settings:', error.message);
    }
    return this;
  }

  get(guildId) {
    const id = String(guildId ?? '').slice(0, MAX_ID_LENGTH);
    const stored = this.guilds.get(id);
    return stored
      ? { ...stored }
      : { ...DEFAULT_SETTINGS, guildId: id };
  }

  async update(guildId, input) {
    const id = String(guildId ?? '').slice(0, MAX_ID_LENGTH);
    if (!id) throw new Error(SERVER_REQUIRED);

    const next = normalizeSlowModeSettings(
      { ...input, guildId: id, updatedAt: new Date().toISOString() },
      this.get(id),
    );
    this.write(next);
    return { ...next };
  }

  async removeForGuild(guildId) {
    const id = String(guildId ?? '').slice(0, MAX_ID_LENGTH);
    this.db.prepare('DELETE FROM guild_dynamic_slow_mode WHERE guild_id = ?').run(id);
    this.guilds.delete(id);
  }

  listGuildIds() {
    return [...this.guilds.keys()];
  }

  write(state) {
    const normalized = normalizeSlowModeSettings(state);
    try {
      this.db
        .prepare(
          `INSERT INTO guild_dynamic_slow_mode (
             guild_id, enabled, channel_id, quiet_seconds, busy_seconds, quiet_rate,
             busy_rate, window_minutes, applied_seconds, previous_seconds,
             last_applied_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (guild_id) DO UPDATE SET
             enabled = excluded.enabled,
             channel_id = excluded.channel_id,
             quiet_seconds = excluded.quiet_seconds,
             busy_seconds = excluded.busy_seconds,
             quiet_rate = excluded.quiet_rate,
             busy_rate = excluded.busy_rate,
             window_minutes = excluded.window_minutes,
             applied_seconds = excluded.applied_seconds,
             previous_seconds = excluded.previous_seconds,
             last_applied_at = excluded.last_applied_at,
             updated_at = excluded.updated_at`,
        )
        .run(
          normalized.guildId,
          normalized.enabled ? 1 : 0,
          normalized.channelId,
          normalized.quietSeconds,
          normalized.busySeconds,
          normalized.quietRate,
          normalized.busyRate,
          normalized.windowMinutes,
          normalized.appliedSeconds,
          normalized.previousSeconds,
          normalized.lastAppliedAt,
          normalized.updatedAt ?? new Date().toISOString(),
        );
      this.guilds.set(normalized.guildId, normalized);
    } catch (error) {
      console.warn('[slow-mode] Could not save the dynamic slow mode settings:', error.message);
    }
  }
}

/**
 * Measures the real activity of the configured channel and edits the slow mode.
 *
 * The activity only lives in memory: it is a rolling window of the last
 * messages, so a restart simply starts a new measurement. The values Fable
 * changed are persisted, so disabling the module can still restore the slow mode
 * that was there before.
 */
export class DynamicSlowModeManager {
  constructor({ client, slowMode, cooldownMs = APPLY_COOLDOWN_MS, now = () => Date.now() }) {
    this.client = client;
    this.slowMode = slowMode;
    this.cooldownMs = Math.max(0, Number(cooldownMs) || 0);
    this.now = now;
    /** @type {Map<string, number[]>} */
    this.activity = new Map();
    /** @type {Map<string, NodeJS.Timeout>} */
    this.pending = new Map();
    /** @type {Map<string, number>} */
    this.lastEdits = new Map();
    this.timer = null;
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.sweep().catch((error) => {
        console.warn('[slow-mode] Could not sweep the dynamic slow mode:', error.message);
      });
    }, SWEEP_INTERVAL_MS);
    this.timer.unref?.();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    for (const timer of this.pending.values()) clearTimeout(timer);
    this.pending.clear();
  }

  /** Counts one human message in the configured channel, if it matches. */
  record(message) {
    const guildId = String(message?.guild?.id ?? '');
    const channelId = String(message?.channelId ?? message?.channel?.id ?? '');
    if (!guildId || !channelId || message?.author?.bot) return false;

    const config = this.slowMode.get(guildId);
    if (!config.enabled || config.channelId !== channelId) return false;

    const now = this.now();
    const list = this.activity.get(guildId) ?? [];
    list.push(now);
    // Keep the memory small even if a sweep was delayed.
    if (list.length > 4000) list.splice(0, list.length - 4000);
    this.activity.set(guildId, list);
    this.schedule(guildId);
    return true;
  }

  /** Applies the new value shortly after a message, so bursts cost one edit. */
  schedule(guildId) {
    if (this.pending.has(guildId)) return;
    const timer = setTimeout(() => {
      this.pending.delete(guildId);
      void this.applyGuild(guildId).catch((error) => {
        console.warn('[slow-mode] Could not apply the slow mode:', error.message);
      });
    }, 5_000);
    timer.unref?.();
    this.pending.set(guildId, timer);
  }

  activityInWindow(guildId, config, now = this.now()) {
    const cutoff = now - config.windowMinutes * 60_000;
    return (this.activity.get(guildId) ?? []).filter((stamp) => stamp >= cutoff);
  }

  rateFor(guildId, config, now = this.now()) {
    const count = this.activityInWindow(guildId, config, now).length;
    return Math.round((count / Math.max(1, config.windowMinutes)) * 10) / 10;
  }

  /** The live numbers for the dashboard payload. */
  statusFor(guildId, config = this.slowMode.get(guildId)) {
    const channel = this.resolveChannel(config.channelId);
    return {
      currentSeconds:
        typeof channel?.rateLimitPerUser === 'number' ? channel.rateLimitPerUser : null,
      ratePerMinute: this.rateFor(guildId, config),
      messageCount: this.activityInWindow(guildId, config).length,
    };
  }

  resolveChannel(channelId) {
    const id = String(channelId ?? '');
    if (!id) return null;
    return this.client.channels?.cache?.get?.(id) ?? null;
  }

  /** Edits the slow mode when the computed value differs and the cooldown passed. */
  async applyGuild(guildId, { force = false } = {}) {
    const config = this.slowMode.get(guildId);
    if (!config.enabled || !config.channelId) return false;

    const channel = this.resolveChannel(config.channelId);
    if (!channel) return false;

    const now = this.now();
    const lastEdit = this.lastEdits.get(guildId) ?? parseTime(config.lastAppliedAt);
    if (!force && lastEdit && now - lastEdit < this.cooldownMs) return false;

    const seconds = computeSlowModeSeconds({
      ...config,
      rate: this.rateFor(guildId, config, now),
    });
    const current = typeof channel.rateLimitPerUser === 'number' ? channel.rateLimitPerUser : 0;
    if (current === seconds) return false;

    const previous =
      config.appliedSeconds !== null
        ? (config.previousSeconds ?? current)
        : current;

    try {
      await channel.setRateLimitPerUser(
        seconds,
        `Dynamic slow mode (${this.rateFor(guildId, config, now)} messages per minute)`,
      );
    } catch (error) {
      console.warn(
        `[slow-mode] Could not set the slow mode of channel ${channel.id} in ${guildId}:`,
        error.message,
      );
      return false;
    }

    this.lastEdits.set(guildId, now);
    await this.slowMode.update(guildId, {
      appliedSeconds: seconds,
      previousSeconds: previous,
      lastAppliedAt: new Date(now).toISOString(),
    });
    return true;
  }

  /** Puts the slow mode back that was there before Fable changed it. */
  async restore(guildId, config = this.slowMode.get(guildId)) {
    this.clearPending(guildId);
    this.activity.delete(guildId);
    this.lastEdits.delete(guildId);

    if (config.appliedSeconds === null) return false;
    const channel = this.resolveChannel(config.channelId);
    const target = config.previousSeconds ?? 0;

    if (channel) {
      try {
        if (channel.rateLimitPerUser !== target) {
          await channel.setRateLimitPerUser(target, dynamicSlowModeTurnedOff);
        }
      } catch (error) {
        console.warn(
          `[slow-mode] Could not restore the slow mode of channel ${channel.id} in ${guildId}:`,
          error.message,
        );
      }
    }

    await this.slowMode.update(guildId, {
      appliedSeconds: null,
      previousSeconds: null,
      lastAppliedAt: null,
    });
    return true;
  }

  /**
   * Reacts to a saved setting: a disabled module or a new channel restores the
   * old channel first, then the new channel gets its value right away.
   */
  async handleSettingsChange(previous, next) {
    if (!next?.guildId) return false;
    let changed = false;

    if (previous?.appliedSeconds !== null && previous?.appliedSeconds !== undefined) {
      if (!next.enabled || previous.channelId !== next.channelId) {
        changed = (await this.restore(next.guildId, previous)) || changed;
      }
    }

    this.clearPending(next.guildId);
    this.activity.delete(next.guildId);

    if (next.enabled && next.channelId) {
      changed = (await this.applyGuild(next.guildId, { force: true })) || changed;
    }
    return changed;
  }

  /** The configured channel was deleted: Fable cannot restore its slow mode. */
  async handleChannelDelete(channel) {
    const guildId = String(channel?.guildId ?? channel?.guild?.id ?? '');
    if (!guildId) return false;

    const config = this.slowMode.get(guildId);
    if (!config.channelId || config.channelId !== channel.id) return false;

    this.clearPending(guildId);
    this.activity.delete(guildId);
    this.lastEdits.delete(guildId);
    await this.slowMode.update(guildId, {
      channelId: '',
      appliedSeconds: null,
      previousSeconds: null,
      lastAppliedAt: null,
    });
    return true;
  }

  /** Recalculates every enabled channel; quiet channels need no message event. */
  async sweep() {
    let changed = 0;
    for (const guildId of this.slowMode.listGuildIds()) {
      const config = this.slowMode.get(guildId);
      try {
        if (!config.enabled) {
          if (config.appliedSeconds !== null) {
            await this.restore(guildId, config);
            changed += 1;
          }
          continue;
        }
        if (await this.applyGuild(guildId)) changed += 1;
      } catch (error) {
        console.warn(`[slow-mode] Could not sweep the channel of ${guildId}:`, error.message);
      }
    }
    return changed;
  }

  clearPending(guildId) {
    const timer = this.pending.get(guildId);
    if (!timer) return;
    clearTimeout(timer);
    this.pending.delete(guildId);
  }
}

function readNullableSeconds(value) {
  if (value === null || value === undefined || value === '') return null;
  return clampInteger(value, MIN_SLOW_MODE_SECONDS, MAX_SLOW_MODE_SECONDS);
}

function parseTime(value) {
  const time = Date.parse(String(value ?? ''));
  return Number.isFinite(time) ? time : 0;
}
