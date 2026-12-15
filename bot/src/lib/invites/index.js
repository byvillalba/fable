import { writeAppState } from '../core/database.js';
import { cleanButtons, cleanEmbed, cleanSelect, messagePartChanged } from '../welcome/index.js';
import { INVITE_LOG_CHANNEL_REQUIRED, SERVER_REQUIRED } from '../shared/messages.js';
import {
  inviteMessageNeedsAtLeastOneComponent,
  inviteMessageNeedsTextOrAnEmbed,
} from './messages.js';

/** Maximum length of a channel message on Discord. */
const MAX_MESSAGE_LENGTH = 2000;

/** Retention choices offered by the dashboard. */
export const INVITE_RETENTION_DAYS = Object.freeze([7, 30, 90, 180, 365]);

/** Leaderboard ranges. `off` hides it; `all` uses every stored day. */
export const INVITE_LEADERBOARD_PERIODS = Object.freeze([
  'off',
  'all',
  'day',
  'week',
  'month',
  'half-year',
  'year',
]);

export const DEFAULT_INVITES = Object.freeze({
  enabled: false,
  guildId: '',
  channelId: '',
  mode: null,
  message: '',
  embed: null,
  buttons: [],
  select: null,
  nodes: [],
  trackingEnabled: false,
  retentionDays: 30,
  leaderboardPeriod: 'off',
  updatedAt: null,
});

/** The message part after it has been deleted; the log channel stays. */
export const EMPTY_INVITES_MESSAGE = Object.freeze({
  mode: null,
  message: '',
  embed: null,
  buttons: [],
  select: null,
  nodes: [],
  updatedAt: null,
});

/**
 * Replaces the supported placeholders with values from the member and invite.
 * `inviteCount` is the inviter's total after this join was counted.
 */
export function renderInvite(template, member, invite, inviteCount = 0) {
  if (typeof template !== 'string') return '';

  const inviter = invite?.inviter ?? null;
  const values = {
    user: `<@${member.id}>`,
    username: member.user.username,
    inviter: inviter ? `<@${inviter.id}>` : 'Unknown',
    inviterName: inviter ? inviter.globalName || inviter.username : 'Unknown',
    inviteCount: Number(inviteCount ?? 0).toLocaleString('en-US'),
    server: member.guild.name,
    memberCount: Number(member.guild.memberCount ?? 0).toLocaleString('en-US'),
    inviteCode: invite?.code || '',
  };

  return template.replace(
    /\{(user|username|inviter|inviterName|inviteCount|server|memberCount|inviteCode)\}/g,
    (placeholder, key) => values[key] ?? key,
  );
}

/** Fills the placeholders in an embed so the log entry names member and inviter. */
export function renderInviteEmbed(embed, member, invite, inviteCount = 0) {
  if (!embed) return null;
  return {
    ...embed,
    title: renderInvite(embed.title, member, invite, inviteCount),
    description: renderInvite(embed.description, member, invite, inviteCount),
  };
}

/** Fills the placeholders in the text of Components V2 nodes. */
export function renderInviteNodes(nodes, member, invite, inviteCount = 0) {
  const walk = (node) => {
    if ((node.type === 'content' || node.type === 'thumbnail') && typeof node.content === 'string') {
      node.content = renderInvite(node.content, member, invite, inviteCount);
    }
    if (Array.isArray(node.items)) node.items.forEach(walk);
  };

  return (nodes || []).map((node) => {
    const copy = structuredClone(node);
    walk(copy);
    return copy;
  });
}

