/**
 * Join-role rules: who gets which role on join, plus the catch-up recheck.
 *
 * The rules are stored per server; the dashboard edits them through
 * routes/joinRoles.js.
 */

import {
  hasMembershipScreening,
  isJoinRoleRecheckDue,
  recentJoinRoleCandidates,
} from '../lib/joinRoles/index.js';

/** One catch-up run at a time, whether it comes from the timer or the dashboard. */
let recheckBusy = false;

/** The rules that still have something to assign while the module is on. */
export function activeJoinRules(config) {
  if (!config.enabled) return [];
  return config.rules.filter((rule) => rule.enabled && rule.roleIds.length);
}

/** Gives a member the roles of one rule. */
export async function assignJoinRoles(member, roleIds, reason = 'Join roles') {
  if (member.user.bot) return 0;

  const validRoleIds = roleIds.filter((roleId) => member.guild.roles.cache.has(roleId));
  if (!validRoleIds.length) return 0;

  try {
    await member.roles.add(validRoleIds, reason);
    console.log(`[join-roles] Assigned ${validRoleIds.length} role(s) to ${member.user.tag}.`);
    return validRoleIds.length;
  } catch (error) {
    console.warn(`[join-roles] Could not assign roles to ${member.user.tag}:`, error.message);
    return 0;
  }
}

/** Schedules every enabled rule with its own wait so none races the join event. */
export function scheduleJoinRoles(stores, member) {
  if (member.user.bot) return;
  const config = stores.joinRoles.get(member.guild.id);
  const rules = activeJoinRules(config);
  if (!rules.length) return;
  if (member.pending && config.waitForScreening) {
    console.log(`[join-roles] Waiting for ${member.user.tag} to pass membership screening.`);
    return;
  }

  for (const rule of rules) {
    setTimeout(() => {
      // The rule may have been edited or switched off during the wait.
      const current = stores.joinRoles.get(member.guild.id);
      const pending = current.enabled
        ? current.rules.find((item) => item.id === rule.id)
        : null;
      if (!pending?.enabled || !pending.roleIds.length) return;
      void assignJoinRoles(member, pending.roleIds, 'Join roles');
    }, rule.waitSeconds * 1000);
  }
}

/** Catches up one guild; it only adds missing roles and never removes anything. */
export async function runJoinRoleRecheckForGuild(stores, guild, state) {
  const fetched = await guild.members.fetch();
  const now = Date.now();
  const candidates = recentJoinRoleCandidates([...fetched.values()], state, now, {
    screeningEnabled: hasMembershipScreening(guild),
  });

  let addedMembers = 0;
  let addedRoles = 0;
  for (const candidate of candidates) {
    const assigned = await assignJoinRoles(
      candidate.member,
      candidate.roleIds,
      'Join roles catch-up',
    );
    if (assigned > 0) {
      addedMembers += 1;
      addedRoles += assigned;
    }
  }

  stores.joinRoles.markRecheck(guild.id, new Date(now));
  if (addedMembers) {
    console.log(
      `[join-roles] Added ${addedRoles} missing role(s) for ${addedMembers} recent member(s) on ${guild.name}.`,
    );
  }

  return {
    checked: fetched.size,
    added: addedMembers,
    rolesAdded: addedRoles,
    at: new Date(now).toISOString(),
  };
}

/**
 * Catches up members whose join event was missed, for example while the bot
 * was offline. It only adds missing roles and never removes anything.
 */
export async function runJoinRoleRechecks(client, stores) {
  if (recheckBusy || !client.isReady()) return;
  recheckBusy = true;
  try {
    await recheckAllGuilds(client, stores);
  } finally {
    recheckBusy = false;
  }
}

async function recheckAllGuilds(client, stores) {
  for (const guild of client.guilds.cache.values()) {
    const state = stores.joinRoles.get(guild.id);
    if (!isJoinRoleRecheckDue(state)) continue;

    try {
      await runJoinRoleRecheckForGuild(stores, guild, state);
    } catch (error) {
      console.warn(
        `[join-roles] Could not check recent joins on ${guild.name}:`,
        error.message,
      );
    }
  }
}

/**
 * Runs the check for one guild on demand; the dashboard uses this for its
 * manual button. One shared flag stops the sweep and the button from running
 * the same check twice.
 */
export async function runJoinRoleRecheckNow(client, stores, guild) {
  if (recheckBusy || !client.isReady()) return null;
  recheckBusy = true;
  try {
    return await runJoinRoleRecheckForGuild(stores, guild, stores.joinRoles.get(guild.id));
  } finally {
    recheckBusy = false;
  }
}
