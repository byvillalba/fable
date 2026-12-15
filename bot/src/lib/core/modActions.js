/**
 * Shared moderation actions: permission checks, DM and log entry.
 *
 * Used by the slash commands and by the security enforcer.
 */

import {
  ContainerBuilder,
  MessageFlags,
  PermissionsBitField,
  SeparatorBuilder,
  TextDisplayBuilder,
} from 'discord.js';
import { containerPayload, embedContainer } from '../shared/embedV2.js';
import { COLORS } from '../shared/colors.js';
import { dateTimeForGuild } from '../shared/dateFormat.js';
import { formatDuration } from '../moderation/index.js';
import { MODERATION_DISABLED, USER_NOT_MEMBER } from '../shared/messages.js';
import {
  delivered,
  discordDoesNotAllowTimingOutBots,
  fableCannotModerateItself,
  fableIsNotAllowedToSendDirect,
  fableIsStillLoadingThisServerPlease,
  logMessageCouldNotBeSent,
  moderationIsNotReadyYetPleaseTry,
  moderationLogChannelIsUnavailableSetIt,
  noModerationLogChannelIsSetUse,
  serverOwnerCannotBeModerated,
  thatMemberIsNotTimedOut,
  thatUserIsAlreadyBannedFrom,
  unknownError,
  userCannotReceiveDirectMessages,
  userHasDirectMessagesDisabledOrOnly,
  youCannotModerateAMemberWhoseHighest,
} from './messages.js';

const AUDIT_REASON_LIMIT = 512;

/** The moderation actions and the permission each one needs. */
export const MOD_ACTIONS = Object.freeze({
  ban: {
    name: 'ban',
    pastTense: 'banned',
    permission: PermissionsBitField.Flags.BanMembers,
    permissionName: 'Ban Members',
    title: 'Member banned',
    successTitle: 'Ban successful',
    color: COLORS.error,
  },
  kick: {
    name: 'kick',
    pastTense: 'kicked',
    permission: PermissionsBitField.Flags.KickMembers,
    permissionName: 'Kick Members',
    title: 'Member kicked',
    successTitle: 'Kick successful',
    color: COLORS.kick,
  },
  timeout: {
    name: 'timeout',
    pastTense: 'timed out',
    permission: PermissionsBitField.Flags.ModerateMembers,
    permissionName: 'Moderate Members',
    title: 'Member timed out',
    successTitle: 'Timeout successful',
    color: COLORS.timeout,
  },
  untimeout: {
    name: 'remove the timeout from',
    pastTense: 'no longer timed out',
    permission: PermissionsBitField.Flags.ModerateMembers,
    permissionName: 'Moderate Members',
    title: 'Timeout removed',
    successTitle: 'Timeout removed',
    color: COLORS.success,
  },
});

/** The reason Discord shows in the audit log, including the moderator. */
export function auditReason(moderator, reason) {
  const by = `Moderator: ${moderator.username} (${moderator.id})`;
  return (reason ? `${reason} | ${by}` : by).slice(0, AUDIT_REASON_LIMIT);
}

/**
 * Checks everything that could make the action fail before anything is sent,
 * so a member never receives a direct message for an action that did not
 * happen. Returns a user-facing reason when the action is not possible.
 */
