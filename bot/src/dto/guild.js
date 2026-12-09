/**
 * The server list, the overview and the permission helpers.
 *
 * accessibleGuilds() is the only server list the dashboard receives.
 */

import { getConnectTrust } from '../lib/core/connectTrust.js';
import { COLOR_HEX } from '../lib/shared/colors.js';
import { MODULE_IDS } from '../lib/core/dashboardAccess.js';
import { canAssignRole, dangerousPermissionsForRole } from '../lib/roleSelection/index.js';
import { SECURITY_CHECK_KEYS } from '../lib/security/index.js';
import { SENDABLE_CHANNEL_TYPES } from '../messages/compose.js';
import { ChannelType, PermissionsBitField } from 'discord.js';

/**
 * The servers a session may open, each with the dashboard areas it receives.
 * A legacy token (no Fable Connect session) sees every server and every area.
 */
export function accessibleGuilds(context, session) {
  const guilds = listGuilds(context.client);
  if (!session.fableConnect) {
    return guilds.map((guild) => ({ ...guild, modules: [...MODULE_IDS] }));
  }
  return guilds
    .filter((guild) => session.dashboardGuilds?.has(guild.id))
    .map((guild) => ({
      ...guild,
      modules: session.dashboardGuilds.get(guild.id).modules,
    }));
}

/** The exact permissions the documented invite grants. */
export const OVERVIEW_REQUIRED_PERMISSIONS = Object.freeze([
  'ManageChannels',
  'ManageRoles',
  'ViewChannel',
  'SendMessages',
  'EmbedLinks',
  'ReadMessageHistory',
  'AttachFiles',
  'ManageMessages',
]);

/**
 * Lists every permission Discord effectively grants the bot. An Administrator
 * role must expand to all permissions: Discord.js otherwise lists only
 * `Administrator` in `permissions.toArray()`, which makes the dashboard warn
 * about permissions the bot actually has.
 */
export function grantedPermissions(member) {
  if (!member?.permissions) return [];
  return Object.entries(PermissionsBitField.Flags)
    .filter(([, flag]) => member.permissions.has(flag))
    .map(([name]) => name);
}

export function buildOverview({ client, presence, version }) {
  const user = client.user;
  const guilds = [...client.guilds.cache.values()];
  const members = guilds.reduce((sum, guild) => sum + (guild.memberCount ?? 0), 0);

  return {
    ready: client.isReady(),
    bot: botInfo(user),
    application: applicationInfo(client, user),
    runtime: runtimeInfo(version),
    stats: {
      guilds: guilds.length,
      members,
      commands: client.commands?.size ?? 0,
      ping: Math.round(client.ws.ping),
      uptimeSeconds: Math.round(process.uptime()),
      version,
    },
    presence: presence.current,
  };
}

export function botInfo(user) {
  return user
    ? {
        id: user.id,
        tag: user.tag,
        username: user.username,
        avatarUrl: user.displayAvatarURL({ size: 128 }),
        createdAt: user.createdAt.toISOString(),
      }
    : null;
}

export function ownerTag(owner) {
  if (!owner) return null;
  if (owner.tag) return owner.tag;
  if (owner.user?.tag) return owner.user.tag;
  if (owner.members) {
    return [...owner.members.values()]
      .map((member) => member.user?.tag)
      .filter(Boolean)
      .join(', ') || null;
  }
  return null;
}

export function applicationInfo(client, user) {
  const application = client.application;
  return {
    id: user?.id ?? application?.id ?? null,
    name: application?.name ?? user?.username ?? null,
    description: application?.description || null,
    ownerTag: ownerTag(application?.owner),
  };
}

export function runtimeInfo(version) {
  const memory = process.memoryUsage();
  return {
    version,
    node: process.version,
    memoryMb: Math.round(memory.rss / (1024 * 1024)),
    platform: process.platform,
    arch: process.arch,
  };
}

