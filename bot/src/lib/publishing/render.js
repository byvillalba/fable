/**
 * Fills a publishing template with the values of one post.
 *
 * A template keeps placeholders like `{title}` in its text. The renderer
 * replaces only the keys the template declares, so a stray brace in a title
 * stays readable. Rendering happens on the bot for the dashboard and for the
 * Discord panel, so both paths produce the same message.
 */

import { MAX_VARIABLE_VALUE } from './constants.js';

// Custom keys use underscores; the built-in ones use dots (`{server.name}`).
const PLACEHOLDER = /\{([a-z][a-z0-9_.]{0,31})\}/g;

export function placeholderKeys(part) {
  const keys = new Set();
  const add = (value) => {
    if (typeof value !== 'string') return;
    for (const match of value.matchAll(PLACEHOLDER)) keys.add(match[1]);
  };
  const walkNodes = (nodes) => {
    for (const node of nodes || []) {
      if (!node || typeof node !== 'object') continue;
      if (typeof node.content === 'string') add(node.content);
      if (Array.isArray(node.items)) walkNodes(node.items);
    }
  };

  if (!part || typeof part !== 'object') return keys;
  add(part.content);
  if (part.embed) {
    add(part.embed.title);
    add(part.embed.description);
    add(part.embed.author?.name);
    add(part.embed.footer?.text);
    add(part.embed.imageUrl);
    add(part.embed.thumbnailUrl);
    for (const field of part.embed.fields || []) {
      add(field?.name);
      add(field?.value);
    }
  }
  walkNodes(part.nodes);
  return keys;
}

/** Replaces the known placeholders in one string. */
export function renderText(value, values) {
  if (typeof value !== 'string' || !value) return value;
  return value.replace(PLACEHOLDER, (match, key) =>
    Object.prototype.hasOwnProperty.call(values, key) ? String(values[key] ?? '') : match,
  );
}

function renderEmbed(embed, values) {
  if (!embed || typeof embed !== 'object') return embed;
  return {
    ...embed,
    title: renderText(embed.title, values),
    description: renderText(embed.description, values),
    imageUrl: renderText(embed.imageUrl, values),
    thumbnailUrl: renderText(embed.thumbnailUrl, values),
    author: embed.author
      ? {
          ...embed.author,
          name: renderText(embed.author.name, values),
          iconUrl: renderText(embed.author.iconUrl, values),
        }
      : embed.author,
    footer: embed.footer
      ? {
          ...embed.footer,
          text: renderText(embed.footer.text, values),
          iconUrl: renderText(embed.footer.iconUrl, values),
        }
      : embed.footer,
    fields: (embed.fields || []).map((field) => ({
      ...field,
      name: renderText(field.name, values),
      value: renderText(field.value, values),
    })),
  };
}

function renderNodes(nodes, values) {
  return (nodes || []).map((node) => {
    if (!node || typeof node !== 'object') return node;
    if (node.type === 'container') {
      return { ...node, items: renderNodes(node.items, values) };
    }
    if (typeof node.content === 'string') {
      return { ...node, content: renderText(node.content, values) };
    }
    if (node.type === 'media') {
      return {
        ...node,
        items: (node.items || []).map((item) => ({
          ...item,
          url: renderText(item?.url, values),
          description: renderText(item?.description, values),
        })),
      };
    }
    return node;
  });
}

/** The message part with every placeholder filled in. */
export function renderPart(part, values) {
  const filled = values && typeof values === 'object' ? values : {};
  const copy = structuredClone(part);
  if (copy.mode === 'components' || Array.isArray(copy.nodes)) {
    return { ...copy, nodes: renderNodes(copy.nodes, filled) };
  }
  return {
    ...copy,
    content: renderText(copy.content, filled),
    embed: renderEmbed(copy.embed, filled),
  };
}

/**
 * Adds the role mentions. A Components V2 message cannot carry `content`, so the
 * mentions become a text block in front of the other blocks there.
 */
export function withPing(part, roleIds, ping) {
  const roles = (Array.isArray(roleIds) ? roleIds : [roleIds])
    .map((roleId) => String(roleId ?? '').trim())
    .filter(Boolean);
  if (!ping || !roles.length) return part;
  const mention = roles.map((roleId) => `<@&${roleId}>`).join(' ');
  if (part.mode === 'components' || Array.isArray(part.nodes)) {
    const nodes = Array.isArray(part.nodes) ? part.nodes : [];
    return { ...part, nodes: [{ type: 'content', content: mention, button: null }, ...nodes] };
  }
  return { ...part, content: part.content ? `${mention}\n${part.content}` : mention };
}

/**
 * Gives an embed without a color the default color of its template. A
 * Components V2 message keeps its own container colors.
 */
export function withDefaultColor(part, color) {
  const hex = String(color ?? '').trim();
  if (!hex || !part || part.mode === 'components' || Array.isArray(part.nodes)) return part;
  if (!part.embed || part.embed.color) return part;
  return { ...part, embed: { ...part.embed, color: hex } };
}

/**
 * Checks the values of one post. A required field must not be empty, a value
 * must fit its length, and a URL variable must be a link.
 */
export function validateValues(template, values) {
  const out = {};
  for (const variable of template?.variables ?? []) {
    const raw = values?.[variable.key];
    const value = typeof raw === 'string' ? raw : '';
    if (variable.required && !value.trim()) {
      throw new Error(`"${variable.label}" is required.`);
    }
    if (value.length > Math.min(variable.maxLength || MAX_VARIABLE_VALUE, MAX_VARIABLE_VALUE)) {
      throw new Error(`"${variable.label}" is too long.`);
    }
    if (variable.type === 'url' && value.trim()) {
      let parsed;
      try {
        parsed = new URL(value.trim());
      } catch {
        throw new Error(`"${variable.label}" must be a valid URL.`);
      }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new Error(`"${variable.label}" must start with http:// or https://.`);
      }
    }
    out[variable.key] = value;
  }
  return out;
}
