/**
 * Voice settings and the hub channel list.
 */

import { DEFAULT_VOICE_NAME_TEMPLATE } from '../lib/voiceChannels/index.js';
import { ChannelType, PermissionsBitField } from 'discord.js';

/** Voice channel settings plus the permissions the dashboard can warn about. */
export function voiceChannelsPayload(context, guild) {
  const state = context.voiceChannels.get(guild.id);
  const permissions = guild.members.me?.permissions;
  return {
    guildId: state.guildId,
    enabled: state.enabled,
    categoryId: state.categoryId,
    triggerChannelId: state.triggerChannelId,
    hubChannels: listVoiceHubChannels(context, guild),
    nameTemplate: state.nameTemplate || DEFAULT_VOICE_NAME_TEMPLATE,
    maxChannels: state.maxChannels,
    counter: state.counter,
    activeCount:
      context.voiceChannelManager?.activeCount(guild) ??
      context.voiceChannels.countSessions(guild.id),
    updatedAt: state.updatedAt,
    capabilities: {
      manageChannels: Boolean(permissions?.has(PermissionsBitField.Flags.ManageChannels)),
      moveMembers: Boolean(permissions?.has(PermissionsBitField.Flags.MoveMembers)),
    },
  };
}

/** Voice channels that can be used as a join-to-create channel. */
export function listVoiceHubChannels(context, guild) {
  return [...guild.channels.cache.values()]
    .filter((channel) => channel.type === ChannelType.GuildVoice)
    .filter((channel) => !context.voiceChannels.getSession?.(channel.id))
    .sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
    .map((channel) => ({
      id: channel.id,
      name: channel.name,
      category: channel.parent?.name ?? null,
    }));
}
