import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  SeparatorBuilder,
  TextDisplayBuilder,
} from 'discord.js';
import { COLORS } from '../shared/colors.js';
import { containerPayload } from '../shared/embedV2.js';
import { CANDY_INFO_ID } from './constants.js';
import { doNotSendMessagesInThisChannel } from './messages.js';

/** The Components V2 message that sits in the trap channel. */
export function candyPanelContainer(count) {
  const container = new ContainerBuilder();
  container.setAccentColor(COLORS.warning);
  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(doNotSendMessagesInThisChannel),
  );
  container.addSeparatorComponents(new SeparatorBuilder().setDivider(true));
  container.addActionRowComponents(
    new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(CANDY_INFO_ID)
        .setLabel(`Bans (${Math.max(0, Math.trunc(Number(count) || 0))})`)
        .setStyle(ButtonStyle.Danger),
    ),
  );
  return container;
}

/** The ephemeral explanation shown when the Bans button is clicked. */
export function candyInfoPayload(count) {
  const total = Math.max(0, Math.trunc(Number(count) || 0));
  return containerPayload(
    `## Free Candy for Spammers\n` +
      'This channel is a trap for spam bots. Every message posted here triggers a softban: ' +
      'Fable bans the author, deletes their messages from the last 7 days, then unbans the ' +
      'account immediately. A ban is used because a kick cannot delete messages.\n\n' +
      `**Softbans so far:** ${total}`,
    { ephemeral: true, tone: 'info' },
  );
}

/** Whether an interaction belongs to the trap-channel button. */
export function isCandyInfoInteraction(interaction) {
  return Boolean(interaction?.isButton?.() && interaction.customId === CANDY_INFO_ID);
}
