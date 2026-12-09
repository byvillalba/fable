/**
 * Membership screening passed: apply the join roles that waited for it.
 *
 * A role change also rechecks the rules, so a member does not keep a role the
 * rules no longer grant.
 */

import { Events } from 'discord.js';
import { activeJoinRules, assignJoinRoles } from '../joinRoles.js';

/**
 * Membership screening passed: the join-role rules that wait for screening can
 * run now. Join roles were skipped while `pending` was true.
 */
export function registerGuildMemberUpdate(client, stores) {
  client.on(Events.GuildMemberUpdate, (oldMember, newMember) => {
    if (!oldMember.pending || newMember.pending) return;
    const config = stores.joinRoles.get(newMember.guild.id);
    const rules = activeJoinRules(config);
    if (!rules.length || !config.waitForScreening) return;
    for (const rule of rules) {
      void assignJoinRoles(newMember, rule.roleIds, 'Membership screening passed');
    }
  });
}