function normalize(input, fallback = DEFAULT_INVITES, { allowEmpty = false } = {}) {
  const enabled = typeof input?.enabled === 'boolean' ? input.enabled : Boolean(fallback.enabled);
  const trackingEnabled =
    typeof input?.trackingEnabled === 'boolean'
      ? input.trackingEnabled
      : Boolean(fallback.trackingEnabled);
  const retentionDays = INVITE_RETENTION_DAYS.includes(Number(input?.retentionDays))
    ? Number(input.retentionDays)
    : INVITE_RETENTION_DAYS.includes(Number(fallback.retentionDays))
      ? Number(fallback.retentionDays)
      : 30;
  const leaderboardPeriod = !trackingEnabled
    ? 'off'
    : INVITE_LEADERBOARD_PERIODS.includes(input?.leaderboardPeriod)
      ? input.leaderboardPeriod
      : INVITE_LEADERBOARD_PERIODS.includes(fallback.leaderboardPeriod)
        ? fallback.leaderboardPeriod
        : 'off';
  const guildId = typeof input?.guildId === 'string' ? input.guildId.trim() : fallback.guildId;
  const channelId =
    typeof input?.channelId === 'string' ? input.channelId.trim() : fallback.channelId;
  const rawMessage = input?.message === undefined ? fallback.message : input.message;
  const message = typeof rawMessage === 'string' ? rawMessage.trim() : '';
  const embed = input?.embed === undefined ? cleanEmbed(fallback.embed) : cleanEmbed(input.embed);
  const nodes = Array.isArray(input?.nodes)
    ? input.nodes
    : Array.isArray(fallback.nodes)
      ? fallback.nodes
      : [];

  const mode =
    input?.mode === 'components' || input?.mode === 'embed'
      ? input.mode
      : nodes.length
        ? 'components'
        : message || embed
          ? 'embed'
          : null;

  if (!allowEmpty) {
    if (mode === 'components' && !nodes.length) {
      throw new Error(inviteMessageNeedsAtLeastOneComponent);
    }
    if (mode !== 'components' && !message && !embed) {
      throw new Error(inviteMessageNeedsTextOrAnEmbed);
    }
    if (mode !== 'components' && message.length > MAX_MESSAGE_LENGTH) {
      throw new Error(`The invite message must be at most ${MAX_MESSAGE_LENGTH} characters long.`);
    }
    if (enabled && !channelId) {
      throw new Error(INVITE_LOG_CHANNEL_REQUIRED);
    }
  }

  const componentsMode = mode === 'components';
  const embedMode = mode === 'embed';
  const updatedAt =
    input?.updatedAt === null
      ? null
      : typeof input?.updatedAt === 'string'
        ? input.updatedAt
        : typeof fallback?.updatedAt === 'string'
          ? fallback.updatedAt
          : null;

  return {
    enabled,
    guildId: guildId.slice(0, 32),
    channelId: channelId.slice(0, 32),
    mode,
    message: embedMode ? message : '',
    embed: embedMode ? embed : null,
    buttons: embedMode ? cleanButtons(input?.buttons, fallback.buttons) : [],
    select: embedMode ? cleanSelect(input?.select, fallback.select) : null,
    nodes: componentsMode ? nodes : [],
    trackingEnabled,
    retentionDays,
    leaderboardPeriod,
    updatedAt,
  };
}

/**
 * Stores the invite logging configuration of every server and renders the log
 * message for a new member.
 */
export class InviteStore {
  constructor(db) {
    this.db = db;
    /** @type {Map<string, object>} */
    this.guilds = new Map();
  }

