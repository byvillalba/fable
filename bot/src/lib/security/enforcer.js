import { MessageFlags } from 'discord.js';
import { logModAction, sendModeratorDm } from '../core/modActions.js';
import {
  actionDmText,
  countImageAttachments,
  isNewAccount,
  messageFingerprint,
  normalizeSecurityAction,
} from './checks.js';
import { CrossChannelTracker } from './tracker.js';
import { candyInfoPayload, candyPanelContainer, isCandyInfoInteraction } from './panels.js';
import {
  ACTION_NAMES,
  ACTION_PAST_TENSE,
  NEW_MEMBER_WINDOW_MS,
  SECURITY_TIMEOUT_MS,
  SECURITY_TIMEOUT_SECONDS,
  SOFTBAN_DELETE_SECONDS,
} from './constants.js';
import {
  accountIsLessThan30MinutesOld,
  automaticSecurityAction,
  automaticSecurityPostedInTheFreeCandy,
  firstMessageContainedTwoOrMoreImages,
  postedInTheFreeCandyForSpammers,
  securitySoftbanDone,
  sentTheSameMessageInTwo,
  softbanMemberUnbanned,
  softbanTheAutomaticUnbanFailedUnban,
  trapChannelIsNotAvailable,
  youPostedInAChannelThatIs,
} from './messages.js';

/**
 * Applies the security settings to live Discord events. All actions use the
 * normal moderation DM and log path; they are marked as automatic so the log
 * explains why Fable acted without a moderator.
 */
export class SecurityEnforcer {
  constructor({ client, security, moderation }) {
    this.client = client;
    this.security = security;
    this.moderation = moderation;
    this.duplicates = new CrossChannelTracker();
    /** @type {Map<string, number>} */
    this.firstMessages = new Map();
    this.actions = new Set();
    this.softbans = new Set();
    /** @type {Map<string, Promise<void>>} */
    this.panelUpdates = new Map();
  }

  async handleMemberJoin(member) {
    if (!member?.guild || member.user?.bot) return false;
    const config = this.security.get(member.guild.id);
    if (!config.enabled || !config.checks.newAccount || !isNewAccount(member.user)) return false;
    return this.applySpamAction(
      member,
      config.spamAction,
      accountIsLessThan30MinutesOld,
      `Your account is less than 30 minutes old. New accounts are ${actionDmText(config.spamAction)} to protect the server from spam.`,
    );
  }

  async handleMessage(message) {
    if (!message?.guild || !message.author || message.author.id === this.client.user?.id) {
      return false;
    }
    if (message.partial) {
      try {
        await message.fetch();
      } catch {
        return false;
      }
    }

    const config = this.security.get(message.guild.id);
    if (config.candyEnabled && config.candyChannelId === message.channelId) {
      const member = await this.resolveMember(message);
      return this.softbanMember(message, member);
    }

    if (!config.enabled || message.author.bot) return false;

    const member = await this.resolveMember(message);
    if (!member) return false;

    const now = Date.now();
    if (config.checks.firstMessageImages && this.isRecentJoin(member, now)) {
      const key = `${message.guild.id}:${message.author.id}`;
      const first = !this.firstMessages.has(key);
      if (first) {
        this.firstMessages.set(key, now);
        this.pruneFirstMessages(now);
      }
      if (first && countImageAttachments(message) >= 2) {
        return this.applySpamAction(
          member,
          config.spamAction,
          firstMessageContainedTwoOrMoreImages,
          `Your first message contained two or more images. New members are ${actionDmText(config.spamAction)} to protect the server from spam.`,
        );
      }
    }

    if (!config.checks.duplicateMessages) return false;
    const fingerprint = messageFingerprint(message);
    if (!fingerprint) return false;

    const duplicate = this.duplicates.check({
      guildId: message.guild.id,
      userId: message.author.id,
      channelId: message.channelId,
      fingerprint,
      at: Number(message.createdTimestamp) || now,
    });
    if (!duplicate) return false;

    return this.applySpamAction(
      member,
      config.spamAction,
      sentTheSameMessageInTwo,
      `You sent the same message in multiple channels within 5 seconds. This is treated as spam, so you were ${actionDmText(config.spamAction)}.`,
    );
  }

  async handleInteraction(interaction) {
    if (!isCandyInfoInteraction(interaction)) return false;
    const state = interaction.guildId
      ? this.security.get(interaction.guildId)
      : { softbanCount: 0 };
    await interaction.reply(candyInfoPayload(state));
    return true;
  }

