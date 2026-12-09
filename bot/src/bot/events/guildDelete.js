/**
 * Fable was removed from a server: start the 30-day retention clock.
 *
 * The deletion itself runs in jobs.js. This handler only records the leave.
 */

import { Events } from 'discord.js';
import { getConnectTrust } from '../../lib/core/connectTrust.js';

/** Starts the retention clock when Fable is removed from a server. */
export function registerGuildDelete(client, stores) {
  client.on(Events.GuildDelete, (guild) => {
    void getConnectTrust()?.onGuildLeave(guild);
    void stores.retention
      .markLeft(guild.id)
      .catch((error) =>
        console.warn('[retention] Could not save the leave marker:', error.message),
      );
  });
}
