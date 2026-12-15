/**
 * The background timers: retention, scheduled messages, invite stats, warnings.
 *
 * Started in src/index.js and stopped on shutdown. Every job must be
 * idempotent, because a restart runs it again.
 */

import { ARCHIVE_SWEEP_INTERVAL_MS, sweepArchivedApplications } from '../lib/applications/index.js';
import { RECHECK_TICK_MS } from '../lib/joinRoles/index.js';
import { renewTeamChannels } from '../lib/team/index.js';
import { sendMessage } from '../messages/compose.js';
import { runJoinRoleRechecks } from './joinRoles.js';

const SCHEDULER_INTERVAL_MS = 15_000;
const RETENTION_SWEEP_MS = 24 * 60 * 60 * 1000;
const VOICE_SWEEP_MS = 10 * 60 * 1000;
const TEAM_LINK_SWEEP_MS = 60 * 60 * 1000;

const timers = {};
let schedulerBusy = false;
let retentionBusy = false;

/** Every guild id that currently has data in one of Fable's stores. */
export function trackedGuildIds(stores) {
  const ids = new Set();
  for (const guildId of [
    ...stores.settings.listGuildIds(),
    ...stores.invites.listGuildIds(),
    ...stores.inviteStats.listGuildIds(),
    ...stores.welcome.listGuildIds(),
    ...stores.moderation.listGuildIds(),
    ...stores.security.listGuildIds(),
    ...stores.voiceChannels.listGuildIds(),
    ...stores.dynamicSlowMode.listGuildIds(),
    ...stores.autoDelete.listGuildIds(),
    ...stores.stickyMessages.listGuildIds(),
    ...stores.warnings.listGuildIds(),
    ...stores.joinRoles.listGuildIds(),
    ...stores.actions.listGuildIds(),
    ...stores.roleMenus.listGuildIds(),
    ...stores.stats.listGuildIds(),
    ...stores.applications.listGuildIds(),
    ...stores.team.listGuildIds(),
    ...stores.teamMonitoring.listGuildIds(),
    ...(stores.publishing?.listGuildIds?.() ?? []),
  ]) {
    if (guildId) ids.add(guildId);
  }
  for (const draft of stores.messages.listDrafts()) {
    if (draft.guildId) ids.add(draft.guildId);
  }
  for (const template of stores.messages.listTemplates()) {
    if (template.guildId) ids.add(template.guildId);
  }
  for (const item of stores.messages.listScheduled()) {
    if (item.guildId) ids.add(item.guildId);
  }
  return ids;
}

/** Removes all server-scoped Fable data after the retention period. */
export async function purgeGuildData(stores, guildId) {
  await stores.welcome.removeForGuild(guildId);
  await stores.invites.removeForGuild(guildId);
  await stores.inviteStats.removeForGuild(guildId);
  await stores.settings.removeForGuild(guildId);
  await stores.moderation.removeForGuild(guildId);
  await stores.security.removeForGuild(guildId);
  await stores.voiceChannels.removeForGuild(guildId);
  await stores.dynamicSlowMode.removeForGuild(guildId);
  await stores.autoDelete.removeForGuild(guildId);
  await stores.stickyMessages.removeForGuild(guildId);
  await stores.warnings.removeForGuild(guildId);
  await stores.joinRoles.removeForGuild(guildId);
  await stores.actions.removeForGuild(guildId);
  await stores.messages.removeForGuild(guildId);
  await stores.roleMenus.removeForGuild(guildId);
  stores.stats.removeForGuild(guildId);
  stores.applications.removeForGuild(guildId);
  stores.team.removeForGuild(guildId);
  stores.teamMonitoring.removeForGuild(guildId);
  await stores.canvas.removeForGuild(guildId);
  await stores.publishing?.removeForGuild?.(guildId);
}

/** Applies the per-server invite retention to the stored day buckets. */
export function pruneInviteStats(stores) {
  for (const guildId of stores.invites.listGuildIds()) {
    try {
      stores.inviteStats.prune(guildId, stores.invites.get(guildId).retentionDays);
    } catch (error) {
      console.warn(`[invites] Could not prune the invite counts of ${guildId}:`, error.message);
    }
  }
}

