/**
 * The access model: module catalogue, stored rules and evaluateAccess.
 *
 * This is the only place that decides which dashboard areas a member receives.
 */

import { readAppState, writeAppState } from './database.js';
import { USER_ID_REQUIRED } from '../shared/messages.js';

/**
 * Dashboard permissions for one server.
 *
 * By default Fable keeps the old rule: everybody with Discord's "Manage
 * Server" may use the whole server dashboard. A server owner can switch to
 * explicit rules instead. A rule is a Discord role or a single Discord user
 * plus the dashboard areas that rule unlocks, so a supporter can receive just
 * the ticket area without any Discord permission.
 *
 * The server owner always keeps full access, so nobody can lock themselves out
 * of their own dashboard. Bot owners only receive the admin dashboard; they do
 * not automatically see every server's data.
 */

/** Every area that can be granted. The ids match the dashboard navigation. */
export const DASHBOARD_MODULES = Object.freeze([
  { id: 'settings', label: 'General Settings' },
  { id: 'welcome', label: 'Welcome' },
  { id: 'invites', label: 'Invites' },
  { id: 'join-roles', label: 'Join Roles' },
  { id: 'moderation', label: 'Moderation' },
  { id: 'security', label: 'Security' },
  { id: 'voice-channels', label: 'Voice Channels' },
  { id: 'dynamic-slow-mode', label: 'Auto Slowmode' },
  { id: 'auto-delete', label: 'Auto Delete' },
  { id: 'sticky-messages', label: 'Sticky Messages' },
  { id: 'team', label: 'Team' },
  { id: 'applications', label: 'Applications' },
  { id: 'monitoring', label: 'Monitoring' },
  { id: 'messages', label: 'Messages' },
  { id: 'publishing', label: 'Publishing' },
  { id: 'role-selection', label: 'Role Selection' },
  { id: 'actions', label: 'Buttons' },
  { id: 'canvas', label: 'Canvas' },
]);

export const MODULE_IDS = Object.freeze(DASHBOARD_MODULES.map((module) => module.id));

const MODULE_SET = new Set(MODULE_IDS);

/** A server stays readable; the cap only protects the settings payload. */
export const MAX_ACCESS_RULES = 50;

/** One rule can cover several roles that share the same dashboard areas. */
export const MAX_ROLES_PER_RULE = 25;

/** Bot owners added from the admin dashboard. Keep the list small. */
export const MAX_BOT_OWNERS = 25;

/** The bot message that keeps the team link inside one Discord channel. */
export const EMPTY_TEAM_CHANNEL = Object.freeze({
  enabled: false,
  channelId: null,
  messageId: null,
  autoRenew: false,
  joinBase: null,
});

export const EMPTY_ACCESS = Object.freeze({
  restricted: false,
  roles: [],
  users: [],
  teamLink: null,
  teamChannel: EMPTY_TEAM_CHANNEL,
});

/** Renew the link this long before it expires, so the posted link never dies. */
export const TEAM_LINK_RENEW_BEFORE_MS = 24 * 60 * 60 * 1000;

/** Team links are random, URL-safe tokens; the bot never stores a link itself. */
export const TEAM_LINK_TOKEN = /^[A-Za-z0-9_-]{16,64}$/;

/** A team link is valid for 30 days by default. */
export const DEFAULT_TEAM_LINK_DAYS = 30;

function isSnowflake(value) {
  return typeof value === 'string' && /^\d{5,25}$/.test(value);
}

/** Keeps only known module ids, in the same order as the dashboard. */
export function normalizeModules(input) {
  if (!Array.isArray(input)) return [];
  const chosen = new Set();
  for (const value of input) {
    const id = String(value ?? '')
      .trim()
      .toLowerCase();
    if (MODULE_SET.has(id)) chosen.add(id);
  }
  return MODULE_IDS.filter((id) => chosen.has(id));
}