  async load() {
    try {
      const rows = this.db
        .prepare("SELECT key, value FROM app_state WHERE key = 'invites' OR key LIKE 'invites:%'")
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
          row.key === 'invites' ? String(stored?.guildId ?? '') : row.key.slice('invites:'.length);
        if (!guildId) continue;
        try {
          // A saved row can legitimately have no message yet (channel set first).
          this.guilds.set(guildId, normalize({ ...stored, guildId }, DEFAULT_INVITES, { allowEmpty: true }));
        } catch (error) {
          console.warn(`[invites] Skipped the saved settings of ${guildId}:`, error.message);
        }
      }
    } catch (error) {
      console.warn('[invites] Could not load the invite settings:', error.message);
    }
    return this;
  }

  /** The invite logging configuration of one server. */
  get(guildId) {
    const id = String(guildId ?? '');
    return this.guilds.get(id) ?? { ...DEFAULT_INVITES, guildId: id };
  }

  /** Whether the server has an invite log message to send. */
  hasMessage(guildId) {
    const state = this.get(guildId);
    if (state.mode === 'components') return state.nodes.length > 0;
    return Boolean(state.message || state.embed);
  }

  async update(guildId, input, { allowEmpty = false } = {}) {
    const id = String(guildId ?? '');
    if (!id) throw new Error(SERVER_REQUIRED);
    const current = this.get(id);
    const next = normalize({ ...input, guildId: id }, current, { allowEmpty });
    if (messagePartChanged(next, current)) next.updatedAt = new Date().toISOString();
    this.guilds.set(id, next);
    this.write(id, next);
    return next;
  }

  /** Removes the message but keeps the log channel and the enabled flag off. */
  async clearMessage(guildId) {
    const id = String(guildId ?? '');
    const current = this.get(id);
    const next = normalize(
      { ...EMPTY_INVITES_MESSAGE, guildId: id, channelId: current.channelId, enabled: false },
      current,
      { allowEmpty: true },
    );
    this.guilds.set(id, next);
    this.write(id, next);
    return next;
  }

  async clear(guildId) {
    const id = String(guildId ?? '');
    const next = { ...DEFAULT_INVITES, guildId: id };
    this.guilds.set(id, next);
    this.write(id, next);
    return next;
  }

  write(id, value) {
    try {
      writeAppState(this.db, `invites:${id}`, value);
    } catch (error) {
      console.warn('[invites] Could not save the invite settings:', error.message);
    }
  }

  /** Drops the settings of a server after the retention period. */
  async removeForGuild(guildId) {
    const id = String(guildId ?? '');
    this.guilds.delete(id);
    this.db.prepare('DELETE FROM app_state WHERE key = ?').run(`invites:${id}`);
  }

  listGuildIds() {
    return [...this.guilds.keys()];
  }

  render(guildId, member, invite, inviteCount = 0) {
    return renderInvite(this.get(guildId).message, member, invite, inviteCount).slice(
      0,
      MAX_MESSAGE_LENGTH,
    );
  }
}

const PERIOD_DAYS = Object.freeze({
  day: 1,
  week: 7,
  month: 30,
  'half-year': 182,
  year: 365,
});

/** UTC day bucket used to keep the stored counters small. */
function dayKey(date = new Date()) {
  return date.toISOString().slice(0, 10);
}

/** First day that still belongs to the selected leaderboard range. */
function periodStart(period, now = new Date()) {
  if (period === 'all') return '';
  const days = PERIOD_DAYS[period];
  if (!days) return '';
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  start.setUTCDate(start.getUTCDate() - (days - 1));
  return dayKey(start);
}

/** First day that is old enough to be removed by the retention setting. */
function retentionCutoff(days, now = new Date()) {
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  start.setUTCDate(start.getUTCDate() - (Math.max(1, days) - 1));
  return dayKey(start);
}

/**
 * Stores one small counter per inviter and UTC day, plus one row per member who
 * was counted. The day buckets support every leaderboard range; the member rows
 * make sure a member counts once, however often they rejoin.
 */
export class InviteStatsStore {
  constructor(db) {
    this.db = db;
  }

  /**
   * Adds one attributed join to the inviter's day bucket. A member is counted
   * once: Discord raises the invite use count on every join, so a member who
   * leaves and joins again would otherwise count again.
   *
   * Returns 1 when the join was counted and 0 when the member was already known.
   */
  record(guildId, inviter, member, at = new Date()) {
    const id = String(guildId ?? '');
    const inviterId = String(inviter?.id ?? '');
    const memberId = String(member?.id ?? '');
    if (!id || !inviterId || !memberId) return 0;

