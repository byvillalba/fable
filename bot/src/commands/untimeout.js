/**
 * /untimeout - removes an active timeout and writes the moderation log.
 *
 * The permission check and the log entry live in lib/core/modActions.js; this
 * file only declares the options.
 */

import { PermissionsBitField, SlashCommandBuilder } from 'discord.js';
import { runModCommand } from '../lib/core/modActions.js';
import {
  memberWhoseTimeoutShouldBeRemoved,
  removeAnActiveTimeoutFromAMember,
  whyTheTimeoutIsRemovedShown,
} from '../lib/commands/messages.js';

export default {
  data: new SlashCommandBuilder()
    .setName('untimeout')
    .setDescription(removeAnActiveTimeoutFromAMember)
    .addUserOption((option) =>
      option
        .setName('user')
        .setDescription(memberWhoseTimeoutShouldBeRemoved)
        .setRequired(true),
    )
    .addStringOption((option) =>
      option
        .setName('reason')
        .setDescription(whyTheTimeoutIsRemovedShown)
        .setMaxLength(512),
    )
    .setDefaultMemberPermissions(PermissionsBitField.Flags.ModerateMembers),

  async execute(interaction) {
    await runModCommand(interaction, 'untimeout');
  },
};