function normalizeRules(input, idKey) {
  if (!Array.isArray(input)) return [];
  const rules = [];
  const seen = new Set();

  for (const item of input) {
    if (!item || typeof item !== 'object') continue;
    const id = String(item[idKey] ?? '').trim();
    if (!isSnowflake(id) || seen.has(id)) continue;
    seen.add(id);
    rules.push({ [idKey]: id, modules: normalizeModules(item.modules) });
    if (rules.length >= MAX_ACCESS_RULES) break;
  }

  return rules;
}

/**
 * Role rules group several roles that share the same areas. The old stored
 * shape with one roleId per rule is still read and becomes a one-role rule.
 */
function normalizeRoleRules(input) {
  if (!Array.isArray(input)) return [];
  const rules = [];
  const seen = new Set();

  for (const item of input) {
    if (!item || typeof item !== 'object') continue;
    const raw = Array.isArray(item.roleIds)
      ? item.roleIds
      : item.roleId !== undefined
        ? [item.roleId]
        : [];
    const roleIds = [];
    for (const value of raw) {
      const id = String(value ?? '').trim();
      if (!isSnowflake(id) || seen.has(id)) continue;
      seen.add(id);
      roleIds.push(id);
      if (roleIds.length >= MAX_ROLES_PER_RULE) break;
    }
    if (!roleIds.length) continue;
    rules.push({ roleIds, modules: normalizeModules(item.modules) });
    if (rules.length >= MAX_ACCESS_RULES) break;
  }

  return rules;
}

/** A team link is the shareable join link of one server. */
export function normalizeTeamLink(input, fallback = null) {
  const value = input && typeof input === 'object' ? input : null;
  if (!value) return fallback && typeof fallback === 'object' ? fallback : null;

  const token = String(value.token ?? '').trim();
  const createdAt = Number(value.createdAt);
  const expiresAt = Number(value.expiresAt);
  if (!TEAM_LINK_TOKEN.test(token) || !Number.isFinite(createdAt) || !Number.isFinite(expiresAt)) {
    return fallback && typeof fallback === 'object' ? fallback : null;
  }
  return { token, createdAt, expiresAt };
}

/** The Fable Connect address a team link is opened from. */
export function normalizeJoinBase(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    if (url.search || url.hash) return null;
    return url.toString().replace(/\/+$/, '');
  } catch {
    return null;
  }
}

/** Validates the channel message that carries the team link. */
export function normalizeTeamChannel(input, fallback = EMPTY_TEAM_CHANNEL) {
  const value = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const base = fallback && typeof fallback === 'object' ? fallback : EMPTY_TEAM_CHANNEL;
  const has = (key) => Object.prototype.hasOwnProperty.call(value, key);
  const channelId = String(value.channelId ?? '').trim();
  const messageId = String(value.messageId ?? '').trim();

  return {
    enabled: typeof value.enabled === 'boolean' ? value.enabled : Boolean(base.enabled),
    channelId: has('channelId')
      ? isSnowflake(channelId)
        ? channelId
        : null
      : (base.channelId ?? null),
    messageId: has('messageId')
      ? isSnowflake(messageId)
        ? messageId
        : null
      : (base.messageId ?? null),
    autoRenew: typeof value.autoRenew === 'boolean' ? value.autoRenew : Boolean(base.autoRenew),
    joinBase: has('joinBase')
      ? normalizeJoinBase(value.joinBase)
      : (base.joinBase ?? null),
  };
}

export function normalizeAccess(input, fallback = EMPTY_ACCESS) {
  const source = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const base = fallback && typeof fallback === 'object' ? fallback : EMPTY_ACCESS;
  return {
    restricted:
      typeof source.restricted === 'boolean' ? source.restricted : Boolean(base.restricted),
    roles: normalizeRoleRules(source.roles ?? base.roles),
    users: normalizeRules(source.users ?? base.users, 'userId'),
    teamLink: normalizeTeamLink(source.teamLink, base.teamLink ?? null),
    teamChannel: normalizeTeamChannel(source.teamChannel, base.teamChannel ?? EMPTY_TEAM_CHANNEL),
  };
}

