import { randomUUID } from 'node:crypto';
import { normalizeApplicationModal } from './modal/index.js';
import { transaction } from '../core/database.js';
import { text } from '../shared/text.js';
import { APPLICATION_RULE_NOT_FOUND, SAVED_MODAL_NOT_FOUND } from '../shared/messages.js';
import {
  applicationWindowHasClosed,
  giveTheSavedModalAName,
  savedModalIsInvalid,
  thereIsAlreadyAnApplicationRule,
  thisApplicationIsNoLongerAvailable,
  thisMemberAlreadyHasAnOpenApplication,
  unknownApplicationOutcome,
} from './messages.js';
import {
  applicationDeadlinePassed,
  applicationFromRow,
  applicationLimitReached,
  modalFromRow,
  normalizeRule,
  ruleFromRow,
  storedApplicationLimit,
} from './normalize.js';
import {
  MAX_APPLICATION_MODALS,
  MAX_APPLICATION_RULES,
  MAX_MODAL_NAME_LENGTH,
  MAX_TAG_LENGTH,
} from './constants.js';

/**
 * Stores application rules and the applications opened from them. A rule owns
 * the questions, deadline, ticket location and archive behaviour; the opened
 * application keeps the answers and the private ticket channel.
 */
export class ApplicationStore {
  constructor(db) {
    this.db = db;
  }

  listRules(guildId) {
    return this.db
      .prepare('SELECT * FROM application_rules WHERE guild_id = ? ORDER BY created_at ASC')
      .all(String(guildId))
      .map(ruleFromRow);
  }

  getRule(guildId, id) {
    const row = this.db
      .prepare('SELECT * FROM application_rules WHERE guild_id = ? AND id = ?')
      .get(String(guildId), String(id));
    return row ? ruleFromRow(row) : null;
  }

  getRuleById(id) {
    const row = this.db.prepare('SELECT * FROM application_rules WHERE id = ?').get(String(id));
    return row ? ruleFromRow(row) : null;
  }

  getRuleByAction(guildId, actionId) {
    const row = this.db
      .prepare('SELECT * FROM application_rules WHERE guild_id = ? AND action_id = ?')
      .get(String(guildId), String(actionId));
    return row ? ruleFromRow(row) : null;
  }

  findRuleByRole(guildId, roleId) {
    const row = this.db
      .prepare('SELECT * FROM application_rules WHERE guild_id = ? AND role_id = ?')
      .get(String(guildId), String(roleId));
    return row ? ruleFromRow(row) : null;
  }

  countRules(guildId) {
    const row = this.db
      .prepare('SELECT COUNT(*) AS count FROM application_rules WHERE guild_id = ?')
      .get(String(guildId));
    return Number(row?.count ?? 0);
  }

  listModals(guildId) {
    return this.db
      .prepare(
        'SELECT * FROM application_modals WHERE guild_id = ? ORDER BY created_at ASC, name ASC',
      )
      .all(String(guildId))
      .map(modalFromRow);
  }

  getModal(guildId, id) {
    const row = this.db
      .prepare('SELECT * FROM application_modals WHERE guild_id = ? AND id = ?')
      .get(String(guildId), String(id));
    return row ? modalFromRow(row) : null;
  }

