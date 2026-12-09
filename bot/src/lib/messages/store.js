import { randomUUID } from 'node:crypto';
import { transaction } from '../core/database.js';
import { isoDate, text } from '../shared/text.js';
import {
  draftFromRow,
  normalizePart,
  normalizeParts,
  partHasContent,
  scheduledFromRow,
  stripReferencesFromPart,
  templateFromRow,
} from './normalize.js';
import { MAX_DRAFTS, MAX_SCHEDULED, MAX_TEMPLATES } from './constants.js';
import { SCHEDULED_MESSAGE_NOT_FOUND } from '../shared/messages.js';
import {
  messageIsEmpty,
  pickAChannelForTheScheduledMessage,
  pickAServerForTheScheduledMessage,
  pickAValidSendTime,
  sendTimeMustBeInTheFuture,
} from './messages.js';

/**
 * Stores dashboard drafts, reusable action messages and scheduled messages in
 * SQLite. Drafts and action messages keep the composer state (including
 * uploads), scheduled messages keep the delivery target and are picked up by
 * the bot's scheduler.
 */
export class MessageStore {
  constructor(db) {
    this.db = db;
    this.drafts = [];
    this.templates = [];
    this.scheduled = [];
    this.saveChain = Promise.resolve();
  }

  async load() {
    try {
      const drafts = this.db
        .prepare('SELECT * FROM message_drafts ORDER BY position, rowid')
        .all();
      const templates = this.db
        .prepare('SELECT * FROM message_templates ORDER BY position, rowid')
        .all();
      const scheduled = this.db
        .prepare('SELECT * FROM scheduled_messages ORDER BY send_at, rowid')
        .all();
      this.drafts = drafts.map(draftFromRow).filter(Boolean);
      this.templates = templates.map(templateFromRow).filter(Boolean);
      this.scheduled = scheduled
        .map(scheduledFromRow)
        .filter((item) => item?.parts.length);
    } catch (error) {
      console.warn('[messages] Could not load drafts and scheduled messages:', error.message);
    }
    return this;
  }