/** True for an id from the dashboard module catalogue. */
export function isModuleId(value) {
  return MODULE_SET.has(String(value ?? '').trim().toLowerCase());
}

/** The modules a member receives from the role and user rules. */
export function ruleModules(access, { userId = '', roleIds = [] } = {}) {
  const value = normalizeAccess(access);
  const roles = new Set(Array.isArray(roleIds) ? roleIds.map(String) : []);
  const granted = new Set();

  for (const rule of value.roles) {
    if (!rule.roleIds.some((roleId) => roles.has(roleId))) continue;
    for (const id of rule.modules) granted.add(id);
  }
  for (const rule of value.users) {
    if (rule.userId !== String(userId ?? '')) continue;
    for (const id of rule.modules) granted.add(id);
  }

  return MODULE_IDS.filter((id) => granted.has(id));
}

/**
 * Decides what one member may do on one server.
 *
 * `source` tells the caller why a member is allowed:
 * - `owner`: the server owner, always everything
 * - `rule`: matched a dashboard role or user rule
 * - `manage-server`: no rules apply, so Discord's Manage Server decides
 * - `none`: no access
 */
export function evaluateAccess({
  access,
  userId = '',
  roleIds = [],
  isGuildOwner = false,
} = {}) {
  // Only the owner of that Discord server is unconditional. A bot owner keeps
  // admin-dashboard access, but does not gain every customer's server data.
  if (isGuildOwner) {
    return { allowed: true, modules: [...MODULE_IDS], source: 'owner' };
  }

  const value = normalizeAccess(access);
  const modules = ruleModules(value, { userId, roleIds });
  if (modules.length) {
    return { allowed: true, modules, source: 'rule' };
  }

  if (!value.restricted) {
    return { allowed: false, modules: [], source: 'manage-server' };
  }

  return { allowed: false, modules: [], source: 'none' };
}

/**
 * Discord user IDs that may open the admin dashboard from the admin panel.
 * The application owner and BOT_OWNER_ID stay authoritative and are not
 * stored here, so a co-owner can never remove the real owner.
 */
export class BotOwnerStore {
  constructor(db) {
    this.db = db;
    /** @type {string[]} */
    this.ids = [];
  }

  async load() {
    try {
      const stored = readAppState(this.db, 'bot-owners');
      const ids = Array.isArray(stored?.ids) ? stored.ids : [];
      this.ids = [...new Set(ids.map(String).filter(isSnowflake))].slice(0, MAX_BOT_OWNERS);
    } catch (error) {
      console.warn('[dashboard-access] Could not load the bot owners:', error.message);
    }
    return this;
  }

  list() {
    return [...this.ids];
  }

  /** Adds one owner and returns the new list. Repeating the call is harmless. */
  add(userId) {
    const id = String(userId ?? '').trim();
    if (!isSnowflake(id)) {
      throw new Error(USER_ID_REQUIRED);
    }
    if (!this.ids.includes(id)) {
      if (this.ids.length >= MAX_BOT_OWNERS) {
        throw new Error(`A bot can have at most ${MAX_BOT_OWNERS} extra owners.`);
      }
      this.ids.push(id);
      this.write();
    }
    return this.list();
  }

  remove(userId) {
    const id = String(userId ?? '').trim();
    const next = this.ids.filter((entry) => entry !== id);
    if (next.length !== this.ids.length) {
      this.ids = next;
      this.write();
    }
    return this.list();
  }

  write() {
    try {
      writeAppState(this.db, 'bot-owners', { ids: this.ids });
    } catch (error) {
      console.warn('[dashboard-access] Could not save the bot owners:', error.message);
    }
  }
}
