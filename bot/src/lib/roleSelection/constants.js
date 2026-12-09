import { MessageFlags, PermissionsBitField } from 'discord.js';
import { roleMenuResultContainer } from './interactions.js';

/** How many reusable role menus one server may have. */
export const MAX_ROLE_MENUS = 5;

/** Discord allows at most 25 options in a string select menu. */
export const MAX_ROLE_OPTIONS = 25;

/** One option can assign up to this many roles at once. */
export const MAX_ROLES_PER_OPTION = 3;

/** Custom-id prefix for a posted role menu. */
export const ROLE_MENU_PREFIX = 'rolesel';

/** Select value of the optional "Remove All" choice. */
export const ROLE_MENU_REMOVE_ALL_VALUE = '__remove_all__';

export const REMOVE_ALL_MODES = ['none', 'button', 'dropdown'];

export const REMOVE_ALL_POSITIONS = ['top', 'bottom'];

export const DEFAULT_REMOVE_ALL_LABEL = 'Remove All';

export const MAX_TITLE = 80;

export const MAX_DESCRIPTION = 500;

export const MAX_LABEL = 100;

export const MAX_OPTION_DESCRIPTION = 100;

export const MAX_EMOJI = 64;

export const MAX_SELECT_OPTIONS = 25;

/**
 * Permissions that can affect the whole server. These are warnings, not a
 * reason to reject a role: a server may deliberately make a self-assignable
 * role powerful. The labels match Discord's role editor.
 */
export const DANGEROUS_PERMISSIONS = Object.freeze([
  ['Administrator', PermissionsBitField.Flags.Administrator],
  ['Ban Members', PermissionsBitField.Flags.BanMembers],
  ['Kick Members', PermissionsBitField.Flags.KickMembers],
  ['Manage Roles', PermissionsBitField.Flags.ManageRoles],
  ['Manage Server', PermissionsBitField.Flags.ManageGuild],
  ['Manage Channels', PermissionsBitField.Flags.ManageChannels],
  ['Manage Webhooks', PermissionsBitField.Flags.ManageWebhooks],
  ['Mention Everyone', PermissionsBitField.Flags.MentionEveryone],
  ['Moderate Members', PermissionsBitField.Flags.ModerateMembers],
]);

export async function editRoleMenuResult(interaction, result) {
  await interaction.editReply({
    components: [roleMenuResultContainer(result)],
    flags: MessageFlags.Ephemeral | MessageFlags.IsComponentsV2,
  });
}
