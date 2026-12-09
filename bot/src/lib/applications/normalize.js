import { defaultApplicationModal, normalizeApplicationModal } from './modal/index.js';
import { isoDateOrNull, parseJson, text } from '../shared/text.js';
import {
  APPLICATION_ARCHIVE_DAYS,
  MAX_APPLICATION_LIMIT,
  MAX_APPLICATION_QUESTIONS,
  MAX_ARCHIVE_DAYS,
  MAX_QUESTION_LENGTH,
  MAX_REVIEW_ROLES,
} from './constants.js';
import {
  addAtLeastOneComponent,
  applicationDeadlineIsNotAValidDate,
  applicationQuestionsMustNotBeEmpty,
  chooseTheRoleApplicantsShouldReceive,
  ticketMessageIsEmpty,
  ticketMessageIsInvalid,
  ticketMessageIsTooLarge,
  ticketMessageModeIsInvalid,
} from './messages.js';

/** True when the current window has received its configured number of applications. */
export function applicationLimitReached(rule) {
  return (
    rule?.maxApplications != null &&
    Number(rule.applicationCount ?? 0) >= Number(rule.maxApplications)
  );
}

/** True when the configured deadline has passed. */
export function applicationDeadlinePassed(rule, now = Date.now()) {
  return Boolean(rule?.closesAt) && new Date(rule.closesAt).getTime() <= now;
}

/**
 * A sent rule is closed when its deadline passed, its limit was reached, or an
 * edit prepared it for a new window. Unsent rules are drafts, not closed.
 */
export function applicationWindowClosed(rule, { sent = true, now = Date.now() } = {}) {
  if (!sent) return false;
  return (
    Boolean(rule?.reopenPending) ||
    applicationLimitReached(rule) ||
    applicationDeadlinePassed(rule, now)
  );
}

export function snowflake(value) {
  const raw = typeof value === 'string' ? value.trim() : '';
  return /^\d{5,25}$/.test(raw) ? raw : '';
}

export function snowflakeList(value, max) {
  if (!Array.isArray(value)) return [];
  const ids = value.map(snowflake).filter(Boolean);
  return [...new Set(ids)].slice(0, max);
}

export function normalizeApplicationLimit(value) {
  if (value === null || value === undefined || value === '') return null;
  const limit = typeof value === 'string' ? Number(value.trim()) : value;
  if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 0 || limit > MAX_APPLICATION_LIMIT) {
    throw new Error(
      `The maximum number of applications must be 0 for unlimited or a whole number between 1 and ${MAX_APPLICATION_LIMIT}.`,
    );
  }
  return limit === 0 ? null : limit;
}

export function storedApplicationLimit(value) {
  const limit = Number(value);
  return Number.isInteger(limit) && limit > 0 ? limit : null;
}

export function normalizeQuestions(value) {
  if (!Array.isArray(value)) return [];
  const questions = [];
  for (const entry of value) {
    const question = text(entry, MAX_QUESTION_LENGTH).replace(/\s+/g, ' ');
    if (!question) throw new Error(applicationQuestionsMustNotBeEmpty);
    if (!questions.includes(question)) questions.push(question);
    if (questions.length > MAX_APPLICATION_QUESTIONS) {
      throw new Error(`An application can have at most ${MAX_APPLICATION_QUESTIONS} questions.`);
    }
  }
  return questions;
}

export function normalizeTicketMessage(value) {
  if (value === null) return null;
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(ticketMessageIsInvalid);
  }
  if (value.mode === 'none') return { mode: 'none' };
  if (value.mode === 'components') {
    if (!Array.isArray(value.nodes) || !value.nodes.length) {
      throw new Error(addAtLeastOneComponent);
    }
  } else if (value.mode === 'embed') {
    if (!value.content && !value.embed && !value.buttons?.length && !value.select) {
      throw new Error(ticketMessageIsEmpty);
    }
  } else {
    throw new Error(ticketMessageModeIsInvalid);
  }
  if (JSON.stringify(value).length > 100000) {
    throw new Error(ticketMessageIsTooLarge);
  }
  return value;
}

