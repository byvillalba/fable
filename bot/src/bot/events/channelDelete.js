/**
 * Forgets state that points at a channel Discord deleted.
 *
 * Voice sessions, slow-mode, auto-delete and sticky-message channels and stored
 * panels are cleaned up here; a deleted channel cannot be restored.
 */

import { Events } from 'discord.js';

/** Forgets voice sessions and slow-mode channels that no longer exist. */
export function registerChannelDelete(client, stores) {
  client.on(Events.ChannelDelete, (channel) => {
    void stores.voiceChannelManager.handleChannelDelete(channel).catch((error) => {
      console.warn('[voice] Could not remove a deleted voice channel session:', error.message);
    });
    void stores.dynamicSlowModeManager?.handleChannelDelete(channel).catch((error) => {
      console.warn('[slow-mode] Could not clear a deleted slow mode channel:', error.message);
    });
    void stores.autoDeleteManager?.handleChannelDelete(channel).catch((error) => {
      console.warn('[auto-delete] Could not clear a deleted clean channel:', error.message);
    });
    void stores.stickyMessageManager?.handleChannelDelete(channel).catch((error) => {
      console.warn('[sticky] Could not clear a deleted sticky channel:', error.message);
    });
  });
}
