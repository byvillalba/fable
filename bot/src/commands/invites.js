/**
 * /invites - how many members one person invited, and the top ten.
 *
 * The answer is private. Without a member the command shows your own invites
 * and the last member you invited.
 */

import { InteractionContextType, SlashCommandBuilder } from 'discord.js';
import { containerPayload } from '../lib/shared/embedV2.js';
import {
  inviteTrackingIsNotReadyTryAgain,
  invitesOfOneMemberOrYourOwn,
  invitesWorkInsideAServerOnly,
  memberLeaveItEmptyForYourOwn,
  noInvitedMemberIsStoredYet,
  noInvitesHaveBeenTrackedHereYet,
  showsHowManyMembersSomeoneInvited,
} from '../lib/commands/messages.js';

/** The leaderboard shows only this many entries. */
const LEADERBOARD_SIZE = 10;

/** A member name that stays readable when the member left the server. */
function displayName(guild, userId) {
  const member = guild?.members?.cache?.get?.(userId);
  const user = member?.user;
  if (user?.globalName || user?.username) return user.globalName || user.username;
  const known = guild?.client?.users?.cache?.get?.(userId);
  return known?.username ?? userId;
}

function formatDate(value) {
  const time = Date.parse(value);
  if (!Number.isFinite(time)) return '';
  return `<t:${Math.floor(time / 1000)}:R>`;
}

export default {
  data: new SlashCommandBuilder()
    .setName('invites')
    .setDescription(showsHowManyMembersSomeoneInvited)
    .setContexts(InteractionContextType.Guild)
    .addSubcommand((sub) =>
      sub
        .setName('user')
        .setDescription(invitesOfOneMemberOrYourOwn)
        .addUserOption((option) =>
          option
            .setName('member')
            .setDescription(memberLeaveItEmptyForYourOwn)
            .setRequired(false),
        ),
    )
    .addSubcommand((sub) =>
      sub.setName('top').setDescription('The 10 members with the most invites.'),
    ),

  async execute(interaction) {
    if (!interaction.inGuild()) {
      await interaction
        .reply(containerPayload(invitesWorkInsideAServerOnly, { tone: 'error' }))
        .catch(() => {});
      return;
    }

    const stats = interaction.client.stores?.inviteStats;
    if (!stats) {
      await interaction
        .reply(containerPayload(inviteTrackingIsNotReadyTryAgain, { tone: 'error' }))
        .catch(() => {});
      return;
    }

    const guild = interaction.guild;

    if (interaction.options.getSubcommand() === 'top') {
      const rows = stats.leaderboard(guild.id, 'all', LEADERBOARD_SIZE);
      const lines = ['## Invites: top 10'];
      if (!rows.length) {
        lines.push(noInvitesHaveBeenTrackedHereYet);
      } else {
        rows.forEach((row, index) => {
          const name = row.name || displayName(guild, row.userId);
          lines.push(`**${index + 1}.** ${name} — **${row.invites}**`);
        });
      }
      await interaction
        .reply(containerPayload(lines.join('\n'), { tone: 'info' }))
        .catch(() => {});
      return;
    }

    const picked = interaction.options.getUser('member') ?? interaction.user;
    const total = stats.totalFor(guild.id, picked.id);
    const last = stats.lastInvitedBy(guild.id, picked.id);

    const lines = [
      '## Invites',
      picked.id === interaction.user.id
        ? `You invited **${total}** ${total === 1 ? 'member' : 'members'}.`
        : `**${displayName(guild, picked.id)}** invited **${total}** ${total === 1 ? 'member' : 'members'}.`,
    ];

    if (last) {
      const when = formatDate(last.joinedAt);
      lines.push(
        `Last invited: ${displayName(guild, last.memberId)}${when ? ` (${when})` : ''}.`,
      );
    } else {
      lines.push(noInvitedMemberIsStoredYet);
    }

    await interaction
      .reply(containerPayload(lines.join('\n'), { tone: 'info' }))
      .catch(() => {});
  },
};
