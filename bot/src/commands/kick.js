/**
 * /kick - kicks a member and writes the moderation log.
 *
 * The permission check and the log entry live in lib/core/modActions.js; this
 * file only declares the options.
 */

import { PermissionsBitField, SlashCommandBuilder } from 'discord.js';
import { runModCommand } from '../lib/core/modActions.js';
import { kickAMemberFromThisServer, whyTheMemberIsKickedShown } from '../lib/commands/messages.js';

export default {
  data: new SlashCommandBuilder()
    .setName('kick')
    .setDescription(kickAMemberFromThisServer)
    .addUserOption((option) =>
      option.setName('user').setDescription('The member to kick.').setRequired(true),
    )
    .addStringOption((option) =>
      option
        .setName('reason')
        .setDescription(whyTheMemberIsKickedShown)
        .setMaxLength(512),
    )
    .setDefaultMemberPermissions(PermissionsBitField.Flags.KickMembers),

  async execute(interaction) {
    await runModCommand(interaction, 'kick');
  },
};