/** Everything the server dashboard shows for one server – no bot-wide stats. */
export function buildGuildOverview(context, guild) {
  const id = guild.id;
  const me = guild.members.me;
  const welcomeState = context.welcome.get(id);
  const invitesState = context.invites.get(id);
  const moderationState = context.moderation.stateFor(id);
  const joinRolesState = context.joinRoles.get(id);
  const securityState = context.security.get(id);
  const voiceState = context.voiceChannels.get(id);
  const slowModeState = context.dynamicSlowMode.get(id);
  const monitoringState = context.teamMonitoring?.getConfig(id) ?? { enabled: false };
  const activeChecks = SECURITY_CHECK_KEYS.filter(
    (key) => securityState.checks?.[key] === true,
  ).length;
  const moderationActions = context.moderation.actionSummary
    ? context.moderation.actionSummary(id, 30)
    : { timeouts: 0, kicks: 0, bans: 0, total: 0, windowDays: 30 };
  const trust = getConnectTrust();
  const heartbeatAgoSeconds =
    trust && trust.lastSyncAt > 0
      ? Math.max(0, Math.round((Date.now() - trust.lastSyncAt) / 1000))
      : null;
  const owner = guild.members.cache.get(guild.ownerId)?.user;
  const totals = context.stats.forGuild(id);
  const ping = Number(context.client.ws?.ping);

  return {
    guild: {
      id,
      name: guild.name,
      iconUrl: guild.iconURL({ size: 128 }),
      description: guild.description ?? null,
      memberCount: guild.memberCount ?? 0,
      channelCount: guild.channels.cache.size,
      roleCount: guild.roles.cache.size,
      ownerId: guild.ownerId,
      ownerTag: owner?.tag ?? null,
      boostCount: Math.max(0, Math.trunc(Number(guild.premiumSubscriptionCount) || 0)),
      boostTier: Math.max(0, Math.trunc(Number(guild.premiumTier) || 0)),
      verificationLevel: Math.max(0, Math.trunc(Number(guild.verificationLevel) || 0)),
      locale: guild.preferredLocale ?? null,
      createdAt: guild.createdAt ? guild.createdAt.toISOString() : null,
      joinedAt: guild.joinedAt ? guild.joinedAt.toISOString() : null,
    },
    bot: me
      ? {
          tag: context.client.user?.tag ?? 'Fable',
          avatarUrl: context.client.user?.displayAvatarURL({ size: 128 }) ?? null,
          permissions: grantedPermissions(me),
          requiredPermissions: [...OVERVIEW_REQUIRED_PERMISSIONS],
        }
      : null,
    moduleStates: [
      { id: 'welcome', label: 'Welcome', enabled: welcomeState.enabled },
      { id: 'invites', label: 'Invites', enabled: invitesState.enabled },
      { id: 'join-roles', label: 'Join Roles', enabled: joinRolesState.enabled },
      { id: 'moderation', label: 'Moderation', enabled: moderationState.enabled },
      { id: 'security', label: 'Security', enabled: securityState.enabled },
      { id: 'voice-channels', label: 'Voice Hubs', enabled: voiceState.enabled },
      {
        id: 'dynamic-slow-mode',
        label: 'Slowmode',
        enabled: slowModeState.enabled,
      },
      {
        id: 'monitoring',
        label: 'Monitoring',
        enabled: Boolean(monitoringState.enabled),
      },
    ],
    security: {
      enabled: securityState.enabled,
      activeChecks,
      totalChecks: SECURITY_CHECK_KEYS.length,
      spamAction: securityState.spamAction,
      softbanCount: securityState.softbanCount,
      updatedAt: securityState.updatedAt ?? null,
    },
    moderationActions,
    modules: {
      welcome: { enabled: welcomeState.enabled, configured: context.welcome.hasMessage(id) },
      invites: {
        enabled: invitesState.enabled,
        configured: context.invites.hasMessage(id),
        channelId: invitesState.channelId,
      },
      moderation: { enabled: moderationState.enabled, channelId: moderationState.channelId },
      joinRoles: {
        enabled: joinRolesState.enabled,
        configured: joinRolesState.rules.some((rule) => rule.roleIds.length > 0),
      },
      actions: context.actions.list(id).length,
      drafts: context.messages.listDrafts().filter((draft) => draft.guildId === id).length,
      scheduled: context.messages.listScheduled().filter((item) => item.guildId === id).length,
    },
    stats: { ...totals, daily: context.stats.daily(id, 14) },
    live: {
      pingMs: Number.isFinite(ping) && ping >= 0 ? Math.round(ping) : null,
      uptimeSeconds: Math.round(process.uptime()),
      heartbeatAgoSeconds,
      heartbeatError: trust?.lastSyncError || null,
    },
  };
}

/** Bot-wide data for the owner-only admin dashboard. */
export function buildAdminOverview(context) {
  return {
    ...buildOverview(context),
    guilds: listGuilds(context.client),
  };
}

export const INVITE_PERMISSIONS = '1099797490934';

export function inviteUrl(context, guildId) {
  const clientId = context.client.user?.id ?? context.config.clientId;
  const params = new URLSearchParams({
    client_id: clientId,
    scope: 'bot applications.commands',
    permissions: INVITE_PERMISSIONS,
    guild_id: guildId,
    disable_guild_select: 'true',
  });
  return `https://discord.com/oauth2/authorize?${params}`;
}

export function joinableGuilds(context, session) {
  const memberIds = new Set(context.client.guilds.cache.keys());
  const details = Array.isArray(session.guildDetails) ? session.guildDetails : [];
  return details
    .filter((guild) => !memberIds.has(guild.id))
    .map((guild) => ({ ...guild, inviteUrl: inviteUrl(context, guild.id) }))
    .sort((a, b) => a.name.localeCompare(b.name, 'de'));
}