  /**
   * Where a trap-channel action is logged: the log channel set for the trap
   * channel, or the moderation log channel when no separate one is set.
   */
  candyLogTarget(guildId) {
    const channelId = this.security.get(guildId).candyLogChannelId;
    return channelId ? { getLogChannelId: () => channelId } : this.moderation;
  }

  async resolveMember(message) {
    if (message.member) return message.member;
    if (typeof message.guild?.members?.fetch !== 'function') return null;
    return message.guild.members.fetch(message.author.id).catch(() => null);
  }

  isRecentJoin(member, now = Date.now()) {
    const joined = Number(member?.joinedTimestamp);
    return Number.isFinite(joined) && now - joined <= NEW_MEMBER_WINDOW_MS;
  }

  pruneFirstMessages(now) {
    if (this.firstMessages.size < 5_000) return;
    for (const [key, at] of this.firstMessages) {
      if (now - at > 60 * 60 * 1000) this.firstMessages.delete(key);
    }
  }

  async applySpamAction(member, action, reason, dmReason) {
    const normalizedAction = normalizeSecurityAction(action);
    if (!member?.guild || member.user?.bot || member.id === member.guild.ownerId) {
      return false;
    }

    const canAct =
      normalizedAction === 'timeout'
        ? member.moderatable && !member.isCommunicationDisabled?.()
        : normalizedAction === 'kick'
          ? member.kickable
          : member.bannable;
    if (!canAct) return false;

    const key = `${member.guild.id}:${member.id}`;
    if (this.actions.has(key)) return false;
    this.actions.add(key);

    try {
      const dm = await sendModeratorDm({
        user: member.user,
        guild: member.guild,
        action: normalizedAction,
        reason: dmReason,
        duration: normalizedAction === 'timeout' ? SECURITY_TIMEOUT_SECONDS : null,
      });

      try {
        if (normalizedAction === 'timeout') {
          await member.timeout(SECURITY_TIMEOUT_MS, `Automatic security: ${reason}`);
        } else if (normalizedAction === 'kick') {
          await member.kick(`Automatic security: ${reason}`);
        } else {
          await member.ban({ reason: `Automatic security: ${reason}` });
        }
      } catch (error) {
        console.warn(
          `[security] Could not ${ACTION_NAMES[normalizedAction]}`,
          member.user?.username,
          ':',
          error.message,
        );
        return false;
      }

      this.moderation?.recordAction?.(member.guild.id, normalizedAction);

      await logModAction({
        client: this.client,
        moderation: this.moderation,
        guild: member.guild,
        action: normalizedAction,
        targetUser: member.user,
        moderator: this.client.user,
        reason,
        dmDelivered: dm.delivered,
        dmError: dm.error,
        ...(normalizedAction === 'timeout' ? { duration: SECURITY_TIMEOUT_SECONDS } : {}),
        note: automaticSecurityAction,
      });
      console.log(
        `[security] ${ACTION_PAST_TENSE[normalizedAction]} ${member.user?.tag ?? member.id}: ${reason}`,
      );
      return true;
    } finally {
      this.actions.delete(key);
    }
  }

  async softbanMember(message, member) {
    const guild = message.guild;
    if (!member) {
      await message.delete().catch(() => {});
      console.warn('[security] Could not resolve the author of a trap-channel message.');
      return false;
    }
    if (member.id === this.client.user?.id) return false;
    if (member.id === guild.ownerId) {
      await message.delete().catch(() => {});
      console.warn('[security] The server owner posted in the trap channel; not banned.');
      return false;
    }
    if (!member.bannable) {
      await message.delete().catch(() => {});
      console.warn(`[security] ${member.user?.tag ?? member.id} cannot be banned.`);
      return false;
    }

    const key = `${guild.id}:${member.id}`;
    if (this.softbans.has(key)) return false;
    this.softbans.add(key);

    try {
      const dm = await sendModeratorDm({
        user: member.user,
        guild,
        action: 'ban',
        reason:
          youPostedInAChannelThatIs,
        duration: null,
      });

      try {
        await member.ban({
          deleteMessageSeconds: SOFTBAN_DELETE_SECONDS,
          reason: automaticSecurityPostedInTheFreeCandy,
        });
      } catch (error) {
        await message.delete().catch(() => {});
        console.warn(
          '[security] Could not softban',
          member.user?.username ?? member.id,
          ':',
          error.message,
        );
        return false;
      }

      let unbanned = true;
      try {
        await guild.bans.remove(
          member.id,
          securitySoftbanDone,
        );
      } catch (error) {
        unbanned = false;
        console.warn(
          '[security] Could not unban',
          member.user?.username ?? member.id,
          ':',
          error.message,
        );
      }

      this.security.recordSoftban(guild.id);
      this.queueCandyPanelUpdate(guild.id);
      this.moderation?.recordAction?.(guild.id, 'ban');

      await logModAction({
        client: this.client,
        moderation: this.candyLogTarget(guild.id),
        guild,
        action: 'ban',
        targetUser: member.user,
        moderator: this.client.user,
        reason: postedInTheFreeCandyForSpammers,
        dmDelivered: dm.delivered,
        dmError: dm.error,
        deleteMessageSeconds: SOFTBAN_DELETE_SECONDS,
        note: unbanned
          ? softbanMemberUnbanned
          : softbanTheAutomaticUnbanFailedUnban,
      });
      console.log(
        `[security] Softbanned ${member.user?.tag ?? member.id}${unbanned ? '' : ' (unban failed)'}.`,
      );
      return true;
    } finally {
      this.softbans.delete(key);
    }
  }

