import { clampInteger } from '../shared/text.js';
import { normalizeVoiceNameTemplate } from './naming.js';
import { SERVER_REQUIRED } from '../shared/messages.js';
import {
  DEFAULT_VOICE_NAME_TEMPLATE,
  DEFAULT_VOICE_SETTINGS,
  MAX_ID_LENGTH,
  MAX_VOICE_CHANNELS,
  MAX_VOICE_COUNTER,
} from './constants.js';

/** Settings and live sessions for temporary voice channels of one server. */
export class VoiceChannelStore {
  constructor(db) {
    this.db = db;
    /** @type {Map<string, object>} */
    this.guilds = new Map();
    /** @type {Map<string, object>} */
    this.sessions = new Map();
  }

  async load() {
    try {
      const rows = this.db
        .prepare(
          `SELECT guild_id, enabled, category_id, trigger_channel_id, name_template, max_channels, counter, updated_at
           FROM guild_voice_channels`,
        )
        .all();
      this.guilds = new Map(
        rows.map((row) => [
          row.guild_id,
          normalizeSettings({
            guildId: row.guild_id,
            enabled: row.enabled !== 0,
            categoryId: row.category_id,
            triggerChannelId: row.trigger_channel_id,
            nameTemplate: row.name_template,
            maxChannels: row.max_channels,
            counter: row.counter,
            updatedAt: row.updated_at,
          }),
        ]),
      );
    } catch (error) {
      console.warn('[voice] Could not load the voice channel settings:', error.message);
    }

    try {
      const rows = this.db
        .prepare(
          `SELECT channel_id, guild_id, owner_id, number, created_at, locked, auto_locked, user_limit
           FROM voice_channel_sessions`,
        )
        .all();
      this.sessions = new Map(rows.map((row) => [row.channel_id, normalizeSession(row)]));
    } catch (error) {
      console.warn('[voice] Could not load the voice channel sessions:', error.message);
    }

    return this;
  }

  get(guildId) {
    const id = String(guildId ?? '').slice(0, MAX_ID_LENGTH);
    const stored = this.guilds.get(id);
    return stored ? { ...stored } : { ...DEFAULT_VOICE_SETTINGS, guildId: id };
  }

  async update(guildId, input) {
    const id = String(guildId ?? '').slice(0, MAX_ID_LENGTH);
    if (!id) throw new Error(SERVER_REQUIRED);

    const current = this.get(id);
    const next = normalizeSettings({
      guildId: id,
      enabled: input.enabled === undefined ? current.enabled : Boolean(input.enabled),
      categoryId:
        input.categoryId === undefined
          ? current.categoryId
          : String(input.categoryId ?? '').slice(0, MAX_ID_LENGTH),
      triggerChannelId:
        input.triggerChannelId === undefined
          ? current.triggerChannelId
          : String(input.triggerChannelId ?? '').slice(0, MAX_ID_LENGTH),
      nameTemplate:
        input.nameTemplate === undefined ? current.nameTemplate : input.nameTemplate,
      maxChannels: input.maxChannels === undefined ? current.maxChannels : input.maxChannels,
      // The counter is owned by the bot and is never accepted from a client.
      counter: current.counter,
      updatedAt: new Date().toISOString(),
    });
    this.write(next);
    return { ...next };
  }

  /**
   * Returns the next number based on the active sessions, not on old history.
   * No active channel starts again at 1; otherwise the highest active number
   * plus one is used. The stored counter is only a mirror for the dashboard.
   */
  nextCounter(guildId) {
    const activeNumbers = this.sessionsForGuild(guildId)
      .map((session) => Number(session.number))
      .filter((number) => Number.isInteger(number) && number >= 1);
    const highest = activeNumbers.length ? Math.max(...activeNumbers) : 0;
    const counter = highest >= MAX_VOICE_COUNTER ? 1 : highest + 1;
    const current = this.get(guildId);
    const next = { ...current, counter, updatedAt: new Date().toISOString() };
    this.write(next);
    return counter;
  }

  addSession({ channelId, guildId, ownerId, number, createdAt }) {
    const session = normalizeSession({
      channel_id: channelId,
      guild_id: guildId,
      owner_id: ownerId,
      number,
      created_at: createdAt ?? new Date().toISOString(),
    });
    this.db
      .prepare(
        `INSERT INTO voice_channel_sessions (channel_id, guild_id, owner_id, number, created_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (channel_id) DO UPDATE SET
           guild_id = excluded.guild_id,
           owner_id = excluded.owner_id,
           number = excluded.number,
           created_at = excluded.created_at`,
      )
      .run(
        session.channelId,
        session.guildId,
        session.ownerId,
        session.number,
        session.createdAt,
      );
    this.sessions.set(session.channelId, session);
    return { ...session };
  }

  getSession(channelId) {
    const session = this.sessions.get(String(channelId ?? ''));
    return session ? { ...session } : null;
  }

