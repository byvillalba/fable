/**
 * /report - reports a member to the team.
 *
 * The command only picks the member. The reason is typed in a modal, so the
 * report keeps a text that the reporter can write in peace.
 */

import { InteractionContextType, SlashCommandBuilder } from 'discord.js';
import { openReportModal } from '../lib/moderation/report.js';
import { containerPayload } from '../lib/shared/embedV2.js';
import {
  memberYouWantToReport,
  pickTheMemberYouWantToReport,
  reportsAMemberToTheTeam,
  reportsWorkInsideAServerOnly,
  youCannotReportABot,
  youCannotReportYourself,
} from '../lib/commands/messages.js';

export default {
  data: new SlashCommandBuilder()
    .setName('report')
    .setDescription(reportsAMemberToTheTeam)
    .setContexts(InteractionContextType.Guild)
    .addUserOption((option) =>
      option
        .setName('member')
        .setDescription(memberYouWantToReport)
        .setRequired(true),
    ),

  async execute(interaction) {
    if (!interaction.inGuild()) {
      await interaction
        .reply(containerPayload(reportsWorkInsideAServerOnly, { tone: 'error' }))
        .catch(() => {});
      return;
    }

    const member = interaction.options.getUser('member');
    if (!member) {
      await interaction
        .reply(containerPayload(pickTheMemberYouWantToReport, { tone: 'error' }))
        .catch(() => {});
      return;
    }
    if (member.bot) {
      await interaction
        .reply(containerPayload(youCannotReportABot, { tone: 'error' }))
        .catch(() => {});
      return;
    }
    if (member.id === interaction.user.id) {
      await interaction
        .reply(containerPayload(youCannotReportYourself, { tone: 'error' }))
        .catch(() => {});
      return;
    }

    await openReportModal(interaction, member);
  },
};
