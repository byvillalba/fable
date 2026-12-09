/**
 * /setup - one command that sets up a Fable module step by step.
 *
 * The command opens a private module list. The settings live in the panel's
 * dropdowns, so an ordinary member only ever sees this one command. The
 * dashboard decides who may use it: with no role picked, only members with
 * "Manage Server" pass.
 */

import { InteractionContextType, SlashCommandBuilder } from 'discord.js';
import { canUseSetup, setupRefusal } from '../lib/setup/access.js';
import { menuPayload } from '../lib/setup/panels.js';
import { setupReplyPayload } from '../lib/setup/replies.js';
import {
  setUpAFableModuleStepBy,
  setupCommandWorksInsideAServerOnly,
} from '../lib/commands/messages.js';

export default {
  data: new SlashCommandBuilder()
    .setName('setup')
    .setDescription(setUpAFableModuleStepBy)
    .setContexts(InteractionContextType.Guild),

  async execute(interaction) {
    const settings = interaction.client.settings?.get(interaction.guildId);

    if (!interaction.inGuild()) {
      await interaction
        .reply(setupReplyPayload(setupCommandWorksInsideAServerOnly, { tone: 'error' }))
        .catch(() => {});
      return;
    }

    if (!canUseSetup({ member: interaction.member, settings })) {
      await interaction
        .reply(setupReplyPayload(setupRefusal(settings, interaction.guild), { tone: 'error' }))
        .catch(() => {});
      return;
    }

    await interaction.reply(menuPayload()).catch(() => {});
  },
};
