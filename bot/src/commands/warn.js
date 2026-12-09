/**
 * /warn - stores a warning for a member.
 *
 * Who may run it is decided by the moderation access rules, not by a Discord
 * permission.
 */

import { PermissionsBitField, SlashCommandBuilder } from 'discord.js';
import { runWarnCommand } from '../lib/moderation/index.js';
import { warnAMemberAndAddAWarning, whyTheMemberIsWarnedShown } from '../lib/commands/messages.js';

export default {
  data: new SlashCommandBuilder()
    .setName('warn')
    .setDescription(warnAMemberAndAddAWarning)
    .addUserOption((option) =>
      option.setName('user').setDescription('The member to warn.').setRequired(true),
    )
    .addStringOption((option) =>
      option
        .setName('reason')
        .setDescription(whyTheMemberIsWarnedShown)
        .setMaxLength(512),
    )
    .setDefaultMemberPermissions(PermissionsBitField.Flags.ModerateMembers),

  async execute(interaction) {
    await runWarnCommand(interaction);
  },
};