  saveModal(guildId, { id = '', name, modal } = {}) {
    const guild = String(guildId ?? '');
    const label = text(name, MAX_MODAL_NAME_LENGTH).replace(/\s+/g, ' ');
    if (!label) throw new Error(giveTheSavedModalAName);
    if (!modal || typeof modal !== 'object' || Array.isArray(modal)) {
      throw new Error(savedModalIsInvalid);
    }
    const normalized = normalizeApplicationModal(modal);
    const now = new Date().toISOString();

    if (id) {
      const existing = this.getModal(guild, id);
      if (!existing) throw new Error(SAVED_MODAL_NOT_FOUND);
      this.db
        .prepare(
          'UPDATE application_modals SET name = ?, modal_json = ?, updated_at = ? WHERE guild_id = ? AND id = ?',
        )
        .run(label, JSON.stringify(normalized), now, guild, String(id));
      return this.getModal(guild, id);
    }

    const count = Number(
      this.db
        .prepare('SELECT COUNT(*) AS count FROM application_modals WHERE guild_id = ?')
        .get(guild)?.count ?? 0,
    );
    if (count >= MAX_APPLICATION_MODALS) {
      throw new Error(`You can save at most ${MAX_APPLICATION_MODALS} application modals.`);
    }

    const modalId = randomUUID();
    this.db
      .prepare(
        `INSERT INTO application_modals (id, guild_id, name, modal_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(modalId, guild, label, JSON.stringify(normalized), now, now);
    return this.getModal(guild, modalId);
  }

  removeModal(guildId, id) {
    const result = this.db
      .prepare('DELETE FROM application_modals WHERE guild_id = ? AND id = ?')
      .run(String(guildId), String(id));
    return Number(result.changes ?? 0) > 0;
  }

  createRule(guildId, input, actionId) {
    const id = String(guildId);
    if (this.countRules(id) >= MAX_APPLICATION_RULES) {
      throw new Error(`You can create at most ${MAX_APPLICATION_RULES} application rules.`);
    }
    const rule = normalizeRule(input);
    if (this.findRuleByRole(id, rule.roleId)) {
      throw new Error(thereIsAlreadyAnApplicationRule);
    }
    const now = new Date().toISOString();
    const created = {
      id: randomUUID(),
      guildId: id,
      ...rule,
      applicationCount: 0,
      reopenPending: false,
      actionId: String(actionId ?? ''),
      createdAt: now,
      updatedAt: now,
    };
    this.db
      .prepare(
        `INSERT INTO application_rules (
          id, guild_id, role_id, questions_json, modal_json, ticket_message_json, closes_at,
          max_applications, category_id, archive_mode, archive_category_id, archive_delete_days,
          reviewer_roles_json, action_id, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        created.id,
        created.guildId,
        created.roleId,
        JSON.stringify(created.questions),
        JSON.stringify(created.modal),
        created.ticketMessage ? JSON.stringify(created.ticketMessage) : null,
        created.closesAt,
        created.maxApplications,
        created.categoryId,
        created.archiveMode,
        created.archiveCategoryId,
        created.archiveDeleteDays,
        JSON.stringify(created.reviewerRoleIds),
        created.actionId,
        created.createdAt,
        created.updatedAt,
      );
    return created;
  }

  updateRule(guildId, id, input) {
    const existing = this.getRule(guildId, id);
    if (!existing) throw new Error(APPLICATION_RULE_NOT_FOUND);
    const next = normalizeRule(input, existing);
    const conflict = this.findRuleByRole(guildId, next.roleId);
    if (conflict && conflict.id !== existing.id) {
      throw new Error(thereIsAlreadyAnApplicationRule);
    }
    const updated = {
      ...existing,
      ...next,
      updatedAt: new Date().toISOString(),
    };
    this.db
      .prepare(
        `UPDATE application_rules SET
          role_id = ?, questions_json = ?, modal_json = ?, ticket_message_json = ?, closes_at = ?,
          max_applications = ?, category_id = ?, archive_mode = ?, archive_category_id = ?,
          archive_delete_days = ?, reviewer_roles_json = ?, updated_at = ?
        WHERE guild_id = ? AND id = ?`,
      )
      .run(
        updated.roleId,
        JSON.stringify(updated.questions),
        JSON.stringify(updated.modal),
        updated.ticketMessage ? JSON.stringify(updated.ticketMessage) : null,
        updated.closesAt,
        updated.maxApplications,
        updated.categoryId,
        updated.archiveMode,
        updated.archiveCategoryId,
        updated.archiveDeleteDays,
        JSON.stringify(updated.reviewerRoleIds),
        updated.updatedAt,
        String(guildId),
        String(id),
      );
    return updated;
  }

  setActionId(guildId, id, actionId) {
    this.db
      .prepare('UPDATE application_rules SET action_id = ?, updated_at = ? WHERE guild_id = ? AND id = ?')
      .run(String(actionId ?? ''), new Date().toISOString(), String(guildId), String(id));
  }

  /** Keeps a closed rule closed until its action is sent again. */
  setReopenPending(guildId, id, pending = true) {
    this.db
      .prepare(
        'UPDATE application_rules SET reopen_pending = ?, updated_at = ? WHERE guild_id = ? AND id = ?',
      )
      .run(pending ? 1 : 0, new Date().toISOString(), String(guildId), String(id));
  }

  /**
   * Called after Discord accepted a message containing this action. Closed
   * windows start fresh only at this point, never when the dashboard saves.
   */
  startWindowForAction(guildId, actionId) {
    const rule = this.getRuleByAction(guildId, actionId);
    if (!rule) return null;
    // A past deadline means this send cannot open a window yet.
    if (applicationDeadlinePassed(rule)) return rule;
    if (!rule.reopenPending && !applicationLimitReached(rule)) return rule;
    this.db
      .prepare(
        `UPDATE application_rules
         SET application_count = 0, reopen_pending = 0, updated_at = ?
         WHERE guild_id = ? AND id = ?`,
      )
      .run(new Date().toISOString(), String(guildId), String(rule.id));
    return this.getRule(guildId, rule.id);
  }

  removeRule(guildId, id) {
    const rule = this.getRule(guildId, id);
    if (!rule) return null;
    this.db
      .prepare('DELETE FROM application_rules WHERE guild_id = ? AND id = ?')
      .run(String(guildId), String(id));
    return rule;
  }

  countOpenForRule(guildId, ruleId) {
    const row = this.db
      .prepare(
        "SELECT COUNT(*) AS count FROM applications WHERE guild_id = ? AND rule_id = ? AND status = 'open'",
      )
      .get(String(guildId), String(ruleId));
    return Number(row?.count ?? 0);
  }

  listOpen(guildId) {
    return this.db
      .prepare(
        "SELECT * FROM applications WHERE guild_id = ? AND status = 'open' ORDER BY created_at ASC",
      )
      .all(String(guildId))
      .map(applicationFromRow);
  }

  getApplication(guildId, id) {
    const row = this.db
      .prepare('SELECT * FROM applications WHERE guild_id = ? AND id = ?')
      .get(String(guildId), String(id));
    return row ? applicationFromRow(row) : null;
  }

  getApplicationById(id) {
    const row = this.db
      .prepare('SELECT * FROM applications WHERE id = ?')
      .get(String(id));
    return row ? applicationFromRow(row) : null;
  }

  findOpenForUser(guildId, userId) {
    const row = this.db
      .prepare(
        "SELECT * FROM applications WHERE guild_id = ? AND user_id = ? AND status = 'open' LIMIT 1",
      )
      .get(String(guildId), String(userId));
    return row ? applicationFromRow(row) : null;
  }

  createApplication(input) {
    const application = {
      id: randomUUID(),
      guildId: String(input.guildId),
      ruleId: String(input.ruleId),
      userId: String(input.userId),
      userTag: text(input.userTag, MAX_TAG_LENGTH),
      channelId: String(input.channelId),
      answers: Array.isArray(input.answers) ? input.answers : [],
      text: text(input.text, 2000),
      createdAt: new Date().toISOString(),
    };
    try {
      transaction(this.db, () => {
        const rule = this.db
          .prepare(
            `SELECT max_applications, application_count, reopen_pending, closes_at
             FROM application_rules WHERE guild_id = ? AND id = ?`,
          )
          .get(application.guildId, application.ruleId);
        if (!rule) throw new Error(thisApplicationIsNoLongerAvailable);
        const limit = storedApplicationLimit(rule.max_applications);
        const deadlinePassed = Boolean(rule.closes_at) && new Date(rule.closes_at).getTime() <= Date.now();
        if (
          Number(rule.reopen_pending ?? 0) === 1 ||
          deadlinePassed ||
          (limit !== null && Number(rule.application_count ?? 0) >= limit)
        ) {
          throw new Error(applicationWindowHasClosed);
        }
        this.db
          .prepare(
            `INSERT INTO applications (
              id, guild_id, rule_id, user_id, user_tag, channel_id, answers_json, text,
              status, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'open', ?)`,
          )
          .run(
            application.id,
            application.guildId,
            application.ruleId,
            application.userId,
            application.userTag,
            application.channelId,
            JSON.stringify(application.answers),
            application.text,
            application.createdAt,
          );
        this.db
          .prepare(
            'UPDATE application_rules SET application_count = application_count + 1 WHERE id = ?',
          )
          .run(application.ruleId);
      });
    } catch (error) {
      if (String(error.message).includes('UNIQUE constraint failed')) {
        throw new Error(thisMemberAlreadyHasAnOpenApplication);
      }
      throw error;
    }
    return this.getApplication(application.guildId, application.id);
  }

  setDecision(id, { status, reason = '', decidedBy = null }) {
    if (!['accepted', 'denied'].includes(status)) {
      throw new Error(unknownApplicationOutcome);
    }
    const result = this.db
      .prepare(
        `UPDATE applications
         SET status = ?, reason = ?, decided_at = ?, decided_by = ?
         WHERE id = ? AND status = 'open'`,
      )
      .run(
        status,
        text(reason, 1000),
        new Date().toISOString(),
        decidedBy ? String(decidedBy) : null,
        String(id),
      );
    return Boolean(result.changes);
  }

  markArchived(id, deleteAt) {
    this.db
      .prepare(
        "UPDATE applications SET archive_delete_at = ? WHERE id = ? AND status != 'open'",
      )
      .run(String(deleteAt), String(id));
  }

  removeApplication(id, { refund = false } = {}) {
    const row = this.getApplicationById(id);
    if (!row) return null;
    transaction(this.db, () => {
      this.db.prepare('DELETE FROM applications WHERE id = ?').run(String(id));
      if (refund) {
        this.db
          .prepare(
            'UPDATE application_rules SET application_count = MAX(application_count - 1, 0) WHERE id = ?',
          )
          .run(row.ruleId);
      }
    });
    return row;
  }

  /** Decided applications whose archived channel can be deleted now. */
  dueArchived(now = Date.now()) {
    return this.db
      .prepare(
        `SELECT * FROM applications
         WHERE status != 'open' AND archive_delete_at IS NOT NULL AND archive_delete_at <= ?`,
      )
      .all(new Date(now).toISOString())
      .map(applicationFromRow);
  }

  /** Every server that has rules, saved modals or applications stored. */
  listGuildIds() {
    const rows = this.db
      .prepare(
        `SELECT guild_id FROM application_rules
         UNION SELECT guild_id FROM applications
         UNION SELECT guild_id FROM application_modals`,
      )
      .all();
    return rows.map((row) => row.guild_id).filter(Boolean);
  }

  removeForGuild(guildId) {
    const id = String(guildId ?? '');
    this.db.prepare('DELETE FROM applications WHERE guild_id = ?').run(id);
    this.db.prepare('DELETE FROM application_rules WHERE guild_id = ?').run(id);
    this.db.prepare('DELETE FROM application_modals WHERE guild_id = ?').run(id);
  }
}
