/**
 * /cleanup - deletes the messages of one channel.
 *
 * The command removes member messages and bot messages alike. One run deletes
 * at most 100 messages. Recent messages go in one bulk delete; older messages
 * are deleted one by one, because Discord keeps messages older than 14 days out
 * of a bulk delete.
 */

import {
  ChannelType,
  InteractionContextType,
  PermissionsBitField,
  SlashCommandBuilder,
} from 'discord.js';
import { containerPayload } from '../lib/shared/embedV2.js';
import {
  channelIsClean,
  channelToCleanLeaveItEmpty,
  cleanupWorksInsideAServerOnly,
  fableCouldNotReadTheMessages,
  pickATextChannelOfThisServer,
} from '../lib/commands/messages.js';
import { needPermissions, youNeedPermission } from '../lib/shared/messages.js';

/** One run never deletes more than this many messages. */
export const MAX_CLEANUP_MESSAGES = 100;

/** Discord removes messages older than this age only one by one. */
const BULK_DELETE_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;

/** True for a channel where Fable can read and delete messages. */
export function isCleanableChannel(channel) {
  if (!channel) return false;
  return [
    ChannelType.GuildText,
    ChannelType.GuildAnnouncement,
    ChannelType.PublicThread,
    ChannelType.PrivateThread,
    ChannelType.AnnouncementThread,
  ].includes(channel.type);
}

/** The messages of a channel, newest first, at most `limit` of them. */
export async function fetchMessages(channel, limit = MAX_CLEANUP_MESSAGES) {
  const size = Math.min(MAX_CLEANUP_MESSAGES, Math.max(1, Number(limit) || MAX_CLEANUP_MESSAGES));
  const messages = await channel.messages.fetch({ limit: size });
  return [...messages.values()].slice(0, size);
}

/**
 * Deletes the fetched messages and returns how many went away.
 *
 * Recent messages use one bulk delete, so Discord counts them as one action.
 * Older messages are deleted one by one and a failure does not stop the run.
 */
export async function deleteMessages(channel, messages, now = Date.now()) {
  const recent = messages.filter((message) => now - message.createdTimestamp < BULK_DELETE_MAX_AGE_MS);
  const old = messages.filter((message) => now - message.createdTimestamp >= BULK_DELETE_MAX_AGE_MS);

  let deleted = 0;
  if (recent.length) {
    try {
      const removed = await channel.bulkDelete(recent, true);
      deleted += removed?.size ?? recent.length;
    } catch (error) {
      console.warn('[cleanup] Could not delete the recent messages:', error.message);
    }
  }

  for (const message of old) {
    try {
      await message.delete();
      deleted += 1;
    } catch (error) {
      // A message that is already gone needs no second try.
      if (error?.code !== 10008) {
        console.warn('[cleanup] Could not delete an old message:', error.message);
      }
    }
  }

  return deleted;
}

export default {
  data: new SlashCommandBuilder()
    .setName('cleanup')
    .setDescription(`Deletes up to ${MAX_CLEANUP_MESSAGES} messages in a channel.`)
    .setContexts(InteractionContextType.Guild)
    .setDefaultMemberPermissions(PermissionsBitField.Flags.ManageMessages)
    .addChannelOption((option) =>
      option
        .setName('channel')
        .setDescription(channelToCleanLeaveItEmpty)
        .addChannelTypes(
          ChannelType.GuildText,
          ChannelType.GuildAnnouncement,
          ChannelType.PublicThread,
          ChannelType.PrivateThread,
          ChannelType.AnnouncementThread,
        )
        .setRequired(false),
    ),

  async execute(interaction) {
    if (!interaction.inGuild()) {
      await interaction
        .reply(containerPayload(cleanupWorksInsideAServerOnly, { tone: 'error' }))
        .catch(() => {});
      return;
    }

    if (!interaction.memberPermissions?.has(PermissionsBitField.Flags.ManageMessages)) {
      await interaction
        .reply(
          containerPayload(youNeedPermission('Manage Messages', 'clean a channel'), {
            tone: 'error',
          }),
        )
        .catch(() => {});
      return;
    }

    const picked = interaction.options.getChannel('channel') ?? interaction.channel;
    if (!isCleanableChannel(picked) || picked.guildId !== interaction.guildId) {
      await interaction
        .reply(
          containerPayload(pickATextChannelOfThisServer, {
            tone: 'error',
          }),
        )
        .catch(() => {});
      return;
    }

    const permissions = picked.permissionsFor(interaction.client.user);
    const missing = [
      PermissionsBitField.Flags.ViewChannel,
      PermissionsBitField.Flags.ReadMessageHistory,
      PermissionsBitField.Flags.ManageMessages,
    ].filter((flag) => !permissions?.has(flag));
    if (missing.length) {
      await interaction
        .reply(
          containerPayload(
            needPermissions('View Channel', 'Read Message History', 'Manage Messages'),
            { tone: 'error' },
          ),
        )
        .catch(() => {});
      return;
    }

    // Deleting the command's own message would leave no answer behind.
    await interaction
      .reply(containerPayload(`Cleaning <#${picked.id}> …`, { tone: 'info' }))
      .catch(() => {});

    let deleted = 0;
    try {
      const messages = await fetchMessages(picked, MAX_CLEANUP_MESSAGES);
      deleted = await deleteMessages(picked, messages);
    } catch (error) {
      console.warn('[cleanup] Could not read the messages of a channel:', error.message);
      await interaction
        .editReply(
          containerPayload(
            fableCouldNotReadTheMessages,
            { tone: 'error' },
          ),
        )
        .catch(() => {});
      return;
    }

    const lines = [
      deleted === 1
        ? `Deleted **1** message in <#${picked.id}>.`
        : `Deleted **${deleted}** messages in <#${picked.id}>.`,
      deleted >= MAX_CLEANUP_MESSAGES
        ? `One run deletes at most ${MAX_CLEANUP_MESSAGES} messages. Run the command again for the rest.`
        : channelIsClean,
    ];

    await interaction
      .editReply(
        containerPayload(lines.join('\n'), {
          tone: deleted >= MAX_CLEANUP_MESSAGES ? 'warning' : 'success',
        }),
      )
      .catch(() => {});
  },
};