  async save() {
    // Serialize writes so a draft save and the scheduler cannot overwrite each
    // other's changes with an older snapshot of the in-memory lists.
    this.saveChain = this.saveChain.then(async () => {
      const insertDraft = this.db.prepare(
        `INSERT INTO message_drafts (
          id, guild_id, channel_id, name, part_json, created_at, updated_at, position
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      const insertTemplate = this.db.prepare(
        `INSERT INTO message_templates (
          id, guild_id, name, part_json, created_at, updated_at, position
        ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      );
      const insertScheduled = this.db.prepare(
        `INSERT INTO scheduled_messages (
          id, guild_id, channel_id, parts_json, send_at, created_at, attempts, last_error
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      );

      try {
        transaction(this.db, () => {
          this.db.exec('DELETE FROM message_drafts');
          this.db.exec('DELETE FROM message_templates');
          this.db.exec('DELETE FROM scheduled_messages');

          this.drafts.forEach((draft, index) => {
            insertDraft.run(
              draft.id,
              draft.guildId,
              draft.channelId,
              draft.name,
              JSON.stringify(draft.part),
              draft.createdAt,
              draft.updatedAt,
              index,
            );
          });

          this.templates.forEach((template, index) => {
            insertTemplate.run(
              template.id,
              template.guildId,
              template.name,
              JSON.stringify(template.part),
              template.createdAt,
              template.updatedAt,
              index,
            );
          });

          for (const item of this.scheduled) {
            insertScheduled.run(
              item.id,
              item.guildId,
              item.channelId,
              JSON.stringify(item.parts),
              item.sendAt,
              item.createdAt,
              item.attempts,
              item.lastError,
            );
          }
        });
      } catch (error) {
        console.warn('[messages] Could not save drafts and scheduled messages:', error.message);
      }
    });
    return this.saveChain;
  }

  listDrafts() {
    return this.drafts;
  }

  getDraft(id) {
    return this.drafts.find((draft) => draft.id === id) || null;
  }

  async saveDraft(input) {
    const existing = input?.id ? this.getDraft(String(input.id)) : null;
    const part = normalizePart(input?.part);
    const now = new Date().toISOString();

    if (existing) {
      existing.name = text(input.name, 80) || existing.name;
      if (input.guildId !== undefined) existing.guildId = text(input.guildId, 32);
      if (input.channelId !== undefined) existing.channelId = text(input.channelId, 32);
      existing.part = part;
      existing.updatedAt = now;
      await this.save();
      return existing;
    }

    const guildId = text(input.guildId, 32);
    const saved = this.drafts.filter((draft) => draft.guildId === guildId).length;
    if (saved >= MAX_DRAFTS) {
      throw new Error(`You can save at most ${MAX_DRAFTS} drafts per server.`);
    }

    const draft = {
      id: randomUUID(),
      name: text(input.name, 80) || 'Untitled draft',
      guildId,
      channelId: text(input.channelId, 32),
      part,
      createdAt: now,
      updatedAt: now,
    };
    this.drafts.unshift(draft);
    await this.save();
    return draft;
  }

  async removeDraft(id) {
    const index = this.drafts.findIndex((draft) => draft.id === id);
    if (index === -1) return false;
    this.drafts.splice(index, 1);
    await this.save();
    return true;
  }

  listTemplates() {
    return this.templates;
  }

  getTemplate(id) {
    return this.templates.find((template) => template.id === id) || null;
  }

  async saveTemplate(input) {
    const existing = input?.id ? this.getTemplate(String(input.id)) : null;
    const part = normalizePart(input?.part);
    const now = new Date().toISOString();

    if (existing) {
      existing.name = text(input.name, 80) || existing.name;
      if (input.guildId !== undefined) existing.guildId = text(input.guildId, 32);
      existing.part = part;
      existing.updatedAt = now;
      await this.save();
      return existing;
    }

    const guildId = text(input.guildId, 32);
    const saved = this.templates.filter((template) => template.guildId === guildId).length;
    if (saved >= MAX_TEMPLATES) {
      throw new Error(`You can save at most ${MAX_TEMPLATES} action messages per server.`);
    }

    const template = {
      id: randomUUID(),
      name: text(input.name, 80) || 'Untitled action message',
      guildId,
      part,
      createdAt: now,
      updatedAt: now,
    };
    this.templates.unshift(template);
    await this.save();
    return template;
  }

  async removeTemplate(id) {
    const index = this.templates.findIndex((template) => template.id === id);
    if (index === -1) return false;
    this.templates.splice(index, 1);
    await this.save();
    return true;
  }

  listScheduled() {
    return [...this.scheduled].sort(
      (a, b) => new Date(a.sendAt).getTime() - new Date(b.sendAt).getTime(),
    );
  }

  getScheduled(id) {
    return this.scheduled.find((item) => item.id === id) || null;
  }

  async saveScheduled(input) {
    const existing = input?.id ? this.getScheduled(String(input.id)) : null;
    if (input?.id && !existing) {
      throw new Error(SCHEDULED_MESSAGE_NOT_FOUND);
    }

    const guildId = text(input?.guildId ?? existing?.guildId, 32);
    const channelId = text(input?.channelId ?? existing?.channelId, 32);
    const parts =
      input?.parts === undefined ? existing?.parts : normalizeParts(input.parts);
    const sendAt = isoDate(input?.sendAt ?? existing?.sendAt);
    const now = new Date().toISOString();

    if (!guildId) throw new Error(pickAServerForTheScheduledMessage);
    if (!channelId) throw new Error(pickAChannelForTheScheduledMessage);
    if (!parts?.length) throw new Error(messageIsEmpty);
    if (!sendAt) throw new Error(pickAValidSendTime);
    if (new Date(sendAt).getTime() <= Date.now()) {
      throw new Error(sendTimeMustBeInTheFuture);
    }

    if (existing) {
      existing.guildId = guildId;
      existing.channelId = channelId;
      existing.parts = parts;
      existing.sendAt = sendAt;
      existing.lastError = '';
      await this.save();
      return existing;
    }

    const queued = this.scheduled.filter((item) => item.guildId === guildId).length;
    if (queued >= MAX_SCHEDULED) {
      throw new Error(`You can schedule at most ${MAX_SCHEDULED} messages per server.`);
    }

    const item = {
      id: randomUUID(),
      guildId,
      channelId,
      parts,
      sendAt,
      createdAt: now,
      attempts: 0,
      lastError: '',
    };
    this.scheduled.push(item);
    await this.save();
    return item;
  }

  async removeScheduled(id) {
    const index = this.scheduled.findIndex((item) => item.id === id);
    if (index === -1) return false;
    this.scheduled.splice(index, 1);
    await this.save();
    return true;
  }

  /**
   * Removes every reference to a deleted role menu from saved messages. A
   * message that only contained that dropdown is deleted; a message with other
   * content keeps its remaining components.
   */
  async removeRoleMenu(guildId, menuId, { actionIds = [] } = {}) {
    const guild = String(guildId ?? '');
    const menu = String(menuId ?? '');
    const deletedActions = new Set(
      (Array.isArray(actionIds) ? actionIds : []).map(String).filter(Boolean),
    );
    const removedDraftIds = [];
    const removedTemplateIds = [];
    const removedScheduledIds = [];
    if (!guild || !menu) {
      return { removedDraftIds, removedTemplateIds, removedScheduledIds };
    }

    let changed = false;
    const nextDrafts = [];
    for (const draft of this.drafts) {
      if (draft.guildId !== guild) {
        nextDrafts.push(draft);
        continue;
      }
      const part = stripReferencesFromPart(draft.part, menu, deletedActions);
      if (!partHasContent(part)) {
        removedDraftIds.push(draft.id);
        changed = true;
        continue;
      }
      nextDrafts.push(part === draft.part ? draft : { ...draft, part });
      if (part !== draft.part) changed = true;
    }

    const nextTemplates = [];
    for (const template of this.templates) {
      if (template.guildId !== guild) {
        nextTemplates.push(template);
        continue;
      }
      const part = stripReferencesFromPart(template.part, menu, deletedActions);
      if (!partHasContent(part)) {
        removedTemplateIds.push(template.id);
        changed = true;
        continue;
      }
      nextTemplates.push(part === template.part ? template : { ...template, part });
      if (part !== template.part) changed = true;
    }

    const nextScheduled = [];
    for (const item of this.scheduled) {
      if (item.guildId !== guild) {
        nextScheduled.push(item);
        continue;
      }
      const parts = item.parts
        .map((part) => stripReferencesFromPart(part, menu, deletedActions))
        .filter(partHasContent);
      if (!parts.length) {
        removedScheduledIds.push(item.id);
        changed = true;
        continue;
      }
      const partChanged =
        parts.length !== item.parts.length ||
        parts.some((part, index) => part !== item.parts[index]);
      nextScheduled.push(partChanged ? { ...item, parts } : item);
      if (partChanged) changed = true;
    }

    if (!changed) {
      return { removedDraftIds, removedTemplateIds, removedScheduledIds };
    }

    this.drafts = nextDrafts;
    this.templates = nextTemplates;
    this.scheduled = nextScheduled;
    await this.save();
    return { removedDraftIds, removedTemplateIds, removedScheduledIds };
  }

  /** Removes drafts, action messages and scheduled messages for a deleted server. */
  async removeForGuild(guildId) {
    const draftCount = this.drafts.length;
    const templateCount = this.templates.length;
    const scheduledCount = this.scheduled.length;
    this.drafts = this.drafts.filter((draft) => draft.guildId !== guildId);
    this.templates = this.templates.filter((template) => template.guildId !== guildId);
    this.scheduled = this.scheduled.filter((item) => item.guildId !== guildId);
    if (
      this.drafts.length === draftCount &&
      this.templates.length === templateCount &&
      this.scheduled.length === scheduledCount
    ) {
      return false;
    }
    await this.save();
    return true;
  }

  dueScheduled(now = Date.now()) {
    return this.scheduled.filter((item) => new Date(item.sendAt).getTime() <= now);
  }

  /**
   * A failed delivery stays scheduled and is retried a few minutes later, so a
   * temporary Discord outage or permission change does not silently drop it.
   */
  async retryScheduled(id, message) {
    const item = this.getScheduled(id);
    if (!item) return;
    item.attempts += 1;
    item.lastError = text(message, 300);
    item.sendAt = new Date(Date.now() + 5 * 60 * 1000).toISOString();
    await this.save();
  }
}
