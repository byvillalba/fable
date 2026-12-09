/**
 * The message listener: dynamic slow mode, the security checks and auto delete.
 *
 * Three handlers react to every message, in this order: slow mode counts it
 * first, security checks it second, auto delete removes it third.
 */

import { Events } from 'discord.js';

/**
 * Three handlers react to messages: dynamic slow mode counts them, security
 * checks them and auto delete removes the human ones in a clean channel.
 */
export function registerMessageCreate(client, stores) {
  // 1. Dynamic slow mode: count the message per channel.
  client.on(Events.MessageCreate, (message) => {
    stores.dynamicSlowModeManager?.record(message);
  });

  // 2. Security: duplicate detection and the other message checks.
  client.on(Events.MessageCreate, (message) => {
    void stores.securityEnforcer.handleMessage(message).catch((error) => {
      console.warn('[security] Could not check a message:', error.message);
    });
  });

  // 3. Auto delete: empty the configured clean channel.
  client.on(Events.MessageCreate, (message) => {
    void stores.autoDeleteManager?.handleMessage(message);
  });
}