/** Applies each server's warning retention to its stored warning rows. */
export function pruneWarnings(stores) {
  const guildIds = new Set([...stores.moderation.listGuildIds(), ...stores.warnings.listGuildIds()]);
  for (const guildId of guildIds) {
    try {
      stores.warnings.prune(guildId, stores.moderation.stateFor(guildId).warningRetentionDays);
    } catch (error) {
      console.warn(`[warnings] Could not prune the warnings of ${guildId}:`, error.message);
    }
  }
}

/** Deletes data of servers Fable has been absent from for 30 days. */
export async function sweepGuildRetention(stores) {
  if (retentionBusy) return;
  retentionBusy = true;
  try {
    await stores.retention.purgeExpired((guildId) => purgeGuildData(stores, guildId));
    pruneInviteStats(stores);
    pruneWarnings(stores);
  } catch (error) {
    console.warn('[retention] Could not sweep expired server data:', error.message);
  } finally {
    retentionBusy = false;
  }
}

/** Delivers every scheduled message whose time has come, then removes it. */
export async function deliverScheduledMessages(client, stores) {
  if (schedulerBusy || !client.isReady()) return;
  schedulerBusy = true;

  try {
    for (const item of stores.messages.dueScheduled()) {
      try {
        await sendMessage({
          client,
          actions: stores.actions,
          applications: stores.applications,
          stats: stores.stats,
          roleMenus: stores.roleMenus,
          body: { guildId: item.guildId, channelId: item.channelId, parts: item.parts },
        });
        await stores.messages.removeScheduled(item.id);
        console.log(`[scheduled] Sent scheduled message ${item.id}.`);
      } catch (error) {
        await stores.messages.retryScheduled(item.id, error.message);
        console.warn(
          `[scheduled] Could not send scheduled message ${item.id}, retrying in 5 minutes: ${error.message}`,
        );
      }
    }
  } finally {
    schedulerBusy = false;
  }
}

/** Starts every recurring job once. Called when the client becomes ready. */
export function startJobs(client, stores) {
  if (!timers.scheduler) {
    timers.scheduler = setInterval(() => {
      void deliverScheduledMessages(client, stores);
    }, SCHEDULER_INTERVAL_MS);
    deliverScheduledMessages(client, stores);
  }

  if (!timers.retention) {
    timers.retention = setInterval(() => {
      void sweepGuildRetention(stores);
    }, RETENTION_SWEEP_MS);
    timers.retention.unref?.();
  }

  if (!timers.applications) {
    timers.applications = setInterval(() => {
      void sweepArchivedApplications({ client, applications: stores.applications }).catch((error) =>
        console.warn('[applications] Could not sweep archived tickets:', error.message),
      );
    }, ARCHIVE_SWEEP_INTERVAL_MS);
    timers.applications.unref?.();
  }

  if (!timers.joinRoles) {
    timers.joinRoles = setInterval(() => {
      void runJoinRoleRechecks(client, stores);
    }, RECHECK_TICK_MS);
    timers.joinRoles.unref?.();
    void runJoinRoleRechecks(client, stores);
  }

  if (!timers.voice) {
    timers.voice = setInterval(() => {
      void stores.voiceChannelManager.reconcileAll().catch((error) =>
        console.warn('[voice] Could not sweep temporary voice channels:', error.message),
      );
    }, VOICE_SWEEP_MS);
    timers.voice.unref?.();
  }

  if (!timers.teamLinks) {
    const sweepTeamLinks = () => {
      void renewTeamChannels({ client, settings: stores.settings }).catch((error) =>
        console.warn('[team-link] Could not renew team links:', error.message),
      );
    };
    timers.teamLinks = setInterval(sweepTeamLinks, TEAM_LINK_SWEEP_MS);
    timers.teamLinks.unref?.();
    // Catch up on links that expired while the bot was offline.
    sweepTeamLinks();
  }
}

/** Stops every recurring job, so the process can exit. */
export function stopJobs() {
  for (const key of Object.keys(timers)) {
    clearInterval(timers[key]);
    delete timers[key];
  }
}