export function listGuilds(client) {
  return [...client.guilds.cache.values()]
    .sort((a, b) => a.name.localeCompare(b.name, 'de'))
    .map((guild) => ({
      id: guild.id,
      name: guild.name,
      iconUrl: guild.iconURL({ size: 128 }),
      memberCount: guild.memberCount ?? 0,
      channelCount: guild.channels.cache.size,
      roleCount: guild.roles.cache.size,
      ownerId: guild.ownerId,
      joinedAt: guild.joinedAt ? guild.joinedAt.toISOString() : null,
      createdAt: guild.createdAt ? guild.createdAt.toISOString() : null,
    }));
}

export function listCategories(guild) {
  return [...guild.channels.cache.values()]
    .filter((channel) => channel.type === ChannelType.GuildCategory)
    .sort((a, b) => a.rawPosition - b.rawPosition)
    .map((channel) => ({ id: channel.id, name: channel.name }));
}

export function listChannels(guild, client) {
  const me = guild.members.me;
  if (!me) return [];

  return guild.channels.cache
    .filter((channel) => SENDABLE_CHANNEL_TYPES.has(channel.type))
    .filter((channel) => {
      const permissions = channel.permissionsFor(me);
      return (
        permissions?.has(PermissionsBitField.Flags.ViewChannel) &&
        permissions.has(PermissionsBitField.Flags.SendMessages)
      );
    })
    .sort((a, b) => a.position - b.position)
    .map((channel) => ({
      id: channel.id,
      name: channel.name,
      type: channel.type === ChannelType.GuildAnnouncement ? 'announcement' : 'text',
      category: channel.parent?.name ?? null,
    }));
}

/** The Discord channel type a mention draws, e.g. a megaphone for announcements. */
const MENTION_CHANNEL_TYPES = new Map([
  [ChannelType.GuildText, 'text'],
  [ChannelType.GuildAnnouncement, 'announcement'],
  [ChannelType.GuildForum, 'forum'],
  [ChannelType.GuildMedia, 'media'],
  [ChannelType.GuildVoice, 'voice'],
  [ChannelType.GuildStageVoice, 'stage'],
  [ChannelType.GuildCategory, 'category'],
  [ChannelType.PublicThread, 'thread'],
  [ChannelType.PrivateThread, 'thread'],
  [ChannelType.AnnouncementThread, 'thread'],
]);

/**
 * Every channel the bot can see, for the message preview.
 *
 * Unlike listChannels() this is not limited to channels the bot may post in: a
 * message can mention a read-only announcement, a forum or a voice channel.
 */
export function listMentionChannels(guild) {
  const me = guild.members?.me;
  return [...guild.channels.cache.values()]
    .filter((channel) => {
      if (!me) return true;
      const permissions = channel.permissionsFor?.(me);
      return !permissions || permissions.has(PermissionsBitField.Flags.ViewChannel);
    })
    .sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
    .map((channel) => ({
      id: channel.id,
      name: channel.name,
      type: MENTION_CHANNEL_TYPES.get(channel.type) ?? 'text',
    }));
}

/** Cap for the member names a single preview resolves. */
export const MAX_MENTION_MEMBERS = 25;

/**
 * Display names for the member ids a draft mentions.
 *
 * Only the ids asked for are resolved, so a preview never needs the whole
 * member list of a large server.
 */
export async function listMentionMembers(guild, ids) {
  const wanted = [...new Set(ids)]
    .filter((id) => /^\d{5,25}$/.test(id))
    .slice(0, MAX_MENTION_MEMBERS);
  const members = [];

  for (const id of wanted) {
    let member = guild.members?.cache?.get?.(id) ?? null;
    if (!member && guild.members?.fetch) {
      member = await guild.members.fetch(id).catch(() => null);
    }
    if (!member) continue;
    members.push({ id, name: member.displayName ?? member.user?.username ?? id });
  }

  return members;
}

export function listEmojis(guild) {
  return [...guild.emojis.cache.values()]
    .map((emoji) => ({
      id: emoji.id,
      name: emoji.name,
      animated: Boolean(emoji.animated),
      url: `https://cdn.discordapp.com/emojis/${emoji.id}.${
        emoji.animated ? 'gif' : 'png'
      }?size=64`,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function listRoles(guild) {
  return [...guild.roles.cache.values()]
    .filter((role) => role.id !== guild.id && !role.managed)
    .sort((a, b) => b.position - a.position)
    .map((role) => ({
      id: role.id,
      name: role.name,
      color: role.hexColor === COLOR_HEX.roleNone ? null : role.hexColor,
      dangerousPermissions: dangerousPermissionsForRole(role),
      assignable: canAssignRole(guild, role),
    }));
}
