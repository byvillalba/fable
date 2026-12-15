import { randomUUID } from 'node:crypto';
import { transaction } from '../core/database.js';
import { parseJson } from '../shared/text.js';
import { COLOR_HEX } from '../shared/colors.js';
import {
  actionNameMustNotBeEmpty,
  applicationActionNeedsAServer,
  channelActionNeedsAChannel,
  linkActionNeedsAValidHttpS,
  messageActionNeedsAnActionMessage,
  roleResetActionNeedsARoleMenu,
  roleResetActionNeedsAServer,
  rolesActionNeedsAServer,
  rolesActionNeedsAtLeastOneRole,
} from './messages.js';

const MAX_NAME_LENGTH = 60;
const MAX_ACTIONS = 100;
const TYPES = ['message', 'channel', 'dm', 'edit', 'roles', 'link', 'application', 'role-reset'];
const ROLE_MODES = ['toggle', 'add', 'remove'];
const MAX_ROLES = 10;

function readText(value, max) {
  return String(value ?? '').slice(0, max);
}

function cleanEmbed(input) {
  if (!input || typeof input !== 'object') return null;

  const color = readText(input.color, 7);
  const embed = {
    title: readText(input.title, 256),
    description: readText(input.description, 4096),
    color: /^#[0-9a-f]{6}$/i.test(color) ? color : COLOR_HEX.fallback,
    imageUrl: readText(input.imageUrl, 2048),
    timestamp: Boolean(input.timestamp),
  };

  const empty = !embed.title && !embed.description && !embed.imageUrl;
  return empty ? null : embed;
}

function normalize(input) {
  const name = readText(input?.name, MAX_NAME_LENGTH).trim();
  if (!name) throw new Error(actionNameMustNotBeEmpty);

  const type = TYPES.includes(input?.type) ? input.type : 'message';

  if (type === 'application') {
    const guildId = readText(input?.guildId, 32).trim();
    if (!guildId) {
      throw new Error(applicationActionNeedsAServer);
    }
    return {
      name,
      type,
      url: '',
      channelId: '',
      guildId,
      mode: '',
      roles: [],
      roleMenuId: '',
      messageId: '',
      message: null,
    };
  }

  if (type === 'role-reset') {
    const guildId = readText(input?.guildId, 32).trim();
    const roleMenuId = readText(input?.roleMenuId, 64).trim();
    if (!guildId) {
      throw new Error(roleResetActionNeedsAServer);
    }
    if (!roleMenuId) {
      throw new Error(roleResetActionNeedsARoleMenu);
    }
    return {
      name,
      type,
      url: '',
      channelId: '',
      guildId,
      mode: '',
      roles: [],
      roleMenuId,
      messageId: '',
      message: null,
    };
  }

  if (type === 'link') {
    const url = readText(input?.url, 512).trim();
    if (!/^https?:\/\/\S+$/i.test(url)) {
      throw new Error(linkActionNeedsAValidHttpS);
    }
    return {
      name,
      type,
      url,
      channelId: '',
      guildId: readText(input?.guildId, 32).trim(),
      mode: '',
      roles: [],
      roleMenuId: '',
      messageId: '',
      message: null,
    };
  }

  if (type === 'roles') {
    const guildId = readText(input?.guildId, 32).trim();
    const mode = ROLE_MODES.includes(input?.mode) ? input.mode : 'toggle';
    const roles = (Array.isArray(input?.roles) ? input.roles : [])
      .map((roleId) => readText(roleId, 32).trim())
      .filter(Boolean)
      .slice(0, MAX_ROLES);

    if (!guildId) {
      throw new Error(rolesActionNeedsAServer);
    }
    if (!roles.length) {
      throw new Error(rolesActionNeedsAtLeastOneRole);
    }

    return {
      name,
      type,
      url: '',
      channelId: '',
      guildId,
      mode,
      roles,
      roleMenuId: '',
      messageId: '',
      message: null,
    };
  }

  const messageId = readText(input?.messageId, 64).trim();
  const content = readText(input?.message?.content, 2000);
  const embed = cleanEmbed(input?.message?.embed);
  if (!messageId && !content.trim() && !embed) {
    throw new Error(messageActionNeedsAnActionMessage);
  }
  const message = messageId ? null : { content, embed };

  if (type === 'channel') {
    const channelId = readText(input?.channelId, 32).trim();
    if (!channelId) {
      throw new Error(channelActionNeedsAChannel);
    }
    return {
      name,
      type,
      url: '',
      channelId,
      guildId: readText(input?.guildId, 32).trim(),
      mode: '',
      roles: [],
      roleMenuId: '',
      messageId,
      message,
    };
  }

  return {
    name,
    type,
    url: '',
    channelId: '',
    guildId: readText(input?.guildId, 32).trim(),
    mode: '',
    roles: [],
    roleMenuId: '',
    messageId,
    message,
  };
}

