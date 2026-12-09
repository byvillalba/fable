import { ChannelType, PermissionsBitField } from 'discord.js';
import { containerPayload } from '../shared/embedV2.js';
import {
  creationErrorMessage,
  renderVoiceChannelName,
  replyEphemeral,
  sessionAgeMs,
} from './naming.js';
import { EMPTY_VOICE_CHANNEL_GRACE_MS } from './constants.js';
import {
  channelIsDeletedIfItStaysEmpty,
  channelNoLongerExists,
  fableCouldNotChangeTheLimit,
  fableCouldNotChangeTheLock,
  joinYourOwnTemporaryVoiceChannelFirst,
  memberLimitIsRemoved,
  onlyTheOwnerOfThisChannelCan,
  temporaryVoiceChannelIsEmpty,
  thisChannelIsNotATemporaryFable,
  useVoiceInsideAServer,
  voiceChannelCouldNotBeTracked,
  voiceChannelIsAlreadyBeingCreatedTry,
  voiceChannelsAreTurnedOff,
  yourChannelIsLockedOnlyMembersYou,
  yourChannelIsOpenAgain,
} from './messages.js';

/**
 * Creates and removes the temporary channels. Those channels are tracked in
 * SQLite, so empty channels left behind by a restart can be cleaned up too.
 */
export class VoiceChannelManager {
  constructor({ client, voice, emptyGraceMs = EMPTY_VOICE_CHANNEL_GRACE_MS }) {
    this.client = client;
    this.voice = voice;
    /** @type {Set<string>} */
    this.creating = new Set();
    /** @type {Map<string, number>} */
    this.pendingCreations = new Map();
    /** @type {Set<string>} */
    this.pendingOwners = new Set();
    /** @type {Map<string, NodeJS.Timeout>} */
    this.emptyCleanupTimers = new Map();
    this.emptyGraceMs = Math.max(0, Number(emptyGraceMs));
  }

  async createFromInteraction(interaction) {
    if (!interaction?.inGuild?.() || !interaction.guild) {
      await replyEphemeral(interaction, useVoiceInsideAServer, { tone: 'error' });
      return null;
    }

    const guildId = interaction.guild.id;
    if (this.creating.has(guildId)) {
      await replyEphemeral(interaction, voiceChannelIsAlreadyBeingCreatedTry, {
        tone: 'warning',
      });
      return null;
    }

    this.creating.add(guildId);
    try {
      return await this.createNow(interaction);
    } finally {
      this.creating.delete(guildId);
    }
  }

  async createNow(interaction) {
    const guild = interaction.guild;
    const config = this.voice.get(guild.id);
    if (!config.enabled) {
      await replyEphemeral(interaction, voiceChannelsAreTurnedOff, {
        tone: 'error',
      });
      return null;
    }

    const member = await this.resolveInteractionMember(interaction);
    const voiceChannelId = this.voiceChannelIdFor(guild, interaction.user?.id, member);
    const result = await this.createTemporaryChannel({
      guild,
      config,
      member,
      user: interaction.user,
      reason: `Voice channel created by ${interaction.user?.tag ?? interaction.user?.username ?? 'a member'}`,
    });
    if (!result.ok) {
      await replyEphemeral(interaction, creationErrorMessage(result.reason, config, result.channelId), {
        tone: 'error',
      });
      return null;
    }

    const channel = result.channel;
    const moved = await this.moveMember(member, channel, interaction.user, voiceChannelId);
    const link = `<#${channel.id}>`;
    const timeout = channelIsDeletedIfItStaysEmpty;
    await replyEphemeral(
      interaction,
      moved
        ? `Your voice channel is ready: ${link}. You have been moved into it. ${timeout}`
        : `Your voice channel is ready: ${link}. Join it to start talking. ${timeout} Fable can only move you automatically while you are connected to a voice channel.`,
      { tone: 'success' },
    );
    return channel;
  }

  /** Resolves the full GuildMember, including its voice state, for a command. */
  async resolveInteractionMember(interaction) {
    const guild = interaction?.guild;
    const userId = interaction?.user?.id;
    let member = interaction?.member ?? null;
    if (!guild || !userId) return member;

    if (!member?.voice && guild.members?.cache?.get) {
      member = guild.members.cache.get(userId) ?? member;
    }
    if (!member?.voice && guild.members?.fetch) {
      member = await guild.members.fetch(userId).catch(() => member);
    }
    return member;
  }

