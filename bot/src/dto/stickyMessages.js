/**
 * The sticky message settings plus the permissions Fable needs in the channel.
 */

import { PermissionsBitField } from 'discord.js';

/** Settings plus whether Fable may send and remove messages in the selected channel. */
export function stickyMessagePayload(context, guild) {
  const config = context.stickyMessages.get(guild.id);
  const channel = config.channelId ? guild.channels.cache.get(config.channelId) : null;
  // A deleted channel has no permissions of its own; the server-level answer is
  // then the only hint the dashboard can show.
  const permissions = channel?.permissionsFor
    ? channel.permissionsFor(guild.members.me)
    : guild.members.me?.permissions;

  return {
    guildId: config.guildId,
    enabled: config.enabled,
    channelId: config.channelId,
    messageId: config.messageId,
    part: config.part,
    updatedAt: config.updatedAt,
    capabilities: {
      sendMessages: Boolean(permissions?.has(PermissionsBitField.Flags.SendMessages)),
      manageMessages: Boolean(permissions?.has(PermissionsBitField.Flags.ManageMessages)),
    },
  };
}
