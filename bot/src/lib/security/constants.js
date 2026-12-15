/**
 * Fixed values of the security feature.
 *
 * The timeouts, the action names and the panel id live here so the checks, the
 * enforcer and the dashboard agree on one spelling.
 */

/** The channel message button that explains the trap channel. */
export const CANDY_INFO_ID = 'security:candy:info';

/** Accounts younger than this are treated as new when they join. */
export const NEW_ACCOUNT_MAX_AGE_MS = 30 * 60 * 1000;

/** Every automatic security timeout lasts 30 minutes. */
export const SECURITY_TIMEOUT_MS = 30 * 60 * 1000;

export const SECURITY_TIMEOUT_SECONDS = SECURITY_TIMEOUT_MS / 1000;

/** The actions a spam-protection check can apply. */
export const SECURITY_ACTION_VALUES = Object.freeze(['timeout', 'kick', 'ban']);

/** The independently selectable spam-protection checks. */
export const SECURITY_CHECK_KEYS = Object.freeze([
  'newAccount',
  'firstMessageImages',
  'duplicateMessages',
]);

/** Existing servers keep the checks they had before the checks became optional. */
export const DEFAULT_SECURITY_CHECKS = Object.freeze({
  newAccount: true,
  firstMessageImages: true,
  duplicateMessages: true,
});

export const ACTION_NAMES = Object.freeze({ timeout: 'time out', kick: 'kick', ban: 'ban' });

export const ACTION_PAST_TENSE = Object.freeze({ timeout: 'Timed out', kick: 'Kicked', ban: 'Banned' });

export const ACTION_DM_TEXT = Object.freeze({
  timeout: 'timed out for 30 minutes',
  kick: 'kicked',
  ban: 'banned',
});

/** The duplicate-message window, in milliseconds. */
export const DUPLICATE_WINDOW_MS = 5_000;

/** How long after joining the first-message image check still applies. */
export const NEW_MEMBER_WINDOW_MS = 30 * 60 * 1000;

/** Discord deletes at most the last seven days of messages with a ban. */
export const SOFTBAN_DELETE_SECONDS = 7 * 24 * 60 * 60;

export const MAX_ID_LENGTH = 32;

export const IMAGE_EXTENSION = /\.(png|jpe?g|gif|webp|avif|bmp|tiff?)$/i;

export const DEFAULT_SECURITY = Object.freeze({
  guildId: '',
  enabled: false,
  candyEnabled: false,
  candyChannelId: '',
  candyLogChannelId: '',
  candyMessageId: '',
  spamAction: 'timeout',
  checks: DEFAULT_SECURITY_CHECKS,
  softbanCount: 0,
  updatedAt: null,
});
