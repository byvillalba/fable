/**
 * Auto delete for one text channel per server.
 *
 * Every human message in the configured channel is deleted as soon as it
 * arrives, so the channel stays empty while its slash commands keep working.
 * Discord posts interaction replies as bot messages, so those stay.
 */

import { ChannelType } from 'discord.js';
import { cleanId } from '../shared/text.js';
import { SERVER_REQUIRED } from '../shared/messages.js';

/** The channel types Discord lets Fable clean up. */
const CLEANABLE_CHANNEL_TYPES = new Set([ChannelType.GuildText, ChannelType.GuildAnnouncement]);

const DEFAULT_SETTINGS = Object.freeze({
  guildId: '',
  enabled: false,
  channelId: '',
  updatedAt: null,
});

/** Cleans the settings of one server; the fallback fills the missing fields. */
export function normalizeAutoDeleteSettings(input = {}, fallback = DEFAULT_SETTINGS) {
  const base = fallback ?? DEFAULT_SETTINGS;
  return {
    guildId: cleanId(input.guildId ?? base.guildId ?? ''),
    enabled: input.enabled === undefined ? Boolean(base.enabled) : Boolean(input.enabled),
    channelId:
      input.channelId === undefined
        ? String(base.channelId ?? '')
        : cleanId(input.channelId ?? ''),
    updatedAt: typeof input.updatedAt === 'string' ? input.updatedAt : null,
  };
}

/** True for a text channel whose messages Fable can delete. */
export function isAutoDeleteChannel(channel) {
  return Boolean(channel) && CLEANABLE_CHANNEL_TYPES.has(channel.type);
}

/** Stores the auto delete channel of every server in SQLite. */
export class AutoDeleteStore {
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
          `SELECT guild_id, enabled, channel_id, updated_at FROM guild_auto_delete`,
        )
        .all();
      for (const row of rows) {
        this.guilds.set(
          row.guild_id,
          normalizeAutoDeleteSettings({
            guildId: row.guild_id,
            enabled: row.enabled !== 0,
            channelId: row.channel_id,
            updatedAt: row.updated_at,
          }),
        );
      }
    } catch (error) {
      console.warn('[auto-delete] Could not load the settings:', error.message);
    }
    return this;
  }

  get(guildId) {
    const id = cleanId(guildId);
    const stored = this.guilds.get(id);
    return stored ? { ...stored } : { ...DEFAULT_SETTINGS, guildId: id };
  }

  async update(guildId, input) {
    const id = cleanId(guildId);
    if (!id) throw new Error(SERVER_REQUIRED);

    const next = normalizeAutoDeleteSettings(
      { ...input, guildId: id, updatedAt: new Date().toISOString() },
      this.get(id),
    );
    this.write(next);
    return { ...next };
  }

  async removeForGuild(guildId) {
    const id = cleanId(guildId);
    this.db.prepare('DELETE FROM guild_auto_delete WHERE guild_id = ?').run(id);
    this.guilds.delete(id);
  }

  listGuildIds() {
    return [...this.guilds.keys()];
  }

  write(state) {
    const normalized = normalizeAutoDeleteSettings(state);
    try {
      this.db
        .prepare(
          `INSERT INTO guild_auto_delete (guild_id, enabled, channel_id, updated_at)
           VALUES (?, ?, ?, ?)
           ON CONFLICT (guild_id) DO UPDATE SET
             enabled = excluded.enabled,
             channel_id = excluded.channel_id,
             updated_at = excluded.updated_at`,
        )
        .run(
          normalized.guildId,
          normalized.enabled ? 1 : 0,
          normalized.channelId,
          normalized.updatedAt ?? new Date().toISOString(),
        );
      this.guilds.set(normalized.guildId, normalized);
    } catch (error) {
      console.warn('[auto-delete] Could not save the settings:', error.message);
    }
  }
}

/**
 * Deletes the human messages of the configured channel.
 *
 * It never throws out of the listener: a missing permission is logged, because
 * a burst of failed deletions must not stop the other message handlers.
 */
export class AutoDeleteManager {
  constructor({ autoDelete }) {
    this.autoDelete = autoDelete;
  }

  /** Deletes one message; true when this message was removed. */
  async handleMessage(message) {
    const guildId = String(message?.guild?.id ?? message?.guildId ?? '');
    const channelId = String(message?.channelId ?? message?.channel?.id ?? '');
    if (!guildId || !channelId) return false;

    // Bot messages and interaction replies are what the channel is for: keep them.
    if (message?.author?.bot) return false;

    const config = this.autoDelete.get(guildId);
    if (!config.enabled || config.channelId !== channelId) return false;

    try {
      await message.delete();
      return true;
    } catch (error) {
      console.warn(
        `[auto-delete] Could not delete a message in channel ${channelId} of ${guildId}:`,
        error.message,
      );
      return false;
    }
  }

  /** The configured channel was deleted: Fable has nothing left to clean. */
  async handleChannelDelete(channel) {
    const guildId = String(channel?.guildId ?? channel?.guild?.id ?? '');
    if (!guildId) return false;

    const config = this.autoDelete.get(guildId);
    if (!config.channelId || config.channelId !== channel.id) return false;

    await this.autoDelete.update(guildId, { channelId: '' });
    return true;
  }
}
