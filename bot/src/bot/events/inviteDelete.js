/**
 * Removes an invite from the tracker when Discord deletes it.
 *
 * Keeps the use counts of the invite leaderboard correct.
 */

import { Events } from 'discord.js';

/** Keeps the tracker's invite-use counts correct when an invite disappears. */
export function registerInviteDelete(client, stores) {
  client.on(Events.InviteDelete, (invite) => {
    const config = stores.invites.get(invite.guild?.id);
    if (!config.enabled && !config.trackingEnabled) return;
    stores.inviteTracker.deleted(invite);
  });
}
