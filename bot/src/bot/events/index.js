/**
 * Registers every Discord listener, in the order Fable has always used.
 *
 * The order is behaviour, not style: interactions run before messages, and the
 * application flow before the generic handlers.
 */

import { registerChannelDelete } from './channelDelete.js';
import { registerClientReady } from './clientReady.js';
import { registerGuildAuditLogEntryCreate } from './guildAuditLogEntryCreate.js';
import { registerGuildCreate } from './guildCreate.js';
import { registerGuildDelete } from './guildDelete.js';
import { registerGuildMemberAdd } from './guildMemberAdd.js';
import { registerGuildMemberUpdate } from './guildMemberUpdate.js';
import { registerInteractionCreate } from './interactionCreate.js';
import { registerInviteCreate } from './inviteCreate.js';
import { registerInviteDelete } from './inviteDelete.js';
import { registerMessageCreate } from './messageCreate.js';
import { registerVoiceStateUpdate } from './voiceStateUpdate.js';

/**
 * Registers every Discord listener, in the order Fable has always used.
 *
 * The order inside one event type is behaviour: GuildMemberAdd runs join
 * roles, then security, then the welcome DM, then the invite log, and
 * MessageCreate counts slow mode, then runs the security check, then empties
 * the clean channel. Do not reorder.
 */
export function registerEvents(client, stores) {
  registerClientReady(client, stores);
  registerGuildAuditLogEntryCreate(client, stores);
  registerInteractionCreate(client, stores);
  registerGuildCreate(client, stores);
  registerGuildDelete(client, stores);
  registerInviteCreate(client, stores);
  registerInviteDelete(client, stores);
  registerGuildMemberAdd(client, stores);
  registerVoiceStateUpdate(client, stores);
  registerChannelDelete(client, stores);
  registerMessageCreate(client, stores);
  registerGuildMemberUpdate(client, stores);
}