function fromRow(row) {
  return {
    id: String(row.id),
    name: String(row.name),
    type: row.type,
    url: String(row.url ?? ''),
    channelId: String(row.channel_id ?? ''),
    guildId: String(row.guild_id ?? ''),
    mode: ROLE_MODES.includes(row.mode) ? row.mode : '',
    roles: parseJson(row.roles_json, []).map(String),
    roleMenuId: String(row.role_menu_id ?? ''),
    messageId: String(row.message_id ?? ''),
    message: parseJson(row.message_json, null),
    lastSentAt: String(row.last_sent_at ?? '') || null,
  };
}

/** Stores the actions a button or dropdown option can run in SQLite. */
export class ActionStore {
  constructor(db) {
    this.db = db;
    this.actions = [];
  }

  async load() {
    try {
      const rows = this.db
        .prepare('SELECT * FROM actions ORDER BY position, rowid')
        .all();
      this.actions = rows
        .filter((row) => row?.id && row?.name && TYPES.includes(row?.type))
        .map(fromRow);
    } catch (error) {
      console.warn('[actions] Could not load the actions:', error.message);
    }
    return this.actions;
  }

  list(guildId) {
    const id = String(guildId ?? '');
    if (!id) return this.actions;
    // Actions created before servers had their own dashboard have no server;
    // they stay available everywhere until they are recreated.
    return this.actions.filter((action) => !action.guildId || action.guildId === id);
  }

  /** Every server that has at least one action of its own. */
  listGuildIds() {
    return [...new Set(this.actions.map((action) => action.guildId).filter(Boolean))];
  }

  get(id) {
    return this.actions.find((action) => action.id === id) || null;
  }

  /** The automatically created remove-all action for one reusable role menu. */
  findByRoleMenu(guildId, roleMenuId) {
    const guild = String(guildId ?? '');
    const menu = String(roleMenuId ?? '');
    if (!guild || !menu) return null;
    return (
      this.actions.find(
        (action) =>
          action.type === 'role-reset' &&
          action.guildId === guild &&
          action.roleMenuId === menu,
      ) || null
    );
  }

  async create(guildId, input) {
    const action = normalize({ ...input, guildId: guildId ?? input?.guildId });
    if (this.actions.length >= MAX_ACTIONS) {
      throw new Error(`You can create at most ${MAX_ACTIONS} actions.`);
    }
    const created = { id: randomUUID(), ...action, lastSentAt: null };
    this.actions = [...this.actions, created];
    await this.save();
    return created;
  }

  /** Records that a message containing these actions was delivered to Discord. */
  async markSent(ids) {
    const wanted = new Set((Array.isArray(ids) ? ids : []).map(String).filter(Boolean));
    if (!wanted.size) return;
    const sentAt = new Date().toISOString();
    let changed = false;
    for (const action of this.actions) {
      if (!wanted.has(action.id)) continue;
      action.lastSentAt = sentAt;
      changed = true;
    }
    if (changed) await this.save();
  }

  /** Renames an action without touching anything else. */
  async rename(id, name) {
    const action = this.get(id);
    const clean = readText(name, MAX_NAME_LENGTH).trim();
    if (!action || !clean || action.name === clean) return;
    action.name = clean;
    await this.save();
  }

  /** True when the action belongs to the server (or predates server scoping). */
  belongsTo(actionId, guildId) {
    const action = this.get(actionId);
    if (!action) return false;
    return !action.guildId || action.guildId === String(guildId ?? '');
  }

  async remove(id) {
    const before = this.actions.length;
    this.actions = this.actions.filter((action) => action.id !== id);
    if (this.actions.length === before) return false;
    await this.save();
    return true;
  }

  /** Removes actions that point at action messages which no longer exist. */
  async removeByMessageIds(ids) {
    const wanted = new Set((Array.isArray(ids) ? ids : []).map(String).filter(Boolean));
    if (!wanted.size) return [];
    const removed = this.actions.filter((action) => wanted.has(String(action.messageId ?? '')));
    if (!removed.length) return [];
    this.actions = this.actions.filter((action) => !wanted.has(String(action.messageId ?? '')));
    await this.save();
    return removed;
  }

  /** Removes actions that belong to a server whose retention period expired. */
  async removeForGuild(guildId) {
    const before = this.actions.length;
    this.actions = this.actions.filter((action) => action.guildId !== guildId);
    if (this.actions.length === before) return false;
    await this.save();
    return true;
  }

  async save() {
          const insert = this.db.prepare(
        `INSERT INTO actions (
          id, guild_id, name, type, url, channel_id, mode, message_id, roles_json, message_json,
          role_menu_id, last_sent_at, position
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );

    try {
      transaction(this.db, () => {
        this.db.exec('DELETE FROM actions');
        this.actions.forEach((action, index) => {
          insert.run(
            action.id,
            action.guildId ?? '',
            action.name,
            action.type,
            action.url ?? '',
            action.channelId ?? '',
            action.mode ?? '',
            action.messageId ?? '',
            JSON.stringify(action.roles ?? []),
            JSON.stringify(action.message ?? null),
            action.roleMenuId ?? '',
            action.lastSentAt ?? '',
            index,
          );
        });
      });
    } catch (error) {
      console.warn('[actions] Could not save the actions:', error.message);
    }
  }
}
