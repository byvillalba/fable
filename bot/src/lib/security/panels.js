import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  MessageFlags,
  TextDisplayBuilder,
} from 'discord.js';
import { CANDY_INFO_ID } from './constants.js';
import {
  doNotSendMessagesInThisChannel,
  trapChannelNote,
  trapChannelExplanation,
  whatIsThisExactly,
} from './messages.js';

/** A stored counter as a whole number of at least zero. */
function count(value) {
  return Math.max(0, Math.trunc(Number(value) || 0));
}

/**
 * The Components V2 message that sits in the trap channel.
 *
 * It has no accent colour on purpose: the channel is a warning, not a card.
 * The button carries the counter and opens the explanation.
 */
export function candyPanelContainer({ softbans = 0 } = {}) {
  const container = new ContainerBuilder();
  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(
      `# ${doNotSendMessagesInThisChannel}\n${trapChannelNote}`,
    ),
  );
  container.addActionRowComponents(
    new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(CANDY_INFO_ID)
        .setLabel(`Bans: ${count(softbans)}`)
        .setStyle(ButtonStyle.Secondary),
    ),
  );
  return container;
}

/** The ephemeral explanation and statistics behind the button. */
export function candyInfoPayload({ softbans = 0 } = {}) {
  const container = new ContainerBuilder();
  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(
      `## ${whatIsThisExactly}\n` +
        `${trapChannelExplanation}\n\n` +
        `**Bans from this channel so far:** ${count(softbans)}`,
    ),
  );
  return {
    flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
    components: [container],
  };
}

/** Whether an interaction belongs to the trap-channel button. */
export function isCandyInfoInteraction(interaction) {
  return Boolean(interaction?.isButton?.() && interaction.customId === CANDY_INFO_ID);
}
