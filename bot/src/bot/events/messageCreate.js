/**
 * The message listener: dynamic slow mode, mention reactions, the security
 * checks, auto delete and sticky messages.
 *
 * Five handlers react to every message, in this order: slow mode counts it
 * first, the mention reaction adds its emoji second, security checks it third,
 * auto delete removes it fourth, sticky messages move the sticky message down
 * fifth.
 */

import { Events } from 'discord.js';
import { reactToMention } from '../../lib/mentionReaction/index.js';

/**
 * Five handlers react to messages: dynamic slow mode counts them, the mention
 * reaction answers a bot mention, security checks them, auto delete removes the
 * human ones in a clean channel and sticky messages repost the sticky message.
 */
export function registerMessageCreate(client, stores) {
  // 1. Dynamic slow mode: count the message per channel.
  client.on(Events.MessageCreate, (message) => {
    stores.dynamicSlowModeManager?.record(message);
  });

  // 2. Mentions: add the saved emoji when someone tags the bot.
  client.on(Events.MessageCreate, (message) => {
    void reactToMention(message, { client, stores }).catch((error) => {
      console.warn('[mention] Could not add the reaction:', error.message);
    });
  });

  // 3. Security: duplicate detection and the other message checks.
  client.on(Events.MessageCreate, (message) => {
    void stores.securityEnforcer.handleMessage(message).catch((error) => {
      console.warn('[security] Could not check a message:', error.message);
    });
  });

  // 4. Auto delete: empty the configured clean channel.
  client.on(Events.MessageCreate, (message) => {
    void stores.autoDeleteManager?.handleMessage(message);
  });

  // 5. Sticky messages: delete the old message and post it again below the new one.
  client.on(Events.MessageCreate, (message) => {
    void stores.stickyMessageManager?.handleMessage(message).catch((error) => {
      console.warn('[sticky] Could not refresh the sticky message:', error.message);
    });
  });
}
