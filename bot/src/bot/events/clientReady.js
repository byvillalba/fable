/**
 * The once-per-login work: restore panels, run the first sweeps and reports.
 *
 * Discord reconnects during the day, so everything here must tolerate running
 * more than once.
 */

import { Events } from 'discord.js';
import { sweepArchivedApplications } from '../../lib/applications/index.js';
import { getConnectTrust } from '../../lib/core/connectTrust.js';
import { clearStalePreviews } from '../../lib/publishing/index.js';
import { ensureRoleMenuResetAction } from '../../lib/roleSelection/index.js';
import {
  pruneInviteStats,
  pruneWarnings,
  startJobs,
  sweepGuildRetention,
  trackedGuildIds,
} from '../jobs.js';

/**
 * Everything that has to happen once after login: restore panels, sweep data
 * whose retention ran out while the bot was offline, and start the timers.
 */
export function registerClientReady(client, stores) {
  client.once(Events.ClientReady, async (readyClient) => {
    console.log(`✅ Logged in as ${readyClient.user.tag}`);
    console.log(`📡 Active on ${readyClient.guilds.cache.size} guild(s).`);
    console.log(`⚙️  ${client.commands.size} command(s) loaded.`);

    // Report this installation and load the operator's policy. Without a
    // heartbeat Fable Connect stops trusting the deployment and closes its
    // dashboard, which is the point: the check cannot be removed locally.
    void getConnectTrust()?.start();

    // Backfill the reset action for role menus saved before this feature existed.
    for (const guild of readyClient.guilds.cache.values()) {
      for (const menu of stores.roleMenus.list(guild.id)) {
        try {
          await ensureRoleMenuResetAction(stores.actions, guild, menu);
        } catch (error) {
          console.warn(
            `[role-menus] Could not create the reset action for ${menu.id}:`,
            error.message,
          );
        }
      }
    }

    // Drop reset buttons whose menu was deleted while the bot was offline.
    for (const action of stores.actions.list()) {
      if (action.type !== 'role-reset') continue;
      const menu = stores.roleMenus.get(action.roleMenuId);
      if (menu && menu.guildId === action.guildId) continue;
      try {
        await stores.actions.remove(action.id);
      } catch (error) {
        console.warn(
          `[role-menus] Could not remove the orphaned reset action ${action.id}:`,
          error.message,
        );
      }
    }

    stores.presence.apply(client);

    await sweepGuildRetention(stores);
    // Sweep before reconciling so data whose 30 days expired while the bot was
    // offline is still deleted, even if the server is present again now.
    await stores.retention.reconcile(
      new Set(readyClient.guilds.cache.keys()),
      trackedGuildIds(stores),
    );

    pruneInviteStats(stores);
    pruneWarnings(stores);
    await stores.voiceChannelManager.reconcileAll();

    for (const guild of readyClient.guilds.cache.values()) {
      const config = stores.invites.get(guild.id);
      if (config.enabled || config.trackingEnabled) await stores.inviteTracker.refresh(guild);
    }

    // Re-create or refresh the spam-trap panel after a restart, so a deleted
    // panel does not silently disable the channel.
    for (const guild of readyClient.guilds.cache.values()) {
      if (!stores.security.get(guild.id).candyEnabled) continue;
      const result = await stores.securityEnforcer.syncCandyPanel(guild);
      if (!result.ok) {
        console.warn(`[security] Could not restore the panel in ${guild.name}:`, result.message);
      }
    }

    // A publishing preview lives in memory only, so a restart leaves every
    // preview message of a team channel without a draft behind it.
    for (const guild of readyClient.guilds.cache.values()) {
      try {
        await clearStalePreviews(readyClient, stores.publishing, guild.id);
      } catch (error) {
        console.warn(`[publishing] Could not clear the old previews in ${guild.name}:`, error.message);
      }
    }

    void sweepArchivedApplications({ client, applications: stores.applications }).catch((error) =>
      console.warn('[applications] Could not sweep archived tickets:', error.message),
    );

    startJobs(client, stores);

    // Begin measuring right away and apply the saved settings after a restart.
    stores.dynamicSlowModeManager?.start();
    void stores.dynamicSlowModeManager?.sweep().catch((error) => {
      console.warn('[slow-mode] Could not apply the startup slow mode:', error.message);
    });

    // Put every sticky message back at the bottom after a restart.
    void stores.stickyMessageManager?.refreshAll().catch((error) => {
      console.warn('[sticky] Could not restore the sticky messages:', error.message);
    });
  });
}
