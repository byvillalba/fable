/**
 * Four independent handlers react to a join, in a fixed order.
 *
 * Welcome, join roles, invite tracking and security all look at the same
 * event. Keep the order when adding a fifth.
 */

import { AttachmentBuilder, Events, MessageFlags } from 'discord.js';
import { buildComponents, resolvePartComponents } from '../../lib/shared/components.js';
import { buildComponentsV2 } from '../../lib/shared/componentsV2.js';
import { messageV2Payload } from '../../lib/shared/embedV2.js';
import { dateTimeForGuild } from '../../lib/shared/dateFormat.js';
import { renderInviteEmbed, renderInviteNodes } from '../../lib/invites/index.js';
import { scheduleJoinRoles } from '../joinRoles.js';
import { sendWelcomeMessage } from '../welcomeMessage.js';

/**
 * Four independent handlers react to the same event. Their order is the
 * original one and must stay: join roles are scheduled first, then the
 * security check, then the welcome DM, then the invite log. Each handler
 * decides on its own whether the server has that feature switched on.
 */
export function registerGuildMemberAdd(client, stores) {
  // 1. Join roles: schedule every enabled rule with its own wait.
  client.on(Events.GuildMemberAdd, (member) => {
    scheduleJoinRoles(stores, member);
  });

  // 2. Security: check the new member against the raid and spam rules.
  client.on(Events.GuildMemberAdd, (member) => {
    void stores.securityEnforcer.handleMemberJoin(member).catch((error) => {
      console.warn('[security] Could not check the new member:', error.message);
    });
  });

  // 3. Welcome: send the configured direct message.
  client.on(Events.GuildMemberAdd, async (member) => {
    await sendWelcomeMessage(stores, member);
  });

  // 4. Invites: count the invite and log the join in the configured channel.
  client.on(Events.GuildMemberAdd, async (member) => {
    if (member.user.bot) return;

    const config = stores.invites.get(member.guild.id);
    const tracking = Boolean(config.trackingEnabled);
    const logging = Boolean(config.enabled && config.channelId);
    if (!tracking && !logging) return;

    let usedInvite = null;
    try {
      usedInvite = await stores.inviteTracker.resolveSerialized(member.guild);
    } catch (error) {
      console.warn(`[invites] Could not resolve the invite for ${member.user.tag}:`, error.message);
    }

    // The inviter's total after this join is counted, so the log can show it.
    let inviterInviteCount = 0;
    if (tracking && usedInvite?.inviter?.id) {
      try {
        stores.inviteStats.record(member.guild.id, usedInvite.inviter, member);
        inviterInviteCount = stores.inviteStats.totalFor(member.guild.id, usedInvite.inviter.id);
      } catch (error) {
        console.warn(`[invites] Could not count the invite for ${member.user.tag}:`, error.message);
      }
    }

    if (!logging) return;

    try {
      const channel = await client.channels.fetch(config.channelId).catch(() => null);
      if (
        !channel ||
        channel.guildId !== member.guild.id ||
        !channel.isTextBased() ||
        typeof channel.send !== 'function'
      ) {
        console.warn(`[invites] The configured log channel is unavailable: ${config.channelId}`);
        return;
      }

      const content = stores.invites.render(
        member.guild.id,
        member,
        usedInvite,
        inviterInviteCount,
      );

      if (config.mode === 'components') {
        const built = buildComponentsV2(
          renderInviteNodes(config.nodes, member, usedInvite, inviterInviteCount),
          stores.actions,
        );
        await channel.send({
          flags: MessageFlags.IsComponentsV2,
          components: built.components,
          files: built.files.map(
            (file) => new AttachmentBuilder(file.buffer, { name: file.name }),
          ),
          allowedMentions: { parse: [] },
        });
      } else {
        const embed = renderInviteEmbed(config.embed, member, usedInvite, inviterInviteCount);
        let rows = [];
        if (config.buttons.length || config.select) {
          try {
            rows = buildComponents(
              resolvePartComponents(config, stores.actions, { strict: false }),
            );
          } catch (error) {
            console.warn('[invites] Could not build the buttons:', error.message);
          }
        }

        if (!content.trim() && !embed && !rows.length) {
          console.warn(`[invites] The configured message is empty for ${member.user.tag}.`);
          return;
        }

        const payload = messageV2Payload({
          content,
          embed,
          rows,
          datetime: dateTimeForGuild(member.guild),
        });
        await channel.send({
          ...(payload ?? { content: content || undefined }),
          allowedMentions: { parse: [] },
        });
      }
      console.log(
        `[invites] Logged ${member.user.tag} (invited by ${usedInvite?.inviter?.username ?? 'unknown'}).`,
      );
    } catch (error) {
      console.warn(`[invites] Could not log ${member.user.tag}:`, error.message);
    }
  });
}