export async function checkModAction({
  guild,
  action,
  moderator,
  moderatorPermissions,
  targetUser,
  targetMember,
}) {
  const config = MOD_ACTIONS[action];
  const me = guild.members.me;

  if (!me) {
    return fableIsStillLoadingThisServerPlease;
  }
  if (!moderatorPermissions?.has(config.permission)) {
    return `You need the "${config.permissionName}" permission to do that.`;
  }
  if (targetUser.id === me.id) {
    return fableCannotModerateItself;
  }
  if (targetUser.id === moderator?.id) {
    return `You cannot ${config.name} yourself.`;
  }
  if (targetUser.id === guild.ownerId) {
    return serverOwnerCannotBeModerated;
  }
  if (!me.permissions.has(config.permission)) {
    return `Fable needs the "${config.permissionName}" permission to do that.`;
  }

  if (!targetMember) {
    if (action !== 'ban') {
      return USER_NOT_MEMBER;
    }
    const existing = await guild.bans.fetch(targetUser.id).catch(() => null);
    if (existing) {
      return thatUserIsAlreadyBannedFrom;
    }
    return null;
  }

  if (action === 'timeout' && targetUser.bot) {
    return discordDoesNotAllowTimingOutBots;
  }
  if (action === 'untimeout') {
    const timedOut =
      typeof targetMember.isCommunicationDisabled === 'function'
        ? targetMember.isCommunicationDisabled()
        : Number(targetMember.communicationDisabledUntil?.getTime?.() ?? 0) > Date.now();
    if (!timedOut) {
      return thatMemberIsNotTimedOut;
    }
  }

  const isOwner = moderator?.id === guild.ownerId;
  const moderatorRole = moderator?.roles?.highest;
  if (!isOwner && moderatorRole && moderatorRole.comparePositionTo(targetMember.roles.highest) <= 0) {
    return youCannotModerateAMemberWhoseHighest;
  }

  const canAct =
    action === 'ban'
      ? targetMember.bannable
      : action === 'kick'
        ? targetMember.kickable
        : targetMember.moderatable;
  if (!canAct) {
    return `Fable cannot ${config.name} that member. Its highest role must be below Fable's.`;
  }

  return null;
}

/**
 * Result card for the moderator. Only the attributes that belong to the
 * action are listed, in a compact list without trailing periods.
 */
export function modReplyContainer({
  action,
  targetUser,
  duration,
  reason,
  deleteMessageSeconds = 0,
  dmDelivered,
  dmError,
}) {
  const config = MOD_ACTIONS[action];
  const clean = (value) => String(value ?? '').trim().replace(/\.+$/, '');
  const error = clean(dmError).slice(0, 300);
  const summary =
    action === 'timeout'
      ? `<@${targetUser.id}> was timed out for ${formatDuration(duration)}.`
      : action === 'untimeout'
        ? `<@${targetUser.id}> is no longer timed out.`
        : `<@${targetUser.id}> was ${config.pastTense}.`;
  const dmStatus = dmDelivered
    ? 'Delivered'
    : error
      ? `Not delivered – ${error}`
      : 'Not delivered';

  // Only the attributes that belong to the command are shown: duration exists
  // for timeout only, message deletion for ban only.
  const attributes = [];
  if (action === 'timeout') {
    attributes.push(`**Duration:** ${formatDuration(duration)}`);
  }
  attributes.push(`**Reason:** ${clean(reason) || 'No reason provided'}`);
  attributes.push(`**DM status:** ${dmStatus}`);
  if (action === 'ban') {
    attributes.push(
      `**Messages deleted:** ${
        deleteMessageSeconds > 0 ? `Last ${formatDuration(deleteMessageSeconds)}` : 'None'
      }`,
    );
  }

  const container = new ContainerBuilder();
  container.setAccentColor(COLORS.success);
  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(`## ${config.successTitle}\n${summary}`),
  );
  container.addSeparatorComponents(new SeparatorBuilder().setDivider(true));
  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(attributes.join('\n')),
  );
  return container;
}

/** The direct message a moderated member receives, as Components V2. */
export function modDmContainer({ action, guild, reason, duration }) {
  const config = MOD_ACTIONS[action];
  const fields = [];
  if (action === 'timeout') {
    fields.push({ name: 'Duration', value: formatDuration(duration) });
  }
  fields.push({ name: 'Reason', value: reason || 'No reason provided.' });

  // Direct messages use the default accent, like every other container.
  return embedContainer({
    title:
      action === 'untimeout'
        ? `Your timeout in ${guild.name} was removed`
        : `You were ${config.pastTense} in ${guild.name}`,
    fields,
  });
}

