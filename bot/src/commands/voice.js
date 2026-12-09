/**
 * /voice - the temporary voice channel of a member.
 *
 * `create` makes a channel, `lock` and `unlock` change who may join it, and
 * `limit` sets how many members it takes. A full channel locks itself and opens
 * again when a member leaves.
 */

import { InteractionContextType, SlashCommandBuilder } from 'discord.js';
import {
  createsATemporaryVoiceChannelAndMoves,
  from0To990Removes,
  setsHowManyMembersYourChannelTakes,
  yourOwnTemporaryVoiceChannel,
} from '../lib/commands/messages.js';

/** Discord accepts a member limit from 0 to 99; 0 means no limit. */
const MAX_USER_LIMIT = 99;

export default {
  data: new SlashCommandBuilder()
    .setName('voice')
    .setDescription(yourOwnTemporaryVoiceChannel)
    .setContexts(InteractionContextType.Guild)
    .addSubcommand((sub) =>
      sub
        .setName('create')
        .setDescription(createsATemporaryVoiceChannelAndMoves),
    )
    .addSubcommand((sub) =>
      sub.setName('lock').setDescription('Locks your channel so nobody else can join.'),
    )
    .addSubcommand((sub) =>
      sub.setName('unlock').setDescription('Opens your channel again.'),
    )
    .addSubcommand((sub) =>
      sub
        .setName('limit')
        .setDescription(setsHowManyMembersYourChannelTakes)
        .addIntegerOption((option) =>
          option
            .setName('members')
            .setDescription(from0To990Removes)
            .setMinValue(0)
            .setMaxValue(MAX_USER_LIMIT)
            .setRequired(true),
        ),
    ),

  async execute(interaction) {
    const manager = interaction.client.voiceChannels;
    const subcommand = interaction.options.getSubcommand();

    if (subcommand === 'lock') {
      await manager.setLockFromInteraction(interaction, true);
      return;
    }
    if (subcommand === 'unlock') {
      await manager.setLockFromInteraction(interaction, false);
      return;
    }
    if (subcommand === 'limit') {
      await manager.setLimitFromInteraction(interaction, interaction.options.getInteger('members'));
      return;
    }

    await manager.createFromInteraction(interaction);
  },
};
