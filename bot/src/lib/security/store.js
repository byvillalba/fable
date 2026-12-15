import { normalize, normalizeSecurityAction, normalizeSecurityChecks } from './checks.js';
import { DEFAULT_SECURITY, MAX_ID_LENGTH } from './constants.js';
import { SERVER_REQUIRED } from '../shared/messages.js';

/** Settings and counters for the security features of one server. */
export class SecurityStore {
  constructor(db) {
    this.db = db;
    /** @type {Map<string, object>} */
    this.guilds = new Map();
  }

  async load() {
    try {
      const rows = this.db
        .prepare(
          `SELECT guild_id, enabled, candy_enabled, candy_channel_id, candy_log_channel_id,
                  candy_message_id, spam_action, check_new_account, check_first_images,
                  check_duplicates, softban_count, updated_at
           FROM guild_security`,
        )
        .all();
      this.guilds = new Map(
        rows.map((row) => [
          row.guild_id,
          normalize({
            guildId: row.guild_id,
            enabled: row.enabled !== 0,
            candyEnabled: row.candy_enabled !== 0,
            candyChannelId: row.candy_channel_id,
            candyLogChannelId: row.candy_log_channel_id ?? '',
            candyMessageId: row.candy_message_id,
            spamAction: row.spam_action,
            checks: {
              newAccount: row.check_new_account !== 0,
              firstMessageImages: row.check_first_images !== 0,
              duplicateMessages: row.check_duplicates !== 0,
            },
            softbanCount: row.softban_count,
            updatedAt: row.updated_at,
          }),
        ]),
      );
    } catch (error) {
      console.warn('[security] Could not load the security settings:', error.message);
    }
    return this;
  }

  get(guildId) {
    const id = String(guildId ?? '');
    const stored = this.guilds.get(id);
    return stored ? { ...stored } : { ...DEFAULT_SECURITY, guildId: id };
  }

  async update(guildId, input) {
    const id = String(guildId ?? '').slice(0, MAX_ID_LENGTH);
    if (!id) throw new Error(SERVER_REQUIRED);

    const current = this.get(id);
    const candyChannelId =
      input.candyChannelId === undefined
        ? current.candyChannelId
        : String(input.candyChannelId ?? '').slice(0, MAX_ID_LENGTH);
    const next = normalize({
      guildId: id,
      enabled: input.enabled === undefined ? current.enabled : Boolean(input.enabled),
      candyEnabled:
        input.candyEnabled === undefined ? current.candyEnabled : Boolean(input.candyEnabled),
      candyChannelId,
      candyLogChannelId:
        input.candyLogChannelId === undefined
          ? current.candyLogChannelId
          : String(input.candyLogChannelId ?? '').slice(0, MAX_ID_LENGTH),
      // A different channel needs a new panel; the old one is deleted first.
      candyMessageId:
        candyChannelId === current.candyChannelId ? current.candyMessageId : '',
      spamAction:
        input.spamAction === undefined
          ? current.spamAction
          : normalizeSecurityAction(input.spamAction),
      checks:
        input.checks === undefined
          ? current.checks
          : normalizeSecurityChecks(input.checks),
      softbanCount: current.softbanCount,
      updatedAt: new Date().toISOString(),
    });
    this.write(next);
    return { ...next };
  }

  /** Stores the panel message id after Fable posted or moved the panel. */
  setCandyMessageId(guildId, messageId) {
    const current = this.get(guildId);
    const next = normalize({
      ...current,
      candyMessageId: String(messageId ?? '').slice(0, MAX_ID_LENGTH),
      updatedAt: new Date().toISOString(),
    });
    this.write(next);
    return { ...next };
  }

  /** Counts one finished softban and returns the updated state. */
  recordSoftban(guildId) {
    const current = this.get(guildId);
    const next = normalize({
      ...current,
      softbanCount: current.softbanCount + 1,
      updatedAt: new Date().toISOString(),
    });
    this.write(next);
    return { ...next };
  }

  write(state) {
    try {
      this.db
        .prepare(
          `INSERT INTO guild_security (
             guild_id, enabled, candy_enabled, candy_channel_id, candy_log_channel_id,
             candy_message_id, spam_action, check_new_account, check_first_images,
             check_duplicates, softban_count, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (guild_id) DO UPDATE SET
             enabled = excluded.enabled,
             candy_enabled = excluded.candy_enabled,
             candy_channel_id = excluded.candy_channel_id,
             candy_log_channel_id = excluded.candy_log_channel_id,
             candy_message_id = excluded.candy_message_id,
             spam_action = excluded.spam_action,
             check_new_account = excluded.check_new_account,
             check_first_images = excluded.check_first_images,
             check_duplicates = excluded.check_duplicates,
             softban_count = excluded.softban_count,
             updated_at = excluded.updated_at`,
        )
        .run(
          state.guildId,
          state.enabled ? 1 : 0,
          state.candyEnabled ? 1 : 0,
          state.candyChannelId,
          state.candyLogChannelId,
          state.candyMessageId,
          state.spamAction,
          state.checks.newAccount ? 1 : 0,
          state.checks.firstMessageImages ? 1 : 0,
          state.checks.duplicateMessages ? 1 : 0,
          state.softbanCount,
          state.updatedAt,
        );
      this.guilds.set(state.guildId, state);
    } catch (error) {
      console.warn('[security] Could not save the security settings:', error.message);
    }
  }

  async removeForGuild(guildId) {
    const id = String(guildId ?? '');
    this.db.prepare('DELETE FROM guild_security WHERE guild_id = ?').run(id);
    this.guilds.delete(id);
  }

  listGuildIds() {
    return [...this.guilds.keys()];
  }
}
