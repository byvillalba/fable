/**
 * The sentences of the security checks.
 *
 * Kept next to the feature, so a wording change happens in one file.
 */

/** Account is less than 30 minutes old. */
export const accountIsLessThan30MinutesOld = 'Account is less than 30 minutes old.';
/** Automatic security action. */
export const automaticSecurityAction = 'Automatic security action.';
/** Automatic security: posted in the Free Candy for Spammers channel. */
export const automaticSecurityPostedInTheFreeCandy = 'Automatic security: posted in the Free Candy for Spammers channel.';
/** Automatic security: softban finished, the account is unbanned immediately. */
export const securitySoftbanDone = 'Automatic security: softban finished, the account is unbanned immediately.';
/** The headline of the trap-channel panel, in capital letters. */
export const doNotSendMessagesInThisChannel = 'DO NOT SEND MESSAGES IN THIS CHANNEL';
/** The short explanation under the headline of the trap-channel panel. */
export const trapChannelNote =
  'This channel catches spam bots. They post their adverts and links here, away from the ' +
  'normal channels. **Every message you send here causes an immediate softban.**';
/** What is this exactly? */
export const whatIsThisExactly = 'What is this exactly?';
/** The long answer behind the button of the trap-channel panel. */
export const trapChannelExplanation =
  'This channel is not for normal talk. Fable watches it, and it is a trap for spam bots ' +
  'and for accounts that were taken over.\n\n' +
  'Bots and stolen accounts post adverts and links here without reading the channel. ' +
  'One message is enough:\n' +
  '- Fable bans the account.\n' +
  '- Fable deletes its messages from the last 7 days.\n' +
  '- Fable unbans the account right away.\n\n' +
  'A ban is used because a kick cannot delete messages. The unban means the account is ' +
  'not blocked forever: after the owner has secured it again, the member can join the ' +
  'server again.';
/** First message contained two or more images. */
export const firstMessageContainedTwoOrMoreImages = 'First message contained two or more images.';
/** Posted in the Free Candy for Spammers channel. */
export const postedInTheFreeCandyForSpammers = 'Posted in the Free Candy for Spammers channel.';
/** Sent the same message in two or more channels within 5 seconds. */
export const sentTheSameMessageInTwo = 'Sent the same message in two or more channels within 5 seconds.';
/** Softban: the automatic unban failed. Unban the member manually. */
export const softbanTheAutomaticUnbanFailedUnban = 'Softban: the automatic unban failed. Unban the member manually.';
/** Softban: the member was unbanned immediately after the ban deleted their messages. */
export const softbanMemberUnbanned = 'Softban: the member was unbanned immediately after the ban deleted their messages.';
/** The trap channel is not available. */
export const trapChannelIsNotAvailable = 'The trap channel is not available.';
/** You posted in a channel that is only used to catch spam bots. Your messages from the last 7 days were deleted and you were unbanned automatically. */
export const youPostedInAChannelThatIs = 'You posted in a channel that is only used to catch spam bots. Your messages from the last 7 days were deleted and you were unbanned automatically.';