  /** Reads the current voice channel from the guild state, not only the member cache. */
  voiceChannelIdFor(guild, userId, member) {
    return (
      guild?.voiceStates?.cache?.get?.(userId)?.channelId ??
      member?.voice?.channelId ??
      null
    );
  }

  /** Creates a channel after a member joins the configured join-to-create channel. */
  async createForMember(member) {
    const guild = member?.guild;
    const config = this.voice.get(guild?.id);
    if (!guild || !config.enabled || !config.triggerChannelId) return null;
    if (member.user?.bot || member.id === this.client.user?.id) return null;

    const result = await this.createTemporaryChannel({
      guild,
      config,
      member,
      user: member.user,
      reason: `Join-to-create channel for ${member.user?.tag ?? member.user?.username ?? member.id}`,
    });
    if (!result.ok) {
      // A hub join has no interaction reply, so send the reason directly when DMs
      // are open. The member stays in the hub and can try again.
      if (typeof member.send === 'function') {
        await member
          .send(
            containerPayload(creationErrorMessage(result.reason, config, result.channelId), {
              ephemeral: false,
              tone: 'error',
            }),
          )
          .catch(() => {});
      }
      return null;
    }

    // The member may have left the hub while the channel was being created.
    if (member.voice?.channelId !== config.triggerChannelId) return result.channel;
    await this.moveMember(
      member,
      result.channel,
      member.user,
      this.voiceChannelIdFor(guild, member.id, member),
    );
    return result.channel;
  }

  /** Creates and tracks one temporary channel for a slash command or a hub join. */
  async createTemporaryChannel({ guild, config, member, user, reason }) {
    const category = guild.channels.cache.get(config.categoryId);
    if (!category || category.type !== ChannelType.GuildCategory) {
      return { ok: false, reason: 'category' };
    }

    await this.reconcileGuild(guild);
    const ownerKey = `${guild.id}:${user.id}`;
    const owned = this.voice
      .sessionsForGuild(guild.id)
      .find((session) => session.ownerId === user.id);
    if (owned) {
      return { ok: false, reason: 'owned', channelId: owned.channelId };
    }
    if (this.pendingOwners.has(ownerKey)) {
      return { ok: false, reason: 'owned-pending' };
    }

    const active = this.voice.countSessions(guild.id);
    const pending = this.pendingCreations.get(guild.id) ?? 0;
    if (config.maxChannels > 0 && active + pending >= config.maxChannels) {
      return { ok: false, reason: 'limit' };
    }

    this.pendingOwners.add(ownerKey);
    this.pendingCreations.set(guild.id, pending + 1);
    try {
      const number = this.voice.nextCounter(guild.id);
      const username = user?.username ?? member?.displayName ?? 'member';
      const displayName = member?.displayName ?? username;
      const name = renderVoiceChannelName(config.nameTemplate, {
        counter: number,
        username,
        displayName,
        serverName: guild.name,
      });

      let channel;
      try {
        channel = await guild.channels.create({
          name,
          type: ChannelType.GuildVoice,
          parent: category.id,
          reason,
          permissionOverwrites: [
            {
              id: user.id,
              allow: [
                PermissionsBitField.Flags.ViewChannel,
                PermissionsBitField.Flags.Connect,
                PermissionsBitField.Flags.Speak,
                PermissionsBitField.Flags.Stream,
              ],
            },
            {
              id: this.client.user.id,
              allow: [
                PermissionsBitField.Flags.ViewChannel,
                PermissionsBitField.Flags.Connect,
              ],
            },
          ],
        });
      } catch (error) {
        console.warn('[voice] Could not create a voice channel:', error.message);
        return { ok: false, reason: 'create' };
      }

      let tracked;
      try {
        tracked = this.voice.addSession({
          channelId: channel.id,
          guildId: guild.id,
          ownerId: user.id,
          number,
          createdAt: new Date().toISOString(),
        });
      } catch (error) {
        console.warn('[voice] Could not track the new voice channel:', error.message);
        await channel.delete(voiceChannelCouldNotBeTracked).catch(() => {});
        return { ok: false, reason: 'track' };
      }

      this.scheduleEmptyCleanup(channel, tracked);
      return { ok: true, channel };
    } finally {
      this.pendingOwners.delete(ownerKey);
      const remaining = (this.pendingCreations.get(guild.id) ?? 1) - 1;
      if (remaining > 0) this.pendingCreations.set(guild.id, remaining);
      else this.pendingCreations.delete(guild.id);
    }
  }

