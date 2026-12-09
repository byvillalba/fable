/**
 * A new server: report it to Fable Connect and start invite tracking.
 *
 * The retention clock is not started here; it starts when Fable leaves.
 */

import { Events } from 'discord.js';
import { getConnectTrust } from '../../lib/core/connectTrust.js';

/** Reports the new server to Fable Connect and starts tracking its invites. */
export function registerGuildCreate(client, stores) {
  client.on(Events.GuildCreate, (guild) => {
    // A blocked server is left immediately; every other join is reported so the
    // operator can see which installation is on which server.
    void getConnectTrust()?.onGuildJoin(guild);
    void stores.retention
      .markJoined(guild.id)
      .catch((error) =>
        console.warn('[retention] Could not clear the leave marker:', error.message),
      );
    const config = stores.invites.get(guild.id);
    if (!config.enabled && !config.trackingEnabled) return;
    stores.inviteTracker.refresh(guild);
  });
}
