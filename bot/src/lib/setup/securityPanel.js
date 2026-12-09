/**
 * The identifiers of the spam-protection controls inside /setup.
 *
 * The panel markup lives in `panels.js`; this file only names the controls, so
 * the handler and the panel cannot drift apart.
 */

import {
  imageInTheFirstMessage,
  membersWhoseAccountIsYoungerThan30,
  sameMessageInSeveralChannelsWithinFive,
} from './messages.js';

/** The custom IDs of the panel controls. */
export const SECURITY_PANEL_IDS = Object.freeze({
  prefix: 'setup:sec:',
  newAccount: 'setup:sec:new-account',
  firstImages: 'setup:sec:first-images',
  duplicates: 'setup:sec:duplicates',
  action: 'setup:sec:action',
});

/** One entry per security check: the stored key and its button. */
export const SECURITY_CHECK_BUTTONS = Object.freeze([
  {
    key: 'newAccount',
    customId: SECURITY_PANEL_IDS.newAccount,
    label: 'New Accounts',
    hint: membersWhoseAccountIsYoungerThan30,
  },
  {
    key: 'firstMessageImages',
    customId: SECURITY_PANEL_IDS.firstImages,
    label: 'First Message Images',
    hint: imageInTheFirstMessage,
  },
  {
    key: 'duplicateMessages',
    customId: SECURITY_PANEL_IDS.duplicates,
    label: 'Repeated Messages',
    hint: sameMessageInSeveralChannelsWithinFive,
  },
]);

/** The dropdown entries, in the order the dashboard shows them. */
export const SECURITY_ACTION_CHOICES = Object.freeze([
  { value: 'timeout', label: 'Timeout for 30 minutes' },
  { value: 'kick', label: 'Kick the member' },
  { value: 'ban', label: 'Ban the member' },
]);

/** True for a custom ID of this panel. */
export function isSetupSecurityId(customId) {
  return String(customId ?? '').startsWith(SECURITY_PANEL_IDS.prefix);
}

/** The check button that belongs to a custom ID, if any. */
export function securityCheckFor(customId) {
  return SECURITY_CHECK_BUTTONS.find((entry) => entry.customId === customId) ?? null;
}