  clearEmptyCleanup(channelId) {
    const timer = this.emptyCleanupTimers.get(channelId);
    if (!timer) return;
    clearTimeout(timer);
    this.emptyCleanupTimers.delete(channelId);
  }

  /** Deletes a newly created channel if nobody has joined it within the grace period. */
  scheduleEmptyCleanup(channel, session, delay = this.emptyGraceMs) {
    if (!channel?.id || !session || this.emptyCleanupTimers.has(channel.id)) return;

    const timer = setTimeout(() => {
      this.emptyCleanupTimers.delete(channel.id);
      const current = this.client.channels.cache?.get(channel.id) ?? channel;
      if (!current || (current.members?.size ?? 0) > 0) return;
      const stored = this.voice.getSession(channel.id);
      if (!stored) return;
      void this.deleteSessionChannel(current, stored).catch(() => {});
    }, Math.max(0, Number(delay) || 0));
    timer.unref?.();
    this.emptyCleanupTimers.set(channel.id, timer);
  }

  async moveMember(member, channel, user, voiceChannelId = null) {
    if (!voiceChannelId && !member?.voice?.channelId) return false;
    if (!member?.voice?.setChannel) return false;
    try {
      await member.voice.setChannel(
        channel,
        `Voice channel created by ${user?.tag ?? user?.username ?? 'a member'}`,
      );
      return true;
    } catch (error) {
      console.warn('[voice] Could not move the creator into the new channel:', error.message);
      return false;
    }
  }

  /**
   * Deletes a tracked channel when its last member leaves. If the creator leaves
   * while other members remain, the channel stays until it is empty.
   */
  async handleVoiceStateUpdate(oldState, newState) {
    let changed = false;

    // Clean up a channel before a possible join-to-create call. Otherwise a
    // member switching from an empty temporary channel into the hub waits for
    // the new channel before the old one is deleted.
    if (oldState?.channelId && oldState.channelId !== newState?.channelId) {
      changed = (await this.deleteIfEmpty(oldState)) || changed;
    }
    if (newState?.channelId && oldState?.channelId !== newState.channelId) {
      changed = (await this.handleJoinToCreate(newState)) || changed;
    }

    // A channel with a member limit closes when it is full and opens again
    // when a member leaves. A manual lock is never removed here.
    changed = (await this.syncAutoLock(oldState, newState)) || changed;

    return changed;
  }

  /** The temporary channel the member is connected to and owns, or a reason. */
  ownedChannelFor(interaction) {
    const guild = interaction?.guild;
    const userId = interaction?.user?.id;
    if (!guild || !userId) return { ok: false, reason: 'outside' };

    const channelId = this.voiceChannelIdFor(
      guild,
      userId,
      guild.members?.cache?.get?.(userId),
    );
    if (!channelId) return { ok: false, reason: 'outside' };

    const session = this.voice.getSession(channelId);
    if (!session) return { ok: false, reason: 'not-temporary' };
    if (session.ownerId !== userId) return { ok: false, reason: 'not-owner' };

    const channel = guild.channels?.cache?.get?.(channelId);
    if (!channel) return { ok: false, reason: 'missing' };
    return { ok: true, channel, session };
  }

  /** Locks or opens the member's own channel. */
  async setLockFromInteraction(interaction, lock) {
    const owned = this.ownedChannelFor(interaction);
    if (!owned.ok) {
      await replyEphemeral(interaction, this.ownerReasonText(owned.reason), { tone: 'error' });
      return false;
    }

    const changed = await this.applyLock(interaction.guild, owned.channel, lock, { auto: false });
    await replyEphemeral(
      interaction,
      changed
        ? lock
          ? yourChannelIsLockedOnlyMembersYou
          : yourChannelIsOpenAgain
        : fableCouldNotChangeTheLock,
      { tone: changed ? 'success' : 'error' },
    );
    return changed;
  }

