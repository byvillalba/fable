/**
 * Sentences that more than one area shows or returns.
 *
 * A sentence that two areas need lives here, so it reads the same everywhere.
 * The helpers at the end of the file build the sentences that only differ in a
 * permission name or an action.
 */

export const SERVER_REQUIRED = "A server is required.";
export const USER_REQUIRED = "A user is required.";
export const NOT_FOUND = "Not found.";
export const CHANNEL_NOT_FOUND = "Channel not found.";
export const CHANNEL_NOT_IN_SERVER = "The channel does not belong to the selected server.";
export const BOT_OFFLINE = "The bot is not connected to Discord yet.";
export const SERVER_NOT_FOUND = "Server not found. The bot is not a member of that server.";
export const MONITORING_NOT_READY = "Team monitoring is not ready yet.";
export const MEMBERS_LOAD_FAILED = "Could not load the members of this server.";
export const MEMBER_LIST_UNAVAILABLE = "The member list is unavailable right now.";
export const NO_SERVER_ACCESS = "You do not manage that server.";
export const SIGN_IN_REQUIRED = "Please sign in with Discord.";
export const ROLE_MENU_NOT_FOUND = "Role menu not found.";
export const SCHEDULED_MESSAGE_NOT_FOUND = "Scheduled message not found.";
export const SAVED_MODAL_NOT_FOUND = "Saved modal not found.";
export const APPLICATION_RULE_NOT_FOUND = "Application rule not found.";
export const ACTION_MESSAGE_NOT_FOUND = "Action message not found.";
export const ROLE_MENU_UNAVAILABLE = "That role menu is no longer available.";
export const NO_ROLES_FROM_MENU = "You do not have any roles from this menu.";
export const USER_ID_REQUIRED = "Enter a Discord user ID (only digits).";
export const INVITE_LOG_CHANNEL_REQUIRED = "Pick a log channel before enabling invite logging.";
export const MISSING_SEND_PERMISSION =
  'The bot is missing "View Channel" or "Send Messages" in that channel.';
export const USER_NOT_MEMBER = "That user is not a member of this server.";
export const TOO_MANY_COMPONENTS = "A component-based message can have at most 10 top-level components.";
export const COMPONENT_REQUIRED = "Add at least one component.";

/** A container needs at least one component. */
export const containerNeedsAtLeastOneComponent = 'A container needs at least one component.';
/** A dropdown option has no valid action. */
export const dropdownOptionHasNoValidAction = 'A dropdown option has no valid action.';
/** A link button needs a valid http(s) URL. */
export const linkButtonNeedsValidUrl = 'A link button needs a valid http(s) URL.';
/** Containers cannot be nested. */
export const containersCannotBeNested = 'Containers cannot be nested.';
/** Dropdown options can only run message actions. */
export const dropdownOptionsCanOnlyRunMessageActions = 'Dropdown options can only run message actions.';
/** Each role menu can only appear once in a message. */
export const eachRoleMenuCanOnlyAppearOnce = 'Each role menu can only appear once in a message.';
/** Review buttons cannot use the Link style. */
export const reviewButtonsCannotUseTheLinkStyle = 'Review buttons cannot use the Link style.';
/** That button action no longer exists. */
export const thatButtonActionNoLongerExists = 'That button action no longer exists.';
/** The uploaded files are larger than 20 MB in total. */
export const uploadedFilesAreLargerThan20MB = 'The uploaded files are larger than 20 MB in total.';

/** Both features sit in the moderation settings, so both sentences point there. */
export const MODERATION_DISABLED =
  "Moderation is disabled for this server. Turn it on in the moderation settings.";
export const WARNINGS_DISABLED =
  "Warnings are disabled for this server. Turn them on in the moderation settings.";

/** The modules that only the web dashboard offers. */
export const DASHBOARD_NEEDED =
  "Welcome, Invites, Moderation, Applications, Team, Logs and Message Layouts need the Fable Connect dashboard.";

/** `Fable needs the "Manage Messages" permission in that channel.` */
export function needPermission(permission, place = "in that channel") {
  return `Fable needs the "${permission}" permission ${place}.`;
}

/** `Fable needs "View Channel" and "Send Messages" in that channel.` */
export function needPermissions(...permissions) {
  const quoted = permissions.map((permission) => `"${permission}"`);
  const list =
    quoted.length <= 1 ? quoted.join('') : `${quoted.slice(0, -1).join(', ')} and ${quoted.at(-1)}`;
  return `Fable needs ${list} in that channel.`;
}

/** `You need the "Manage Server" permission to use /setup.` */
export function youNeedPermission(permission, action) {
  return `You need the "${permission}" permission to ${action}`;
}

/** `Only the server owner can manage the team link.` */
export function onlyServerOwner(action) {
  return `Only the server owner can ${action}`;
}

/** `Only the bot owner can open the admin dashboard.` */
export function onlyBotOwner(action) {
  return `Only the bot owner can ${action}`;
}
