/**
 * Stores publishing templates and the team channel of every server in SQLite.
 *
 * Templates are small and read on every send, so they stay in memory and one
 * transaction writes the table after a change.
 */

import { randomUUID } from 'node:crypto';
import { transaction } from '../core/database.js';
import { text } from '../shared/text.js';
import { MAX_PUBLISH_TEMPLATES, MAX_TEMPLATE_NAME } from './constants.js';
import {
  normalizePublishingSettings,
  normalizePublishingTemplate,
  settingsFromRow,
  templateFromRow,
} from './normalize.js';

export class PublishingStore {
  constructor(db) {
    this.db = db;
    this.templates = [];
    this.settings = [];
    this.saveChain = Promise.resolve();
  }

  async load() {
    try {
      this.templates = this.db
        .prepare('SELECT * FROM publishing_templates ORDER BY position, rowid')
        .all()
        .map(templateFromRow)
        .filter(Boolean);
      this.settings = this.db
        .prepare('SELECT * FROM guild_publishing')
        .all()
        .map(settingsFromRow);
    } catch (error) {
      console.warn('[publishing] Could not load the publishing templates:', error.message);
    }
    return this;
  }

  async save() {
    this.saveChain = this.saveChain.then(async () => {
      const insertTemplate = this.db.prepare(
        `INSERT INTO publishing_templates (
          id, guild_id, name, channel_id, ping_role_id, ping_role_ids, color, variables_json,
          part_json, created_at, updated_at, position
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      const insertSettings = this.db.prepare(
        `INSERT INTO guild_publishing (
          guild_id, team_channel_id, panel_message_id, updated_at
        ) VALUES (?, ?, ?, ?)`,
      );

      try {
        transaction(this.db, () => {
          this.db.exec('DELETE FROM publishing_templates');
          this.db.exec('DELETE FROM guild_publishing');

          this.templates.forEach((template, index) => {
            insertTemplate.run(
              template.id,
              template.guildId,
              template.name,
              template.channelId,
              template.pingRoleIds[0] ?? '',
              JSON.stringify(template.pingRoleIds),
              template.color ?? '',
              JSON.stringify(template.variables),
              JSON.stringify(template.part),
              template.createdAt,
              template.updatedAt,
              index,
            );
          });

          for (const settings of this.settings) {
            insertSettings.run(
              settings.guildId,
              settings.teamChannelId,
              settings.panelMessageId,
              settings.updatedAt,
            );
          }
        });
      } catch (error) {
        console.warn('[publishing] Could not save the publishing templates:', error.message);
      }
    });
    return this.saveChain;
  }

  listTemplates(guildId) {
    return this.templates.filter((template) => template.guildId === guildId);
  }

  getTemplate(id) {
    return this.templates.find((template) => template.id === id) || null;
  }

  async saveTemplate(input) {
    const existing = input?.id ? this.getTemplate(String(input.id)) : null;
    const guildId = text(input?.guildId ?? existing?.guildId, 32);
    if (!guildId) throw new Error('A publishing template needs a server.');

    const template = normalizePublishingTemplate({
      ...existing,
      ...input,
      id: existing?.id ?? input?.id,
      guildId,
      createdAt: existing?.createdAt,
      updatedAt: new Date().toISOString(),
    });
    if (!template) throw new Error('The publishing template has no message.');
    if (!template.name) template.name = 'Untitled template';
    template.name = template.name.slice(0, MAX_TEMPLATE_NAME);

    if (existing) {
      this.templates = this.templates.map((entry) => (entry.id === existing.id ? template : entry));
      await this.save();
      return template;
    }

    if (this.listTemplates(guildId).length >= MAX_PUBLISH_TEMPLATES) {
      throw new Error(`A server can keep at most ${MAX_PUBLISH_TEMPLATES} publishing templates.`);
    }
    if (!template.id) template.id = randomUUID();
    this.templates.push(template);
    await this.save();
    return template;
  }

  async removeTemplate(id) {
    const before = this.templates.length;
    this.templates = this.templates.filter((template) => template.id !== id);
    if (this.templates.length === before) return false;
    await this.save();
    return true;
  }

  settingsFor(guildId) {
    return (
      this.settings.find((entry) => entry.guildId === guildId) ??
      normalizePublishingSettings({ guildId })
    );
  }

  async saveSettings(guildId, patch = {}) {
    const current = this.settingsFor(guildId);
    const next = normalizePublishingSettings({
      ...current,
      ...patch,
      guildId,
      updatedAt: new Date().toISOString(),
    });
    this.settings = this.settings.some((entry) => entry.guildId === guildId)
      ? this.settings.map((entry) => (entry.guildId === guildId ? next : entry))
      : [...this.settings, next];
    await this.save();
    return next;
  }

  /** Remembers the panel message after the bot posted it. */
  async setPanelMessage(guildId, panelMessageId) {
    return this.saveSettings(guildId, { panelMessageId });
  }

  async removeForGuild(guildId) {
    const templates = this.templates.length;
    const settings = this.settings.length;
    this.templates = this.templates.filter((template) => template.guildId !== guildId);
    this.settings = this.settings.filter((entry) => entry.guildId !== guildId);
    if (this.templates.length === templates && this.settings.length === settings) return false;
    await this.save();
    return true;
  }

  listGuildIds() {
    return [
      ...new Set([
        ...this.templates.map((template) => template.guildId),
        ...this.settings.map((entry) => entry.guildId),
      ]),
    ].filter(Boolean);
  }
}