  /** Sets the member limit of the member's own channel. */
  async setLimitFromInteraction(interaction, limit) {
    const owned = this.ownedChannelFor(interaction);
    if (!owned.ok) {
      await replyEphemeral(interaction, this.ownerReasonText(owned.reason), { tone: 'error' });
      return false;
    }

    const value = Math.max(0, Math.min(99, Number(limit) || 0));
    try {
      await owned.channel.setUserLimit(value, 'Member limit set by the channel owner');
    } catch (error) {
      console.warn('[voice] Could not set the member limit:', error.message);
      await replyEphemeral(interaction, fableCouldNotChangeTheLimit, {
        tone: 'error',
      });
      return false;
    }

    this.voice.updateSession(owned.channel.id, { userLimit: value });
    await this.syncAutoLock(
      { guild: interaction.guild, channelId: owned.channel.id },
      { guild: interaction.guild, channelId: owned.channel.id },
    );
    await replyEphemeral(
      interaction,
      value > 0
        ? `Your channel now takes up to ${value} ${value === 1 ? 'member' : 'members'}. It locks when it is full and opens again when a member leaves.`
        : memberLimitIsRemoved,
      { tone: 'success' },
    );
    return true;
  }

  /** A short answer for a command that found no channel of the member. */
  ownerReasonText(reason) {
    if (reason === 'not-owner') return onlyTheOwnerOfThisChannelCan;
    if (reason === 'not-temporary') return thisChannelIsNotATemporaryFable;
    if (reason === 'missing') return channelNoLongerExists;
    return joinYourOwnTemporaryVoiceChannelFirst;
  }

  /** Counts the members in one voice channel through the voice states. */
  countVoiceMembers(guild, channelId) {
    const states = guild?.voiceStates?.cache;
    if (states && typeof states.values === 'function') {
      let count = 0;
      for (const state of states.values()) {
        if (state.channelId === channelId) count += 1;
      }
      return count;
    }
    return guild?.channels?.cache?.get?.(channelId)?.members?.size ?? 0;
  }

  /** Applies the lock by denying Connect to @everyone, or by clearing the deny. */
  async applyLock(guild, channel, lock, { auto = false } = {}) {
    const everyone = guild?.roles?.everyone ?? channel?.guild?.roles?.everyone;
    if (!everyone || !channel?.permissionOverwrites?.edit) return false;

    try {
      await channel.permissionOverwrites.edit(
        everyone,
        { Connect: lock ? false : null },
        { reason: lock ? 'Temporary voice channel locked' : 'Temporary voice channel unlocked' },
      );
    } catch (error) {
      console.warn('[voice] Could not change the lock of a channel:', error.message);
      return false;
    }

    this.voice.updateSession(channel.id, { locked: lock, autoLocked: lock ? auto : false });
    return true;
  }

  /** Locks a full channel with a member limit, and opens it after a member left. */
  async syncAutoLock(oldState, newState) {
    const guild = newState?.guild ?? oldState?.guild;
    if (!guild) return false;

    const channelIds = new Set(
      [oldState?.channelId, newState?.channelId].filter((id) => typeof id === 'string' && id),
    );
    let changed = false;

    for (const channelId of channelIds) {
      const session = this.voice.getSession(channelId);
      if (!session || session.userLimit <= 0) continue;

      const channel = guild.channels?.cache?.get?.(channelId);
      if (!channel) continue;

      const count = this.countVoiceMembers(guild, channelId);
      if (count >= session.userLimit && !session.locked) {
        changed = (await this.applyLock(guild, channel, true, { auto: true })) || changed;
      } else if (count < session.userLimit && session.locked && session.autoLocked) {
        changed = (await this.applyLock(guild, channel, false, { auto: false })) || changed;
      }
    }

    return changed;
  }

