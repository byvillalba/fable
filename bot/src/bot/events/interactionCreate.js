/**
 * The single interaction entry point.
 *
 * Policy and security checks run first, then the feature handlers. An unknown
 * interaction is acknowledged, never left unanswered.
 */

import { Events, MessageFlags } from 'discord.js';
import {
  handleApplicationInteraction,
  isApplicationInteraction,
} from '../../lib/applications/index.js';
import { getConnectTrust } from '../../lib/core/connectTrust.js';
import { containerPayload } from '../../lib/shared/embedV2.js';
import { handlePublishingComponent, isPublishingId } from '../../lib/publishing/index.js';
import { handleRoleMenuInteraction, isRoleMenuInteraction } from '../../lib/roleSelection/index.js';
import { handleReportModal, isReportModal } from '../../lib/moderation/report.js';
import { isCandyInfoInteraction } from '../../lib/security/index.js';
import {
  handleTeamReviewInteraction,
  isTeamMonitoringInteraction,
} from '../../lib/monitoring/index.js';
import { handleComponent, replyTeamDisabled, teamModulesEnabled } from '../components.js';
import {
  somethingWentWrongPleaseTryAgainLater,
  somethingWentWrongWithThisApplicationPlease,
  thisBotIsNotAvailable,
  yourAccountIsBlockedFromUsing,
} from '../messages.js';

/**
 * The single interaction entry point. Order matters: the policy and security
 * checks answer before any command runs, and the feature-specific handlers get
 * their turn before the generic button handling.
 */
export function registerInteractionCreate(client, stores) {
  client.on(Events.InteractionCreate, async (interaction) => {
    // Close the window between joining a blocked server and leaving it: no
    // command runs there, even before the leave request finished.
    const connectTrust = getConnectTrust();
    if (connectTrust && interaction.guildId && connectTrust.isGuildBlocked(interaction.guildId)) {
      await interaction.guild?.leave().catch(() => {});
      await interaction
        .reply(containerPayload(thisBotIsNotAvailable, { tone: 'error' }))
        .catch(() => {});
      return;
    }

    // A blocked Discord account may not use commands or buttons either, not just
    // the dashboard. The policy arrives with the heartbeat.
    if (
      connectTrust &&
      interaction.user?.id &&
      connectTrust.isUserBlocked(interaction.user.id)
    ) {
      await interaction
        .reply(containerPayload(yourAccountIsBlockedFromUsing, { tone: 'error' }))
        .catch(() => {});
      return;
    }

    if (isCandyInfoInteraction(interaction)) {
      try {
        await stores.securityEnforcer.handleInteraction(interaction);
      } catch (error) {
        console.error('[security] Could not answer the trap-channel button:', error.message);
      }
      return;
    }

    if (isTeamMonitoringInteraction(interaction)) {
      if (!teamModulesEnabled(stores, interaction.guildId)) {
        await replyTeamDisabled(interaction);
        return;
      }
      try {
        await handleTeamReviewInteraction(interaction, client.teamMonitoring);
      } catch (error) {
        console.error('[team-monitoring] Could not answer an interaction:', error.message);
      }
      return;
    }

    if (isApplicationInteraction(interaction)) {
      if (!teamModulesEnabled(stores, interaction.guildId)) {
        await replyTeamDisabled(interaction);
        return;
      }
      try {
        await handleApplicationInteraction(interaction, {
          client,
          applications: stores.applications,
          actions: stores.actions,
          teamMonitoring: stores.teamMonitoring,
        });
      } catch (error) {
        console.error('[applications] Could not answer an interaction:', error.message);
        const response = {
          content: somethingWentWrongWithThisApplicationPlease,
          flags: MessageFlags.Ephemeral,
        };
        if (interaction.replied || interaction.deferred) {
          await interaction.editReply(response).catch(() => {});
        } else {
          await interaction.reply(response).catch(() => {});
        }
      }
      return;
    }

    if (isRoleMenuInteraction(interaction)) {
      try {
        await handleRoleMenuInteraction(interaction, stores.roleMenus);
      } catch (error) {
        console.error('[role-menus] Could not answer a role selection:', error.message);
      }
      return;
    }

    // The reason modal of /report.
    if (isReportModal(interaction)) {
      try {
        await handleReportModal(interaction, stores);
      } catch (error) {
        console.error('[report] Could not send a report:', error.message);
      }
      return;
    }

    // The publishing panel owns its own modals too: the fill form and the
    // optional blocks of a preview. A modal submit is not a message component,
    // so it needs its own branch before the general component handler.
    if (interaction.isModalSubmit() && isPublishingId(interaction.customId)) {
      try {
        await handlePublishingComponent(interaction, { client, stores });
      } catch (error) {
        console.error('[publishing] Could not answer a modal:', error.message);
      }
      return;
    }

    // Every message component: buttons, text, channel, role and user select
    // menus. A channel dropdown is not a string select, so a narrower test
    // would leave its interaction unanswered.
    if (interaction.isMessageComponent()) {
      try {
        await handleComponent(interaction, client, stores);
      } catch (error) {
        console.error('[components] Could not answer an interaction:', error.message);
      }
      return;
    }

    if (!interaction.isChatInputCommand()) return;

    const command = client.commands.get(interaction.commandName);
    if (!command) {
      console.warn(`[interaction] Unknown command: ${interaction.commandName}`);
      return;
    }

    try {
      await command.execute(interaction);
    } catch (error) {
      console.error(`[interaction] Error in /${interaction.commandName}:`, error);

      const response = containerPayload(somethingWentWrongPleaseTryAgainLater, {
        ephemeral: true,
      });

      if (interaction.replied || interaction.deferred) {
        await interaction.followUp(response).catch(() => {});
      } else {
        await interaction.reply(response).catch(() => {});
      }
    }
  });
}
