/**
 * Sticky messages for one text channel per server.
 *
 * Fable keeps one message at the bottom of the selected channel. Every new
 * message deletes the old sticky message and posts it again, so it stays the
 * last message in the channel. Fable ignores its own messages, because posting
 * the sticky message would otherwise trigger itself; messages from other bots
 * still move the sticky message down.
 */

import { ChannelType } from 'discord.js';
import { cleanId, parseJson } from '../shared/text.js';
import { SERVER_REQUIRED } from '../shared/messages.js';
import { partHasContent } from '../messages/normalize.js';
import { sendMessage } from '../../messages/compose.js';

/** The feature supports one channel per server for now. */
export const MAX_STICKY_MESSAGE_CHANNELS = 1;

const STICKY_CHANNEL_TYPES = new Set([ChannelType.GuildText, ChannelType.GuildAnnouncement]);

const DEFAULT_SETTINGS = Object.freeze({
  guildId: '',
  enabled: false,
  channelId: '',
  messageId: '',
  part: null,
  updatedAt: null,
});

function clonePart(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return structuredClone(value);
}

/** Cleans the settings of one server; the fallback fills the missing fields. */
export function normalizeStickyMessageSettings(input = {}, fallback = DEFAULT_SETTINGS) {
  const base = fallback ?? DEFAULT_SETTINGS;
  const part = input.part === undefined ? clonePart(base.part) : clonePart(input.part);

  return {
    guildId: cleanId(input.guildId ?? base.guildId ?? ''),
    enabled: input.enabled === undefined ? Boolean(base.enabled) : Boolean(input.enabled),
    channelId:
      input.channelId === undefined
        ? String(base.channelId ?? '')
        : cleanId(input.channelId ?? ''),
    messageId:
      input.messageId === undefined
        ? String(base.messageId ?? '')
        : cleanId(input.messageId ?? ''),
    part,
    updatedAt: typeof input.updatedAt === 'string' ? input.updatedAt : null,
  };
}

/** True for a text channel that can hold a sticky message. */
export function isStickyMessageChannel(channel) {
  return Boolean(channel) && STICKY_CHANNEL_TYPES.has(channel.type);
}

/** Stores the sticky message of every server in SQLite. */
export class StickyMessageStore {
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
          `SELECT guild_id, enabled, channel_id, message_id, part_json, updated_at
           FROM guild_sticky_messages`,
        )
        .all();
      for (const row of rows) {
        this.guilds.set(
          row.guild_id,
          normalizeStickyMessageSettings({
            guildId: row.guild_id,
            enabled: row.enabled !== 0,
            channelId: row.channel_id,
            messageId: row.message_id,
            part: parseJson(row.part_json, null),
            updatedAt: row.updated_at,
          }),
        );
      }
    } catch (error) {
      console.warn('[sticky] Could not load the settings:', error.message);
    }
    return this;
  }

  get(guildId) {
    const id = cleanId(guildId);
    const stored = this.guilds.get(id);
    return stored
      ? normalizeStickyMessageSettings(stored)
      : { ...DEFAULT_SETTINGS, guildId: id, part: null };
  }

  async update(guildId, input) {
    const id = cleanId(guildId);
    if (!id) throw new Error(SERVER_REQUIRED);

    const next = normalizeStickyMessageSettings(
      { ...input, guildId: id, updatedAt: new Date().toISOString() },
      this.get(id),
    );
    this.write(next);
    return { ...next, part: clonePart(next.part) };
  }

  /** Remembers the message Fable posted, or clears it after a deletion. */
  async setMessage(guildId, messageId) {
    const id = cleanId(guildId);
    const current = this.guilds.get(id);
    if (!current) return;
    this.write({ ...current, messageId: cleanId(messageId) });
  }

  async removeForGuild(guildId) {
    const id = cleanId(guildId);
    this.db.prepare('DELETE FROM guild_sticky_messages WHERE guild_id = ?').run(id);
    this.guilds.delete(id);
  }

  listGuildIds() {
    return [...this.guilds.keys()];
  }

  write(state) {
    const normalized = normalizeStickyMessageSettings(state);
    try {
      this.db
        .prepare(
          `INSERT INTO guild_sticky_messages
             (guild_id, enabled, channel_id, message_id, part_json, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT (guild_id) DO UPDATE SET
             enabled = excluded.enabled,
             channel_id = excluded.channel_id,
             message_id = excluded.message_id,
             part_json = excluded.part_json,
             updated_at = excluded.updated_at`,
        )
        .run(
          normalized.guildId,
          normalized.enabled ? 1 : 0,
          normalized.channelId,
          normalized.messageId,
          JSON.stringify(normalized.part),
          normalized.updatedAt ?? new Date().toISOString(),
        );
      this.guilds.set(normalized.guildId, normalized);
    } catch (error) {
      console.warn('[sticky] Could not save the settings:', error.message);
    }
  }
}

/**
 * Keeps the sticky message at the bottom of its channel.
 *
 * A burst of messages is coalesced per server: while one repost is running,
 * another event only marks the server again. The loop then runs once more, so
 * the final repost is always the last one.
 */