/**
 * Turns a Discord DM failure into a reason people can act on. Discord reports
 * code 50007 as "no mutual guilds" even when the member is still on the
 * server and has simply disabled direct messages.
 */
export function dmErrorReason(error) {
  const code = Number(error?.code);
  if (code === 50007) {
    return userHasDirectMessagesDisabledOrOnly;
  }
  if (code === 50006) {
    return userCannotReceiveDirectMessages;
  }
  if (code === 50013) {
    return fableIsNotAllowedToSendDirect;
  }

  const message = String(error?.message ?? '').trim();
  if (!message) return unknownError;
  if (/no mutual guilds/i.test(message)) {
    return userHasDirectMessagesDisabledOrOnly;
  }
  return message;
}

/** Sends the moderated member a direct message and reports the outcome. */
export async function sendModeratorDm({ user, guild, action, reason, duration }) {
  try {
    await user.send({
      flags: MessageFlags.IsComponentsV2,
      components: [modDmContainer({ action, guild, reason, duration })],
      allowedMentions: { parse: [] },
    });
    return { delivered: true, error: null };
  } catch (error) {
    // Most common case: the member does not accept direct messages from this server.
    console.warn(`[moderation] Could not send the ${action} DM to ${user.username}:`, error.message);
    return { delivered: false, error: dmErrorReason(error) };
  }
}

/** Posts the moderation entry in the configured log channel. */
export async function logModAction({
  client,
  moderation,
  guild,
  action,
  targetUser,
  moderator,
  reason,
  dmDelivered,
  dmError,
  duration,
  deleteMessageSeconds,
  note,
}) {
  const config = MOD_ACTIONS[action];
  const channelId = moderation?.getLogChannelId(guild.id);
  if (!channelId) {
    return { logged: false, message: noModerationLogChannelIsSetUse };
  }

  const channel = await client.channels.fetch(channelId).catch(() => null);
  if (!channel || channel.guildId !== guild.id || !channel.isTextBased()) {
    return {
      logged: false,
      message: moderationLogChannelIsUnavailableSetIt,
    };
  }

  const fields = [
    { name: 'Member', value: `<@${targetUser.id}> (${targetUser.username})` },
    { name: 'Moderator', value: `<@${moderator.id}> (${moderator.username})` },
  ];
  if (action === 'timeout') {
    fields.push({ name: 'Duration', value: formatDuration(duration) });
  }
  if (action === 'ban') {
    fields.push({
      name: 'Deleted messages',
      value:
        deleteMessageSeconds > 0
          ? `Messages from the last ${formatDuration(deleteMessageSeconds)}.`
          : 'None.',
    });
  }
  fields.push(
    { name: 'Reason', value: reason || 'No reason provided.' },
    {
      name: 'Direct message',
      value: dmDelivered ? delivered : `Not delivered – ${dmError || 'unknown error'}.`,
    },
  );
  if (note) {
    fields.push({ name: 'Note', value: String(note).slice(0, 300) });
  }

  try {
    const container = embedContainer(
      {
        color: config.color,
        title: config.title,
        fields,
        timestamp: true,
      },
      { datetime: dateTimeForGuild(guild) },
    );
    await channel.send({ flags: MessageFlags.IsComponentsV2, components: [container] });
    return { logged: true, message: `Logged in <#${channel.id}>.` };
  } catch (error) {
    console.warn('[moderation] Could not send the moderation log:', error.message);
    return { logged: false, message: logMessageCouldNotBeSent };
  }
}

/**
 * Runs a moderation command: pre-check, action, direct message, log entry.
 * The action itself happens before the DM so the member never gets a message
 * for something that failed.
 */
