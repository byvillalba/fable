/**
 * Every answer of /setup is a private Components V2 message.
 *
 * One helper keeps the shape in one place, so a new subcommand cannot fall back
 * to a plain chat message by accident.
 */

import { MessageFlags } from 'discord.js';
import { containerPayload } from '../shared/embedV2.js';

/** A private Components V2 payload with the text inside one container. */
export function setupReplyPayload(content, { tone = 'default' } = {}) {
  return containerPayload(content, { ephemeral: true, tone });
}

/**
 * The text of a Components V2 payload; used by the tests and the logs.
 *
 * Section text sits one level deeper than a plain text display, so the walk
 * goes down every child.
 */
export function setupReplyText(payload) {
  const collect = (node) => {
    if (!node || typeof node !== 'object') return [];
    const data = node.data ?? node;
    const own = typeof data.content === 'string' ? [data.content] : [];
    // A builder keeps its children in `components`, plain JSON in `data.components`.
    const list = Array.isArray(node.components)
      ? node.components
      : Array.isArray(data.components)
        ? data.components
        : [];
    return [...own, ...list.flatMap(collect)];
  };

  const components = Array.isArray(payload?.components) ? payload.components : [];
  return components.flatMap(collect).filter(Boolean).join('\n');
}

/** True when a payload is a Components V2 message. */
export function isComponentsV2Payload(payload) {
  return Boolean(Number(payload?.flags ?? 0) & MessageFlags.IsComponentsV2);
}