export class StickyMessageManager {
  constructor({ client, stickyMessages, actions, applications, roleMenus, stats }) {
    this.client = client;
    this.stickyMessages = stickyMessages;
    this.actions = actions;
    this.applications = applications;
    this.roleMenus = roleMenus;
    this.stats = stats;
    /** @type {Set<string>} */
    this.running = new Set();
    /** @type {Set<string>} */
    this.again = new Set();
  }

  /** Reposts the sticky message after a message in its channel. */
  async handleMessage(message) {
    const guildId = String(message?.guild?.id ?? message?.guildId ?? '');
    const channelId = String(message?.channelId ?? message?.channel?.id ?? '');
    if (!guildId || !channelId) return false;

    // The bot's own posts are the sticky message itself (or another Fable
    // answer); reacting to them would loop forever.
    if (message?.author?.id && message.author.id === this.client.user?.id) return false;

    const config = this.stickyMessages.get(guildId);
    if (!config.enabled || config.channelId !== channelId || !partHasContent(config.part)) {
      return false;
    }

    await this.refresh(guildId);
    return true;
  }

  /** Reposts one server's sticky message, coalescing a burst into one run. */
  async refresh(guildId) {
    const id = cleanId(guildId);
    if (!id) return false;
    if (this.running.has(id)) {
      this.again.add(id);
      return false;
    }

    this.running.add(id);
    try {
      do {
        this.again.delete(id);
        await this.refreshOnce(id);
      } while (this.again.has(id));
    } finally {
      this.running.delete(id);
      this.again.delete(id);
    }
    return true;
  }

  async refreshOnce(guildId) {
    const config = this.stickyMessages.get(guildId);
    if (!config.enabled || !config.channelId || !partHasContent(config.part)) return false;

    if (config.messageId) {
      const deleted = await this.deleteMessage(config.channelId, config.messageId);
      if (deleted) await this.stickyMessages.setMessage(guildId, '');
    }

    try {
      const result = await sendMessage({
        client: this.client,
        actions: this.actions,
        applications: this.applications,
        roleMenus: this.roleMenus,
        stats: this.stats,
        body: {
          guildId,
          channelId: config.channelId,
          parts: [config.part],
        },
      });
      const messageId = result?.sent?.[0]?.messageId ?? '';
      if (messageId) await this.stickyMessages.setMessage(guildId, messageId);
      return Boolean(messageId);
    } catch (error) {
      console.warn(
        `[sticky] Could not post the sticky message in channel ${config.channelId} of ${guildId}:`,
        error.message,
      );
      return false;
    }
  }

  /** Deletes the saved message; a missing channel or message counts as gone. */
  async deleteMessage(channelId, messageId) {
    if (!channelId || !messageId) return true;

    const channel = await this.client.channels?.fetch?.(channelId).catch(() => null);
    if (!channel) return true;

    try {
      if (channel.messages?.delete) {
        await channel.messages.delete(messageId);
      } else {
        const message = await channel.messages?.fetch?.(messageId);
        await message?.delete?.();
      }
      return true;
    } catch (error) {
      if (error?.code === 10008 || error?.status === 404) return true;
      console.warn(
        `[sticky] Could not delete message ${messageId} in channel ${channelId}:`,
        error.message,
      );
      return false;
    }
  }

  /**
   * Applies a saved configuration: remove the previous message first, then
   * post the new one. A disabled module only removes the old message.
   */
  async handleSettingsChange(previous, next) {
    if (!next?.guildId) return false;

    let changed = false;
    if (previous?.messageId && previous?.channelId) {
      const removed = await this.deleteMessage(previous.channelId, previous.messageId);
      if (removed) {
        await this.stickyMessages.setMessage(next.guildId, '');
        changed = true;
      }
    }

    if (!next.enabled || !next.channelId || !partHasContent(next.part)) {
      if (!next.enabled && next.messageId) {
        await this.stickyMessages.setMessage(next.guildId, '');
        changed = true;
      }
      return changed;
    }

    await this.refresh(next.guildId);
    return true;
  }

  /** A deleted channel takes its sticky message with it. */
  async handleChannelDelete(channel) {
    const guildId = String(channel?.guildId ?? channel?.guild?.id ?? '');
    if (!guildId) return false;

    const config = this.stickyMessages.get(guildId);
    if (!config.channelId || config.channelId !== channel.id) return false;

    await this.stickyMessages.update(guildId, { channelId: '', messageId: '' });
    return true;
  }

  /** After a restart, put every enabled sticky message back at the bottom. */
  async refreshAll() {
    let count = 0;
    for (const guildId of this.stickyMessages.listGuildIds()) {
      const config = this.stickyMessages.get(guildId);
      if (!config.enabled || !config.channelId || !partHasContent(config.part)) continue;
      try {
        if (await this.refresh(guildId)) count += 1;
      } catch (error) {
        console.warn(`[sticky] Could not refresh the sticky message of ${guildId}:`, error.message);
      }
    }
    return count;
  }
}