export async function runModCommand(interaction, action) {
  const config = MOD_ACTIONS[action];
  const moderation = interaction.client.moderation;

  if (!interaction.inGuild()) {
    await interaction.reply(
      containerPayload(`Fable can only ${config.name} members inside a server.`, {
        ephemeral: true,
        tone: 'error',
      }),
    );
    return;
  }
  if (!moderation) {
    await interaction.reply(
      containerPayload(moderationIsNotReadyYetPleaseTry, {
        ephemeral: true,
        tone: 'error',
      }),
    );
    return;
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const guild = interaction.guild;
  if (!moderation.isEnabled(guild.id)) {
    await interaction.editReply(
      containerPayload(
        MODERATION_DISABLED,
        { tone: 'error' },
      ),
    );
    return;
  }
  const targetUser = interaction.options.getUser('user', true);
  const targetMember = interaction.options.getMember('user');
  const reason = (interaction.options.getString('reason') ?? '').trim();
  const duration = action === 'timeout' ? interaction.options.getInteger('duration', true) : null;
  const deleteMessageSeconds =
    action === 'ban' ? (interaction.options.getInteger('delete_messages') ?? 0) : 0;

  const problem = await checkModAction({
    guild,
    action,
    moderator: interaction.member,
    moderatorPermissions: interaction.memberPermissions,
    targetUser,
    targetMember,
  });
  if (problem) {
    await interaction.editReply(containerPayload(problem, { tone: 'error' }));
    return;
  }

  // A bot can only direct-message a user while it shares a server with them.
  // A kick or ban removes that shared server, so the message has to go out
  // before Discord applies the action.
  const dm = await sendModeratorDm({
    user: targetUser,
    guild,
    action,
    reason,
    duration,
  });
  const dmDelivered = dm.delivered;

  try {
    if (action === 'ban') {
      const options = { reason: auditReason(interaction.user, reason) };
      if (deleteMessageSeconds > 0) options.deleteMessageSeconds = deleteMessageSeconds;
      if (targetMember) {
        await targetMember.ban(options);
      } else {
        await guild.bans.create(targetUser.id, options);
      }
    } else if (action === 'kick') {
      await targetMember.kick(auditReason(interaction.user, reason));
    } else if (action === 'timeout') {
      await targetMember.timeout(duration * 1000, auditReason(interaction.user, reason));
    } else {
      await targetMember.timeout(null, auditReason(interaction.user, reason));
    }
  } catch (error) {
    console.warn(`[moderation] Could not ${action} ${targetUser.username}:`, error.message);
    await interaction.editReply(
      containerPayload(
        `Discord rejected the ${
          action === 'untimeout' ? 'timeout removal' : config.name
        }: ${error.message}` +
          (dmDelivered ? ' The direct message had already been sent.' : ''),
        { tone: 'error' },
      ),
    );
    return;
  }

  // Discord accepted the action, so it counts even if the log channel is down.
  moderation.recordAction?.(guild.id, action);

  await logModAction({
    client: interaction.client,
    moderation,
    guild,
    action,
    targetUser,
    moderator: interaction.user,
    reason,
    dmDelivered,
    dmError: dm.error,
    duration,
    deleteMessageSeconds,
  });

  // Discord attributes a slash-command action to Fable, not to the moderator.
  // Report the moderator directly so junior monitoring sees the real actor.
  const monitoring =
    interaction.client.settings?.get(interaction.guildId)?.modules?.team === false
      ? null
      : interaction.client.teamMonitoring;
  void monitoring
    ?.recordFableAction({
      guild,
      actorId: interaction.user.id,
      action,
      targetId: targetUser.id,
      targetName: targetUser.globalName || targetUser.username,
      auditEntryId: `fable:${interaction.id}`,
    })
    .catch((error) => {
      console.warn('[team-monitoring] Could not record a moderation action:', error.message);
    });

  await interaction.editReply({
    flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
    components: [
      modReplyContainer({
        action,
        targetUser,
        duration,
        reason,
        deleteMessageSeconds,
        dmDelivered,
        dmError: dm.error,
      }),
    ],
  });
}