    // The first join of a member is the one that counts; later joins do nothing.
    const first = this.db
      .prepare(
        `INSERT INTO invite_members (guild_id, member_id, inviter_id, joined_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT (guild_id, member_id) DO NOTHING`,
      )
      .run(id, memberId, inviterId, new Date(at).toISOString());
    if (!Number(first.changes ?? 0)) return 0;
    const name = String(inviter?.globalName || inviter?.username || inviterId).slice(0, 100);
    const result = this.db
      .prepare(
        `INSERT INTO invite_counts (guild_id, inviter_id, inviter_name, day, invites)
         VALUES (?, ?, ?, ?, 1)
         ON CONFLICT (guild_id, inviter_id, day) DO UPDATE SET
           invites = invites + 1,
           inviter_name = excluded.inviter_name`,
      )
      .run(id, inviterId, name, dayKey(at));
    return Number(result.changes ?? 0);
  }

  /** Total counted invites of one inviter, over every stored day. */
  totalFor(guildId, inviterId) {
    const row = this.db
      .prepare(
        `SELECT COALESCE(SUM(invites), 0) AS invites
         FROM invite_counts WHERE guild_id = ? AND inviter_id = ?`,
      )
      .get(String(guildId ?? ''), String(inviterId ?? ''));
    return Number(row?.invites) || 0;
  }

  /** The member who joined last through this inviter, or null. */
  lastInvitedBy(guildId, inviterId) {
    const row = this.db
      .prepare(
        `SELECT member_id, joined_at FROM invite_members
         WHERE guild_id = ? AND inviter_id = ?
         ORDER BY joined_at DESC LIMIT 1`,
      )
      .get(String(guildId ?? ''), String(inviterId ?? ''));
    if (!row) return null;
    return { memberId: String(row.member_id), joinedAt: String(row.joined_at ?? '') };
  }

  /** Aggregate the current top inviters for one range. */
  leaderboard(guildId, period = 'all', limit = 10) {
    const id = String(guildId ?? '');
    if (!id || !INVITE_LEADERBOARD_PERIODS.includes(period) || period === 'off') return [];
    const size = Math.min(50, Math.max(1, Number(limit) || 10));
    const start = periodStart(period);
    const rows = start
      ? this.db
          .prepare(
            `SELECT inviter_id, MAX(inviter_name) AS inviter_name, SUM(invites) AS invites
             FROM invite_counts
             WHERE guild_id = ? AND day >= ?
             GROUP BY inviter_id
             ORDER BY invites DESC, inviter_name COLLATE NOCASE ASC
             LIMIT ?`,
          )
          .all(id, start, size)
      : this.db
          .prepare(
            `SELECT inviter_id, MAX(inviter_name) AS inviter_name, SUM(invites) AS invites
             FROM invite_counts
             WHERE guild_id = ?
             GROUP BY inviter_id
             ORDER BY invites DESC, inviter_name COLLATE NOCASE ASC
             LIMIT ?`,
          )
          .all(id, size);

    return rows.map((row) => ({
      userId: row.inviter_id,
      name: row.inviter_name || row.inviter_id,
      invites: Number(row.invites) || 0,
    }));
  }

  /**
   * Removes day buckets outside the configured retention window. The member
   * rows stay: they are the memory that keeps a rejoin from counting again.
   */
  prune(guildId, retentionDays) {
    const id = String(guildId ?? '');
    if (!id) return 0;
    const days = INVITE_RETENTION_DAYS.includes(Number(retentionDays))
      ? Number(retentionDays)
      : 30;
    const result = this.db
      .prepare('DELETE FROM invite_counts WHERE guild_id = ? AND day < ?')
      .run(id, retentionCutoff(days));
    return Number(result.changes ?? 0);
  }

