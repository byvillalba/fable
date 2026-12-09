/**
 * Creates and cleans up the temporary channels of the join-to-create hubs.
 *
 * A member who joins the hub gets a channel; the channel is deleted once the
 * last member leaves.
 */

import { Events } from 'discord.js';

/** Creates and cleans up the temporary voice channels of the join-to-create hubs. */
export function registerVoiceStateUpdate(client, stores) {
  client.on(Events.VoiceStateUpdate, (oldState, newState) => {
    void stores.voiceChannelManager.handleVoiceStateUpdate(oldState, newState).catch((error) => {
      console.warn('[voice] Could not process a voice state update:', error.message);
    });
  });
}
