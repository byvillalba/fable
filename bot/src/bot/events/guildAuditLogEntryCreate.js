/**
 * Attributes native Discord moderation actions to team members.
 *
 * The monitoring feature reads these entries; the bot needs ViewAuditLog to
 * receive them.
 */

import { Events } from 'discord.js';
import { teamModulesEnabled } from '../components.js';

/** Attributes native Discord moderation actions to team members. */
export function registerGuildAuditLogEntryCreate(client, stores) {
  client.on(Events.GuildAuditLogEntryCreate, (entry, guild) => {
    if (!stores.teamMonitoring || !teamModulesEnabled(stores, guild.id)) return;
    void stores.teamMonitoring.handleAuditEntry(entry, guild).catch((error) => {
      console.warn('[team-monitoring] Could not handle an audit-log entry:', error.message);
    });
  });
}