export function normalizeRule(input, base = {}) {
  const roleId = snowflake(input?.roleId ?? base.roleId);
  if (!roleId) throw new Error(chooseTheRoleApplicantsShouldReceive);

  const requestedQuestions =
    input?.questions === undefined ? (base.questions ?? []) : normalizeQuestions(input.questions);
  const modal = normalizeApplicationModal(input?.modal, requestedQuestions);
  const questions = modal.components
    .filter((component) => component.type !== 'textDisplay')
    .map((component) => component.label)
    .slice(0, MAX_APPLICATION_QUESTIONS);

  let ticketMessage = base.ticketMessage ?? null;
  if (input?.ticketMessage !== undefined) {
    ticketMessage = normalizeTicketMessage(input.ticketMessage);
  }

  let closesAt = base.closesAt ?? null;
  if (input?.closesAt !== undefined) {
    closesAt = isoDateOrNull(input.closesAt);
    if (input.closesAt && !closesAt) {
      throw new Error(applicationDeadlineIsNotAValidDate);
    }
  }

  const maxApplications =
    input?.maxApplications === undefined
      ? (base.maxApplications ?? null)
      : normalizeApplicationLimit(input.maxApplications);

  const archiveMode =
    (input?.archiveMode ?? base.archiveMode) === 'archive' ? 'archive' : 'delete';
  const rawDays = Number(input?.archiveDeleteDays ?? base.archiveDeleteDays ?? 7);
  const archiveDeleteDays = APPLICATION_ARCHIVE_DAYS.includes(rawDays) ? rawDays : 7;

  return {
    roleId,
    questions,
    modal,
    ticketMessage,
    closesAt,
    maxApplications,
    categoryId: snowflake(input?.categoryId ?? base.categoryId),
    archiveMode,
    archiveCategoryId: snowflake(input?.archiveCategoryId ?? base.archiveCategoryId),
    archiveDeleteDays: Math.min(MAX_ARCHIVE_DAYS, archiveDeleteDays),
    reviewerRoleIds:
      input?.reviewerRoleIds === undefined
        ? (base.reviewerRoleIds ?? [])
        : snowflakeList(input.reviewerRoleIds, MAX_REVIEW_ROLES),
  };
}

export function modalFromRow(row) {
  let modal;
  try {
    modal = normalizeApplicationModal(parseJson(row.modal_json, null));
  } catch {
    modal = defaultApplicationModal();
  }
  return {
    id: String(row.id),
    guildId: String(row.guild_id),
    name: String(row.name ?? ''),
    modal,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

export function ruleFromRow(row) {
  const questions = parseJson(row.questions_json, []).map(String);
  let modal;
  try {
    modal = normalizeApplicationModal(parseJson(row.modal_json, null), questions);
  } catch {
    modal = defaultApplicationModal(questions);
  }
  const rawTicketMessage = parseJson(row.ticket_message_json, null);
  return {
    id: String(row.id),
    guildId: String(row.guild_id),
    roleId: String(row.role_id),
    questions,
    modal,
    ticketMessage:
      rawTicketMessage && typeof rawTicketMessage === 'object' ? rawTicketMessage : null,
    closesAt: row.closes_at ? String(row.closes_at) : null,
    maxApplications: storedApplicationLimit(row.max_applications),
    applicationCount: Number(row.application_count ?? 0),
    reopenPending: Number(row.reopen_pending ?? 0) === 1,
    categoryId: String(row.category_id ?? ''),
    archiveMode: row.archive_mode === 'archive' ? 'archive' : 'delete',
    archiveCategoryId: String(row.archive_category_id ?? ''),
    archiveDeleteDays: Number(row.archive_delete_days ?? 7),
    reviewerRoleIds: parseJson(row.reviewer_roles_json, []).map(String),
    actionId: String(row.action_id ?? ''),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

export function applicationFromRow(row) {
  return {
    id: String(row.id),
    guildId: String(row.guild_id),
    ruleId: String(row.rule_id),
    userId: String(row.user_id),
    userTag: String(row.user_tag ?? ''),
    channelId: String(row.channel_id),
    answers: parseJson(row.answers_json, []).map((entry) => ({
      question: String(entry?.question ?? ''),
      answer: String(entry?.answer ?? ''),
    })),
    text: String(row.text ?? ''),
    status: String(row.status ?? 'open'),
    reason: String(row.reason ?? ''),
    createdAt: String(row.created_at),
    decidedAt: row.decided_at ? String(row.decided_at) : null,
    decidedBy: row.decided_by ? String(row.decided_by) : null,
    archiveDeleteAt: row.archive_delete_at ? String(row.archive_delete_at) : null,
  };
}