  /** Deletes a tracked channel immediately when its last member leaves. */
  async deleteIfEmpty(oldState) {
    const channelId = oldState?.channelId;
    if (!channelId) return false;

    const session = this.voice.getSession(channelId);
    if (!session) return false;

    const channel =
      this.client.channels.cache?.get(channelId) ??
      oldState.channel ??
      (await this.client.channels.fetch(channelId).catch(() => null));
    if (!channel) {
      this.clearEmptyCleanup(channelId);
      this.voice.removeSession(channelId);
      return true;
    }

    const remaining = this.remainingVoiceMembers(
      oldState.guild ?? oldState.member?.guild ?? channel.guild,
      channel,
      oldState.id ?? oldState.member?.id,
    );
    if (remaining > 0) return false;

    return this.deleteSessionChannel(channel, session);
  }

  /**
   * Counts the remaining voice states instead of the potentially stale channel
   * member cache. The gateway updates voiceStates before emitting the event.
   */
  remainingVoiceMembers(guild, channel, leavingId) {
    const states = guild?.voiceStates?.cache;
    if (states && typeof states.values === 'function') {
      let count = 0;
      for (const state of states.values()) {
        if (state.channelId !== channel.id) continue;
        if (leavingId && state.id === leavingId) continue;
        count += 1;
      }
      return count;
    }

    const members = channel.members;
    if (typeof members?.filter === 'function') {
      return members.filter((member) => member.id !== leavingId).size;
    }
    return members?.size ?? 0;
  }

  /** Handles the configured voice channel that acts as a channel factory. */
  async handleJoinToCreate(state) {
    const guild = state?.guild ?? state?.member?.guild;
    const channelId = state?.channelId;
    if (!guild || !channelId) return false;

    const config = this.voice.get(guild.id);
    if (!config.enabled || !config.triggerChannelId || channelId !== config.triggerChannelId) {
      return false;
    }
    if (this.voice.getSession(channelId)) return false;

    let member = state.member ?? null;
    if (!member && guild.members?.fetch) {
      member = await guild.members.fetch(state.id).catch(() => null);
    }
    if (!member || member.user?.bot || member.id === this.client.user?.id) return false;

    await this.createForMember(member);
    return true;
  }

  async handleChannelDelete(channel) {
    if (!channel?.id) return false;
    this.clearEmptyCleanup(channel.id);
    if (!this.voice.getSession(channel.id)) return false;
    this.voice.removeSession(channel.id);
    return true;
  }

  /** Removes sessions whose channel is gone and optionally empty channels. */
  async reconcileGuild(guild, { deleteEmpty = true } = {}) {
    let changed = 0;
    for (const session of this.voice.sessionsForGuild(guild.id)) {
      const channel =
        guild.channels.cache.get(session.channelId) ??
        (await this.client.channels.fetch(session.channelId).catch(() => null));

      if (!channel || channel.guildId !== guild.id) {
        this.clearEmptyCleanup(session.channelId);
        this.voice.removeSession(session.channelId);
        changed += 1;
        continue;
      }
      if (deleteEmpty && (channel.members?.size ?? 0) === 0) {
        const age = sessionAgeMs(session);
        if (age >= this.emptyGraceMs) {
          if (await this.deleteSessionChannel(channel, session)) changed += 1;
        } else {
          this.scheduleEmptyCleanup(channel, session, this.emptyGraceMs - age);
        }
      }
    }
    return changed;
  }

  async reconcileAll() {
    let changed = 0;
    for (const guild of this.client.guilds.cache.values()) {
      try {
        changed += await this.reconcileGuild(guild);
      } catch (error) {
        console.warn(`[voice] Could not clean up the voice channels of ${guild.name}:`, error.message);
      }
    }
    return changed;
  }

  async deleteSessionChannel(channel, session) {
    this.clearEmptyCleanup(channel.id);
    try {
      await channel.delete(temporaryVoiceChannelIsEmpty);
    } catch (error) {
      if (error?.code !== 10003) {
        console.warn('[voice] Could not delete an empty voice channel:', error.message);
        return false;
      }
    }
    this.voice.removeSession(session.channelId);
    return true;
  }

  /** Number of tracked channels that still exist in the guild cache. */
  activeCount(guild) {
    return this.voice
      .sessionsForGuild(guild.id)
      .filter((session) => guild.channels.cache.has(session.channelId)).length;
  }
}
