/**
 * /warnings - lists or clears the warnings of a member.
 *
 * Requires ModerateMembers; it is the only command that sets a default
 * permission.
 */

import { PermissionsBitField, SlashCommandBuilder } from 'discord.js';
import { runWarningsCommand } from '../lib/moderation/index.js';
import { showAMemberSActiveWarnings } from '../lib/commands/messages.js';

export default {
  data: new SlashCommandBuilder()
    .setName('warnings')
    .setDescription(showAMemberSActiveWarnings)
    .addUserOption((option) =>
      option.setName('user').setDescription('The member to check.').setRequired(true),
    )
    .setDefaultMemberPermissions(PermissionsBitField.Flags.ModerateMembers),

  async execute(interaction) {
    await runWarningsCommand(interaction);
  },
};