  /** Saves the lock and the member limit of one live channel. */
  updateSession(channelId, patch = {}) {
    const session = this.sessions.get(String(channelId ?? ''));
    if (!session) return null;
    const next = {
      ...session,
      locked: patch.locked === undefined ? session.locked : Boolean(patch.locked),
      autoLocked:
        patch.autoLocked === undefined ? session.autoLocked : Boolean(patch.autoLocked),
      userLimit:
        patch.userLimit === undefined ? session.userLimit : clampInteger(patch.userLimit, 0, 99),
    };
    this.sessions.set(next.channelId, next);
    try {
      this.db
        .prepare(
          `UPDATE voice_channel_sessions SET locked = ?, auto_locked = ?, user_limit = ?
           WHERE channel_id = ?`,
        )
        .run(next.locked ? 1 : 0, next.autoLocked ? 1 : 0, next.userLimit, next.channelId);
    } catch (error) {
      console.warn('[voice] Could not save the lock of a channel:', error.message);
    }
    return { ...next };
  }

  sessionsForGuild(guildId) {
    const id = String(guildId ?? '');
    return [...this.sessions.values()]
      .filter((session) => session.guildId === id)
      .sort((a, b) => a.number - b.number)
      .map((session) => ({ ...session }));
  }

  countSessions(guildId) {
    return this.sessionsForGuild(guildId).length;
  }

  removeSession(channelId) {
    const id = String(channelId ?? '');
    this.db.prepare('DELETE FROM voice_channel_sessions WHERE channel_id = ?').run(id);
    this.sessions.delete(id);
  }

  async removeForGuild(guildId) {
    const id = String(guildId ?? '');
    this.db.prepare('DELETE FROM voice_channel_sessions WHERE guild_id = ?').run(id);
    this.db.prepare('DELETE FROM guild_voice_channels WHERE guild_id = ?').run(id);
    this.guilds.delete(id);
    for (const [channelId, session] of this.sessions) {
      if (session.guildId === id) this.sessions.delete(channelId);
    }
  }

  listGuildIds() {
    const ids = new Set(this.guilds.keys());
    for (const session of this.sessions.values()) ids.add(session.guildId);
    return [...ids];
  }

  write(state) {
    const normalized = normalizeSettings(state);
    try {
      this.db
        .prepare(
          `INSERT INTO guild_voice_channels (
             guild_id, enabled, category_id, trigger_channel_id, name_template, max_channels, counter, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (guild_id) DO UPDATE SET
             enabled = excluded.enabled,
             category_id = excluded.category_id,
             trigger_channel_id = excluded.trigger_channel_id,
             name_template = excluded.name_template,
             max_channels = excluded.max_channels,
             counter = excluded.counter,
             updated_at = excluded.updated_at`,
        )
        .run(
          normalized.guildId,
          normalized.enabled ? 1 : 0,
          normalized.categoryId,
          normalized.triggerChannelId,
          normalized.nameTemplate,
          normalized.maxChannels,
          normalized.counter,
          normalized.updatedAt,
        );
      this.guilds.set(normalized.guildId, normalized);
    } catch (error) {
      console.warn('[voice] Could not save the voice channel settings:', error.message);
    }
  }
}

export function normalizeSettings(input) {
  return {
    guildId: String(input?.guildId ?? '').slice(0, MAX_ID_LENGTH),
    enabled: Boolean(input?.enabled),
    categoryId: String(input?.categoryId ?? '').slice(0, MAX_ID_LENGTH),
    triggerChannelId: String(input?.triggerChannelId ?? '').slice(0, MAX_ID_LENGTH),
    nameTemplate:
      normalizeVoiceNameTemplate(input?.nameTemplate) ||
      normalizeVoiceNameTemplate(DEFAULT_VOICE_NAME_TEMPLATE),
    maxChannels: clampInteger(input?.maxChannels, 0, MAX_VOICE_CHANNELS),
    counter: clampInteger(input?.counter, 0, MAX_VOICE_COUNTER),
    updatedAt: typeof input?.updatedAt === 'string' ? input.updatedAt : null,
  };
}

export function normalizeSession(input) {
  return {
    channelId: String(input?.channel_id ?? input?.channelId ?? '').slice(0, MAX_ID_LENGTH),
    guildId: String(input?.guild_id ?? input?.guildId ?? '').slice(0, MAX_ID_LENGTH),
    ownerId: String(input?.owner_id ?? input?.ownerId ?? '').slice(0, MAX_ID_LENGTH),
    number: clampInteger(input?.number, 1, MAX_VOICE_COUNTER),
    locked: Number(input?.locked ?? 0) === 1 || input?.locked === true,
    autoLocked:
      Number(input?.auto_locked ?? input?.autoLocked ?? 0) === 1 || input?.autoLocked === true,
    userLimit: clampInteger(input?.user_limit ?? input?.userLimit, 0, 99),
    createdAt:
      typeof (input?.created_at ?? input?.createdAt) === 'string'
        ? (input.created_at ?? input.createdAt)
        : new Date().toISOString(),
  };
}
