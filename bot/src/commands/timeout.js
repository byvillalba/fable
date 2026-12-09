/**
 * /timeout - times a member out and writes the moderation log.
 *
 * The permission check and the log entry live in lib/core/modActions.js; this
 * file only declares the options.
 */

import { PermissionsBitField, SlashCommandBuilder } from 'discord.js';
import { runModCommand } from '../lib/core/modActions.js';
import { TIMEOUT_CHOICES } from '../lib/moderation/index.js';
import {
  howLongTheMemberIsTimedOut,
  timeOutAMemberForAWhile,
  whyTheMemberIsTimedOutShown,
} from '../lib/commands/messages.js';

export default {
  data: new SlashCommandBuilder()
    .setName('timeout')
    .setDescription(timeOutAMemberForAWhile)
    .addUserOption((option) =>
      option.setName('user').setDescription('The member to time out.').setRequired(true),
    )
    .addIntegerOption((option) =>
      option
        .setName('duration')
        .setDescription(howLongTheMemberIsTimedOut)
        .setRequired(true)
        .addChoices(...TIMEOUT_CHOICES),
    )
    .addStringOption((option) =>
      option
        .setName('reason')
        .setDescription(whyTheMemberIsTimedOutShown)
        .setMaxLength(512),
    )
    .setDefaultMemberPermissions(PermissionsBitField.Flags.ModerateMembers),

  async execute(interaction) {
    await runModCommand(interaction, 'timeout');
  },
};
