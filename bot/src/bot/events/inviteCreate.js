/**
 * Feeds a newly created invite into the tracker that resolves who invited whom.
 *
 * The tracker keeps the use counts; this handler only registers the code.
 */

import { Events } from 'discord.js';

/** Feeds a newly created invite into the tracker that resolves who invited whom. */
export function registerInviteCreate(client, stores) {
  client.on(Events.InviteCreate, (invite) => {
    const config = stores.invites.get(invite.guild?.id);
    if (!config.enabled && !config.trackingEnabled) return;
    stores.inviteTracker.created(invite);
  });
}
