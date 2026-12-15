/**
 * Renders and sends the welcome message.
 *
 * The text and the channel come from lib/welcome/; this module only fills the
 * placeholders and sends. It never decides whether the feature is on.
 */

import { AttachmentBuilder, MessageFlags } from 'discord.js';
import { buildComponents, resolvePartComponents } from '../lib/shared/components.js';
import { buildComponentsV2 } from '../lib/shared/componentsV2.js';
import { dateTimeForGuild } from '../lib/shared/dateFormat.js';
import { messageV2Payload } from '../lib/shared/embedV2.js';
import { renderWelcome } from '../lib/welcome/index.js';

/** Replaces welcome placeholders inside the text of Components V2 nodes. */
function applyWelcomePlaceholders(node, member) {
  if ((node.type === 'content' || node.type === 'thumbnail') && typeof node.content === 'string') {
    node.content = renderWelcome(node.content, member);
  }
  if (Array.isArray(node.items)) {
    for (const item of node.items) applyWelcomePlaceholders(item, member);
  }
}

function renderWelcomeNodes(nodes, member) {
  return (nodes || []).map((node) => {
    const copy = structuredClone(node);
    applyWelcomePlaceholders(copy, member);
    return copy;
  });
}

/** Sends the configured welcome DM to a new member. */
export async function sendWelcomeMessage(stores, member) {
  const settingsForGuild = stores.welcome.get(member.guild.id);
  if (!settingsForGuild.enabled) return;
  if (!stores.welcome.hasMessage(member.guild.id)) return;
  if (member.user.bot) return;

  try {
    if (settingsForGuild.mode === 'components') {
      const built = buildComponentsV2(
        renderWelcomeNodes(settingsForGuild.nodes, member),
        stores.actions,
      );
      await member.send({
        flags: MessageFlags.IsComponentsV2,
        components: built.components,
        files: built.files.map((file) => new AttachmentBuilder(file.buffer, { name: file.name })),
      });
    } else {
      let components = [];
      if (settingsForGuild.buttons.length || settingsForGuild.select) {
        try {
          components = buildComponents(
            resolvePartComponents(settingsForGuild, stores.actions, { strict: false }),
          );
        } catch (error) {
          console.warn('[welcome] Could not build the buttons:', error.message);
        }
      }

      const content = stores.welcome.render(member.guild.id, member);
      const payload = messageV2Payload({
        content,
        embed: settingsForGuild.embed,
        rows: components,
        datetime: dateTimeForGuild(member.guild),
      });
      await member.send(payload ?? { content: content || undefined, components });
    }

    console.log(`[welcome] Sent the welcome DM to ${member.user.tag}`);
  } catch (error) {
    // Most common case: the member does not accept DMs from this server.
    console.warn(`[welcome] Could not DM ${member.user.tag}:`, error.message);
  }
}