  /**
   * Creates, updates or removes the trap-channel panel after a settings
   * change. `previous` is the state before the save, used to delete the old
   * panel when the channel changes or the feature is switched off.
   */
  async syncCandyPanel(guild, previous = null) {
    const state = this.security.get(guild.id);
    if (
      previous?.candyMessageId &&
      (previous.candyChannelId !== state.candyChannelId || !state.candyEnabled)
    ) {
      await this.deleteCandyPanel(guild, previous);
    }

    if (!state.candyEnabled || !state.candyChannelId) {
      if (state.candyMessageId && !state.candyEnabled) {
        this.security.setCandyMessageId(guild.id, '');
      }
      return { ok: true, message: '' };
    }

    try {
      const channel = await this.client.channels.fetch(state.candyChannelId).catch(() => null);
      if (
        !channel ||
        channel.guildId !== guild.id ||
        !channel.isTextBased() ||
        typeof channel.send !== 'function'
      ) {
        return { ok: false, message: trapChannelIsNotAvailable };
      }

      const container = candyPanelContainer(state);
      const payload = {
        flags: MessageFlags.IsComponentsV2,
        components: [container],
        allowedMentions: { parse: [] },
      };

      if (state.candyMessageId && typeof channel.messages?.fetch === 'function') {
        const existing = await channel.messages.fetch(state.candyMessageId).catch(() => null);
        if (existing) {
          await existing.edit({ components: [container] });
          return { ok: true, message: '' };
        }
      }

      const sent = await channel.send(payload);
      this.security.setCandyMessageId(guild.id, sent.id);
      return { ok: true, message: '' };
    } catch (error) {
      console.warn('[security] Could not sync the trap-channel panel:', error.message);
      return { ok: false, message: error.message };
    }
  }

  async deleteCandyPanel(guild, previous) {
    if (!previous?.candyChannelId || !previous?.candyMessageId) return;
    try {
      const channel = await this.client.channels
        .fetch(previous.candyChannelId)
        .catch(() => null);
      if (channel?.messages?.fetch) {
        const message = await channel.messages
          .fetch(previous.candyMessageId)
          .catch(() => null);
        if (message) await message.delete().catch(() => {});
      }
    } catch (error) {
      console.warn('[security] Could not delete the old trap-channel panel:', error.message);
    }
    this.security.setCandyMessageId(guild.id, '');
  }

  queueCandyPanelUpdate(guildId) {
    const previous = this.panelUpdates.get(guildId) ?? Promise.resolve();
    const next = previous
      .catch(() => {})
      .then(() => this.updateCandyPanel(guildId));
    this.panelUpdates.set(guildId, next);
    void next.finally(() => {
      if (this.panelUpdates.get(guildId) === next) this.panelUpdates.delete(guildId);
    });
  }

  async updateCandyPanel(guildId) {
    const state = this.security.get(guildId);
    if (!state.candyEnabled || !state.candyChannelId || !state.candyMessageId) return;
    try {
      const channel = await this.client.channels.fetch(state.candyChannelId).catch(() => null);
      if (!channel?.messages?.fetch) return;
      const message = await channel.messages.fetch(state.candyMessageId).catch(() => null);
      if (!message) return;
      await message.edit({ components: [candyPanelContainer(state)] });
    } catch (error) {
      console.warn('[security] Could not update the trap-channel count:', error.message);
    }
  }
}
