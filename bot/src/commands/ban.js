/**
 * /ban - bans a member and writes the moderation log.
 *
 * The permission check and the log entry live in lib/core/modActions.js; this
 * file only declares the options.
 */

import { PermissionsBitField, SlashCommandBuilder } from 'discord.js';
import { runModCommand } from '../lib/core/modActions.js';
import { DELETE_MESSAGE_CHOICES } from '../lib/moderation/index.js';
import {
  banAUserFromThisServer,
  deleteRecentMessagesFromThisUserDefault,
  whyTheUserIsBannedShown,
} from '../lib/commands/messages.js';

export default {
  data: new SlashCommandBuilder()
    .setName('ban')
    .setDescription(banAUserFromThisServer)
    .addUserOption((option) =>
      option.setName('user').setDescription('The user to ban.').setRequired(true),
    )
    .addStringOption((option) =>
      option
        .setName('reason')
        .setDescription(whyTheUserIsBannedShown)
        .setMaxLength(512),
    )
    .addIntegerOption((option) =>
      option
        .setName('delete_messages')
        .setDescription(deleteRecentMessagesFromThisUserDefault)
        .addChoices(...DELETE_MESSAGE_CHOICES),
    )
    .setDefaultMemberPermissions(PermissionsBitField.Flags.BanMembers),

  async execute(interaction) {
    await runModCommand(interaction, 'ban');
  },
};
