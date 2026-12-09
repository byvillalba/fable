/**
 * /help - lists the commands of Fable.
 *
 * The list is private and has two views: the commands for everyone, and the
 * commands for the team. Commands of a switched-off module stay hidden.
 */

import { InteractionContextType, SlashCommandBuilder } from 'discord.js';
import { buildHelpPayload } from '../lib/help/index.js';
import { setupReplyPayload } from '../lib/setup/replies.js';
import {
  helpWorksInsideAServerOnly,
  listsTheCommandsOfFableAndWhat,
} from '../lib/commands/messages.js';

export default {
  data: new SlashCommandBuilder()
    .setName('help')
    .setDescription(listsTheCommandsOfFableAndWhat)
    .setContexts(InteractionContextType.Guild),

  async execute(interaction) {
    if (!interaction.inGuild()) {
      await interaction
        .reply(setupReplyPayload(helpWorksInsideAServerOnly, { tone: 'error' }))
        .catch(() => {});
      return;
    }

    const payload = buildHelpPayload({
      view: 'all',
      stores: interaction.client.stores,
      guildId: interaction.guildId,
      member: interaction.member,
    });
    await interaction.reply(payload).catch(() => {});
  },
};