  /** Total counted invites still stored for a server. */
  count(guildId) {
    const row = this.db
      .prepare(
        'SELECT COALESCE(SUM(invites), 0) AS invites FROM invite_counts WHERE guild_id = ?',
      )
      .get(String(guildId ?? ''));
    return Number(row?.invites) || 0;
  }

  /**
   * Deletes every stored invite counter of a server, including the rows that
   * remember which members were counted, so counting starts fresh.
   */
  clear(guildId) {
    const id = String(guildId ?? '');
    const result = this.db
      .prepare('DELETE FROM invite_counts WHERE guild_id = ?')
      .run(id);
    this.db.prepare('DELETE FROM invite_members WHERE guild_id = ?').run(id);
    return Number(result.changes ?? 0);
  }

  removeForGuild(guildId) {
    return this.clear(guildId);
  }

  listGuildIds() {
    // A server can keep only member rows after its counters were pruned; the
    // retention cleanup must still find and delete them.
    return this.db
      .prepare('SELECT guild_id FROM invite_counts UNION SELECT guild_id FROM invite_members')
      .all()
      .map((row) => String(row.guild_id));
  }
}

/**
 * Tracks invite use counts so a member join can be attributed to the invite
 * that was used. Discord does not include the invite in GuildMemberAdd.
 */
export class InviteTracker {
  constructor() {
    /** @type {Map<string, Map<string, number>>} */
    this.cache = new Map();
    /** @type {Map<string, Promise<void>>} */
    this.queues = new Map();
  }

  /** Reads the current invite use counts for a guild. */
  async refresh(guild) {
    if (!guild) return null;

    try {
      const invites = await guild.invites.fetch();
      const uses = new Map();

      for (const invite of invites.values()) {
        uses.set(invite.code, invite.uses ?? 0);
      }

      this.cache.set(guild.id, uses);
      return uses;
    } catch (error) {
      console.warn(`[invites] Could not read the invites of ${guild.name}: ${error.message}`);
      return null;
    }
  }

  /** Keeps the cache current when an invite is created. */
  created(invite) {
    const guild = invite.guild;
    if (!guild) return;

    const cached = this.cache.get(guild.id);
    if (cached) {
      cached.set(invite.code, invite.uses ?? 0);
    } else {
      // Prime instead of caching only the new invite; otherwise the first join
      // could be attributed to it even when an older invite was used.
      this.refresh(guild);
    }
  }

  /** Keeps the cache current when an invite is deleted. */
  deleted(invite) {
    this.cache.get(invite.guild?.id)?.delete(invite.code);
  }

  /**
   * Finds the invite whose use count increased, then updates the cache.
   * Returns null when the cache was not primed, so a restart cannot produce a
   * false attribution.
   */
  async resolve(guild) {
    if (!guild) return null;

    const previous = this.cache.get(guild.id);
    const hadCache = previous !== undefined;
    let invites;

    try {
      invites = await guild.invites.fetch();
    } catch (error) {
      console.warn(`[invites] Could not read the invites of ${guild.name}: ${error.message}`);
      return null;
    }

    const current = new Map();
    let best = null;

    for (const invite of invites.values()) {
      const uses = invite.uses ?? 0;
      current.set(invite.code, uses);

      if (!hadCache) continue;

      const before = previous.get(invite.code);
      if (before === undefined || uses <= before) continue;

      const delta = uses - before;
      if (!best || delta > best.delta) {
        best = { invite, delta };
      }
    }

    this.cache.set(guild.id, current);
    return best?.invite ?? null;
  }

  /** Resolves joins for the same guild one after another. */
  async resolveSerialized(guild) {
    if (!guild) return null;

    const previous = this.queues.get(guild.id) ?? Promise.resolve();
    const next = previous.then(
      () => this.resolve(guild),
      () => this.resolve(guild),
    );

    this.queues.set(
      guild.id,
      next.then(
        () => {},
        () => {},
      ),
    );

    return next;
  }
}
