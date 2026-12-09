/**
 * Public exports for the security area. Import this file from outside the folder.
 */
export { CANDY_INFO_ID, DEFAULT_SECURITY_CHECKS, DUPLICATE_WINDOW_MS, NEW_ACCOUNT_MAX_AGE_MS, NEW_MEMBER_WINDOW_MS, SECURITY_ACTION_VALUES, SECURITY_CHECK_KEYS, SECURITY_TIMEOUT_MS, SECURITY_TIMEOUT_SECONDS, SOFTBAN_DELETE_SECONDS } from './constants.js';
export { countImageAttachments, isNewAccount, messageFingerprint, normalizeSecurityAction, normalizeSecurityChecks } from './checks.js';
export { CrossChannelTracker } from './tracker.js';
export { SecurityStore } from './store.js';
export { candyInfoPayload, candyPanelContainer, isCandyInfoInteraction } from './panels.js';
export { SecurityEnforcer } from './enforcer.js';
