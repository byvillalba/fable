import {
  ACTION_DM_TEXT,
  DEFAULT_SECURITY_CHECKS,
  IMAGE_EXTENSION,
  MAX_ID_LENGTH,
  NEW_ACCOUNT_MAX_AGE_MS,
  SECURITY_ACTION_VALUES,
  SECURITY_CHECK_KEYS,
} from './constants.js';

export function actionDmText(action) {
  return ACTION_DM_TEXT[normalizeSecurityAction(action)];
}

/** Whether a Discord account is younger than the new-account threshold. */
export function isNewAccount(user, now = Date.now()) {
  const created = Number(user?.createdTimestamp);
  return Number.isFinite(created) && now - created < NEW_ACCOUNT_MAX_AGE_MS;
}

/** Counts uploaded image attachments, not link previews or stickers. */
export function countImageAttachments(message) {
  const attachments = message?.attachments;
  if (!attachments) return 0;
  const values =
    typeof attachments.values === 'function' ? [...attachments.values()] : [...attachments];
  return values.filter(
    (attachment) =>
      String(attachment?.contentType ?? '').toLowerCase().startsWith('image/') ||
      IMAGE_EXTENSION.test(String(attachment?.name ?? '')),
  ).length;
}

/**
 * Builds the comparison key for duplicate detection. Text is compared after
 * normalizing whitespace; image-only messages fall back to the uploaded file
 * names and sizes, because Discord gives every upload a unique URL.
 */
export function messageFingerprint(message) {
  const text = String(message?.content ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  if (text) return `text:${text}`;

  const attachments = message?.attachments;
  if (!attachments) return '';
  const values =
    typeof attachments.values === 'function' ? [...attachments.values()] : [...attachments];
  if (!values.length) return '';
  return `files:${values
    .map((attachment) => `${attachment?.name ?? ''}:${attachment?.size ?? 0}`)
    .sort()
    .join('|')}`;
}

export function normalize(input) {
  return {
    guildId: String(input?.guildId ?? '').slice(0, MAX_ID_LENGTH),
    enabled: Boolean(input?.enabled),
    candyEnabled: Boolean(input?.candyEnabled),
    candyChannelId: String(input?.candyChannelId ?? '').slice(0, MAX_ID_LENGTH),
    candyLogChannelId: String(input?.candyLogChannelId ?? '').slice(0, MAX_ID_LENGTH),
    candyMessageId: String(input?.candyMessageId ?? '').slice(0, MAX_ID_LENGTH),
    spamAction: normalizeSecurityAction(input?.spamAction),
    checks: normalizeSecurityChecks(input?.checks),
    softbanCount: Math.max(0, Math.trunc(Number(input?.softbanCount) || 0)),
    updatedAt: typeof input?.updatedAt === 'string' ? input.updatedAt : null,
  };
}

/** Returns a valid automatic action, falling back to the old timeout behaviour. */
export function normalizeSecurityAction(value) {
  return SECURITY_ACTION_VALUES.includes(value) ? value : 'timeout';
}

/** Fills missing check values from the defaults, so old rows stay fully enabled. */
export function normalizeSecurityChecks(input) {
  const source = input && typeof input === 'object' ? input : {};
  return Object.fromEntries(
    SECURITY_CHECK_KEYS.map((key) => [
      key,
      source[key] === undefined ? DEFAULT_SECURITY_CHECKS[key] : Boolean(source[key]),
    ]),
  );
}
