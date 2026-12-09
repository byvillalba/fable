/**
 * The /report flow: a member is picked in the command, the reason is typed in a
 * modal, and the answer goes to the report channel of the server.
 *
 * The report channel is separate from the moderation log channel, so reports do
 * not mix with ban, kick and timeout entries.
 */

import { ActionRowBuilder, ModalBuilder, TextInputBuilder, TextInputStyle } from 'discord.js';
import { containerPayload } from '../shared/embedV2.js';
import {
  reportChannelIsNotReachableRightNow,
  thankYouTheTeamHasYourReport,
  thisServerHasNoReportChannelYet,
  whyDoYouReportThisMember,
} from './messages.js';

/** The prefix of the modal custom ID; the two Discord IDs follow it. */
export const REPORT_MODAL_PREFIX = 'report:submit:';

/** The modal custom ID of one report. */
export function reportModalId(guildId, memberId) {
  return `${REPORT_MODAL_PREFIX}${guildId}:${memberId}`;
}

/** True for the modal of this feature. */
export function isReportModal(interaction) {
  return String(interaction?.customId ?? '').startsWith(REPORT_MODAL_PREFIX);
}

/** Opens the reason modal for one member. */
export async function openReportModal(interaction, member) {
  const modal = new ModalBuilder()
    .setCustomId(reportModalId(interaction.guildId, member.id))
    .setTitle(`Report ${member.user?.username ?? 'a member'}`.slice(0, 45))
    .addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('reason')
          .setLabel(whyDoYouReportThisMember)
          .setStyle(TextInputStyle.Paragraph)
          .setMinLength(5)
          .setMaxLength(1000)
          .setRequired(true),
      ),
    );

  await interaction.showModal(modal);
}

/** Sends the report and answers the member who wrote it. */
export async function handleReportModal(interaction, stores) {
  const [, , guildId, memberId] = String(interaction.customId).split(':');
  const config = stores.moderation.stateFor(guildId);
  const channelId = config.reportChannelId ?? '';
  const reason = String(interaction.fields.getTextInputValue('reason') ?? '')
    .trim()
    .slice(0, 1000);

  if (!channelId) {
    await interaction
      .reply(
        containerPayload(thisServerHasNoReportChannelYet, {
          ephemeral: true,
          tone: 'error',
        }),
      )
      .catch(() => {});
    return;
  }

  const channel = await interaction.client.channels.fetch(channelId).catch(() => null);
  if (!channel?.isTextBased?.()) {
    await interaction
      .reply(
        containerPayload(reportChannelIsNotReachableRightNow, {
          ephemeral: true,
          tone: 'error',
        }),
      )
      .catch(() => {});
    return;
  }

  const lines = [
    '## New report',
    `**Reported member:** <@${memberId}>`,
    `**Reported by:** <@${interaction.user.id}>`,
    '',
    '**Reason**',
    reason,
  ];

  await channel
    .send({
      ...containerPayload(lines.join('\n'), { ephemeral: false, tone: 'warning' }),
      allowedMentions: { parse: [] },
    })
    .catch(() => null);

  await interaction
    .reply(
      containerPayload(thankYouTheTeamHasYourReport, {
        ephemeral: true,
        tone: 'success',
      }),
    )
    .catch(() => {});
}
