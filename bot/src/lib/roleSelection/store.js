import { randomUUID } from 'node:crypto';
import { transaction } from '../core/database.js';
import { menuFromRow, normalizeMenu } from './payload.js';
import { MAX_ROLE_MENUS } from './constants.js';
import { ROLE_MENU_NOT_FOUND, SERVER_REQUIRED } from '../shared/messages.js';

/**
 * Stores reusable self-assignable role menus. A posted menu carries its
 * options in the Discord select component, so editing a menu later only
 * affects messages sent afterwards.
 */
export class RoleMenuStore {
  constructor(db) {
    this.db = db;
    this.menus = [];
    this.saveChain = Promise.resolve();
  }

  async load() {
    try {
      const rows = this.db
        .prepare('SELECT * FROM guild_role_menus ORDER BY position, rowid')
        .all();
      this.menus = rows
        .map(menuFromRow)
        .filter((menu) => menu.id && menu.guildId && menu.title && menu.options.length);
    } catch (error) {
      this.menus = [];
      console.warn('[role-menus] Could not load the role menus:', error.message);
    }
    return this;
  }

  list(guildId) {
    const id = String(guildId ?? '');
    return this.menus.filter((menu) => menu.guildId === id);
  }

  get(id) {
    return this.menus.find((menu) => menu.id === String(id)) || null;
  }

  listGuildIds() {
    return [...new Set(this.menus.map((menu) => menu.guildId).filter(Boolean))];
  }

  async save(guild, input) {
    const guildId = String(guild?.id ?? '');
    if (!guildId) throw new Error(SERVER_REQUIRED);

    const existing = input?.id ? this.get(String(input.id)) : null;
    if (input?.id && (!existing || existing.guildId !== guildId)) {
      throw new Error(ROLE_MENU_NOT_FOUND);
    }

    if (!existing) {
      const count = this.menus.filter((menu) => menu.guildId === guildId).length;
      if (count >= MAX_ROLE_MENUS) {
        throw new Error(`You can create at most ${MAX_ROLE_MENUS} role menus per server.`);
      }
    }

    const normalized = normalizeMenu(guild, input);
    const now = new Date().toISOString();

    let saved;
    if (existing) {
      Object.assign(existing, normalized, { updatedAt: now });
      saved = existing;
    } else {
      saved = {
        id: randomUUID(),
        guildId,
        ...normalized,
        createdAt: now,
        updatedAt: now,
      };
      this.menus.unshift(saved);
    }

    await this.saveAll();
    return saved;
  }

  async remove(guildId, id) {
    const menu = this.get(id);
    if (!menu || menu.guildId !== String(guildId ?? '')) return false;
    this.menus = this.menus.filter((entry) => entry.id !== menu.id);
    await this.saveAll();
    return true;
  }

  async removeForGuild(guildId) {
    const id = String(guildId ?? '');
    const before = this.menus.length;
    this.menus = this.menus.filter((menu) => menu.guildId !== id);
    if (this.menus.length === before) return false;
    await this.saveAll();
    return true;
  }

  async saveAll() {
    this.saveChain = this.saveChain.then(async () => {
      const insert = this.db.prepare(
        `INSERT INTO guild_role_menus (
          id, guild_id, title, description, emoji, multi, options_json,
          remove_all, remove_all_position, remove_all_label, remove_all_description,
          remove_all_emoji, created_at, updated_at, position
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );

      try {
        transaction(this.db, () => {
          this.db.exec('DELETE FROM guild_role_menus');
          this.menus.forEach((menu, index) => {
            insert.run(
              menu.id,
              menu.guildId,
              menu.title,
              menu.description,
              menu.emoji,
              menu.multi ? 1 : 0,
              JSON.stringify(menu.options),
              menu.removeAll,
              menu.removeAllPosition,
              menu.removeAllLabel,
              menu.removeAllDescription,
              menu.removeAllEmoji,
              menu.createdAt,
              menu.updatedAt,
              index,
            );
          });
        });
      } catch (error) {
        console.warn('[role-menus] Could not save the role menus:', error.message);
      }
    });
    return this.saveChain;
  }
}
