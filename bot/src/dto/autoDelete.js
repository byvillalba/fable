/**
 * The auto delete settings plus the permission Fable needs in that channel.
 */

import { PermissionsBitField } from 'discord.js';

/** Settings plus whether Fable may delete messages in the selected channel. */
export function autoDeletePayload(context, guild) {
  const config = context.autoDelete.get(guild.id);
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
    updatedAt: config.updatedAt,
    capabilities: {
      manageMessages: Boolean(permissions?.has(PermissionsBitField.Flags.ManageMessages)),
    },
  };
}
