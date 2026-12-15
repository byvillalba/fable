import { writeAppState } from '../core/database.js';
import { EMPTY_ACCESS, normalizeAccess } from '../core/dashboardAccess.js';
import { DEFAULT_DATETIME, normalizeDateTime } from '../shared/dateFormat.js';
import { SERVER_REQUIRED } from '../shared/messages.js';
import { DEFAULT_MENTION_REACTION, normalizeMentionReaction } from '../mentionReaction/index.js';

/** How many roles may use the /setup command. */
export const MAX_SETUP_ROLES = 10;

/** A Discord role or user id: 5 to 25 digits. */
const SNOWFLAKE = /^\d{5,25}$/;

export const DEFAULT_SETTINGS = Object.freeze({
  guildId: '',
  confirmBeforeSend: false,
  modules: Object.freeze({ team: true, content: true }),
  access: EMPTY_ACCESS,
  setup: Object.freeze({ enabled: true, roleIds: Object.freeze([]) }),
  datetime: DEFAULT_DATETIME,
  mentionReaction: DEFAULT_MENTION_REACTION,
});

/**
 * The /setup command settings: whether the command answers at all, and which
 * roles may use it. An empty role list means "Manage Server only", which is the
 * rule the command itself applies.
 */
export function normalizeSetup(input, fallback = DEFAULT_SETTINGS.setup) {
  const base = fallback ?? DEFAULT_SETTINGS.setup;
  const source = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const roleIds = Array.isArray(source.roleIds)
    ? [
        ...new Set(
          source.roleIds.map((value) => String(value ?? '').trim()).filter((value) => SNOWFLAKE.test(value)),
        ),
      ].slice(0, MAX_SETUP_ROLES)
    : [...base.roleIds];

  return {
    enabled: typeof source.enabled === 'boolean' ? source.enabled : base.enabled !== false,
    roleIds,
  };
}

function normalizeModules(input, fallback = DEFAULT_SETTINGS.modules) {
  return {
    team: typeof input?.team === 'boolean' ? input.team : fallback.team !== false,
    content: typeof input?.content === 'boolean' ? input.content : fallback.content !== false,
  };
}

function normalize(input, fallback = DEFAULT_SETTINGS) {
  const guildId = typeof input?.guildId === 'string' ? input.guildId.trim() : fallback.guildId;
  const confirmBeforeSend =
    typeof input?.confirmBeforeSend === 'boolean'
      ? input.confirmBeforeSend
      : Boolean(fallback.confirmBeforeSend);

  return {
    guildId: guildId.slice(0, 32),
    confirmBeforeSend,
    modules: normalizeModules(input?.modules, fallback.modules),
    access: normalizeAccess(input?.access, fallback.access),
    setup: normalizeSetup(input?.setup, fallback.setup),
    datetime: normalizeDateTime(input?.datetime, fallback.datetime),
    mentionReaction: normalizeMentionReaction(input?.mentionReaction, fallback.mentionReaction),
  };
}

/**
 * Stores the general settings of every server: whether sending a message
 * requires a confirmation preview first and which dashboard modules are
 * switched on (Team features and the content tools).
 */
export class SettingsStore {
  constructor(db) {
    this.db = db;
    /** @type {Map<string, object>} */
    this.guilds = new Map();
  }

  async load() {
    try {
      const rows = this.db
        .prepare("SELECT key, value FROM app_state WHERE key = 'settings' OR key LIKE 'settings:%'")
        .all();
      this.guilds = new Map();

      for (const row of rows) {
        let stored;
        try {
          stored = JSON.parse(row.value);
        } catch {
          continue;
        }
        // The old key stored one configuration with its server id inside.
        const guildId =
          row.key === 'settings' ? String(stored?.guildId ?? '') : row.key.slice('settings:'.length);
        if (!guildId) continue;
        this.guilds.set(guildId, normalize({ ...stored, guildId }));
      }
    } catch (error) {
      console.warn('[settings] Could not load the settings:', error.message);
    }
    return this;
  }

  /** The general settings of one server. */
  get(guildId) {
    const id = String(guildId ?? '');
    const stored = this.guilds.get(id);
    return stored ?? { ...DEFAULT_SETTINGS, guildId: id, setup: normalizeSetup(null) };
  }

  async update(guildId, input) {
    const id = String(guildId ?? '');
    if (!id) throw new Error(SERVER_REQUIRED);
    const next = normalize({ ...input, guildId: id }, this.get(id));
    this.guilds.set(id, next);
    this.write(id, next);
    return next;
  }

  /** Resets the settings of a server after the retention period. */
  async removeForGuild(guildId) {
    const id = String(guildId ?? '');
    this.guilds.delete(id);
    this.db.prepare('DELETE FROM app_state WHERE key = ?').run(`settings:${id}`);
  }

  write(id, value) {
    try {
      writeAppState(this.db, `settings:${id}`, value);
    } catch (error) {
      console.warn('[settings] Could not save the settings:', error.message);
    }
  }

  listGuildIds() {
    return [...this.guilds.keys()];
  }
}
