import {
  ActionRowBuilder,
  ContainerBuilder,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  MessageFlags,
  SectionBuilder,
  SeparatorBuilder,
  TextDisplayBuilder,
  ThumbnailBuilder,
} from 'discord.js';
import { COLORS, toneColor } from './colors.js';
import { formatDateTime } from './dateFormat.js';
import { TOO_MANY_COMPONENTS } from './messages.js';

/** Discord allows at most 4000 characters of text per Components V2 message. */
const MAX_TEXT = 4000;
const MAX_CONTAINER_CHILDREN = 10;

function parseColor(value) {
  if (typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 0xffffff) {
    return value;
  }
  const hex = String(value ?? '')
    .trim()
    .replace(/^#/, '');
  return /^[0-9a-fA-F]{6}$/.test(hex) ? Number.parseInt(hex, 16) : null;
}

function isHttpUrl(value) {
  try {
    const url = new URL(String(value ?? ''));
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * An image URL is a public link or an attachment of the same message. The
 * dashboard sends uploaded images as `attachment://<name>`.
 */
function isImageUrl(value) {
  const url = String(value ?? '').trim();
  if (!url) return false;
  if (url.startsWith('attachment://')) return url.length > 'attachment://'.length;
  return isHttpUrl(url);
}

/** An embed timestamp becomes text in the server's saved date/time format. */
function timestampMarkup(value, datetime) {
  if (!value) return '';
  const date = value === true ? new Date() : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return formatDateTime(date, datetime);
}

function addChild(container, child) {
  if (child instanceof TextDisplayBuilder) {
    container.addTextDisplayComponents(child);
  } else if (child instanceof SectionBuilder) {
    container.addSectionComponents(child);
  } else if (child instanceof MediaGalleryBuilder) {
    container.addMediaGalleryComponents(child);
  } else if (child instanceof SeparatorBuilder) {
    container.addSeparatorComponents(child);
  } else if (child instanceof ActionRowBuilder) {
    container.addActionRowComponents(child);
  }
}

/**
 * Turns an embed-shaped object (the stored dashboard format or an
 * EmbedBuilder's `data`) into Components V2 children. The text budget is
 * shared across the whole message so Discord's 4000 character limit holds.
 */
export function embedToV2Children(embed, budget = { text: 0 }, { datetime } = {}) {
  const children = [];
  if (!embed || typeof embed !== 'object') return children;

  const write = (value) => {
    const text = String(value ?? '').trim();
    if (!text) return null;
    const room = MAX_TEXT - budget.text;
    if (room <= 0) return null;
    const fitted = text.length > room ? `${text.slice(0, Math.max(0, room - 1))}…` : text;
    budget.text += fitted.length;
    return fitted;
  };

  const author = write(embed.author?.name ? `-# ${embed.author.name}` : '');
  if (author) children.push(new TextDisplayBuilder().setContent(author));

  const title = write(embed.title);
  if (title) children.push(new TextDisplayBuilder().setContent(`## ${title}`));

  const description = write(embed.description);
  const thumbnail = embed.thumbnail?.url ?? embed.thumbnailUrl;
  if (description || thumbnail) {
    if (isImageUrl(thumbnail)) {
      const section = new SectionBuilder().addTextDisplayComponents(
        new TextDisplayBuilder().setContent(description || '\u200b'),
      );
      section.setThumbnailAccessory(new ThumbnailBuilder().setURL(String(thumbnail)));
      children.push(section);
    } else if (description) {
      children.push(new TextDisplayBuilder().setContent(description));
    }
  }

  const fields = Array.isArray(embed.fields) ? embed.fields : [];
  if (fields.length) {
    let block = '';
    const flush = () => {
      const content = write(block);
      if (content) children.push(new TextDisplayBuilder().setContent(content));
      block = '';
    };
    for (const field of fields) {
      const name = String(field?.name ?? '').trim();
      const value = String(field?.value ?? '').trim();
      if (!name && !value) continue;
      const line = name ? `**${name}**\n${value}` : value;
      if (block && block.length + line.length + 2 > 900) flush();
      block = block ? `${block}\n\n${line}` : line;
    }
    flush();
  }

  const image = embed.image?.url ?? embed.imageUrl;
  if (isImageUrl(image)) {
    // A separator keeps the gallery visually apart from the text above.
    if (children.length) children.push(new SeparatorBuilder().setDivider(false));
    children.push(
      new MediaGalleryBuilder().addItems(
        new MediaGalleryItemBuilder().setURL(String(image)),
      ),
    );
  }

  const footerText = String(embed.footer?.text ?? '').trim();
  const stamp = timestampMarkup(embed.timestamp, datetime);
  const footer = write([footerText, stamp].filter(Boolean).join(' • '));
  if (footer) children.push(new TextDisplayBuilder().setContent(`-# ${footer}`));

  return children.slice(0, MAX_CONTAINER_CHILDREN);
}

/** A plain container for a short reply; the default accent unless one is given. */
export function textContainer(content, { color } = {}) {
  const container = new ContainerBuilder();
  const accent = parseColor(color) ?? COLORS.default;
  container.setAccentColor(accent);
  const text = String(content ?? '').trim();
  if (text) {
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(text.slice(0, MAX_TEXT)),
    );
  }
  return container;
}

/**
 * Ready-to-send Components V2 payload with one container around the text.
 *
 * Private by default: a command answer must not be public. A message that goes
 * into a channel passes `ephemeral: false`.
 */
export function containerPayload(content, { ephemeral = true, tone = 'default', color } = {}) {
  return {
    flags: MessageFlags.IsComponentsV2 | (ephemeral ? MessageFlags.Ephemeral : 0),
    components: [textContainer(content, { color: color ?? toneColor(tone) })],
  };
}

/** Builds a single container for a system message such as a log entry. */
export function embedContainer(embed, { datetime } = {}) {
  const container = new ContainerBuilder();
  container.setAccentColor(parseColor(embed?.color) ?? COLORS.default);
  for (const child of embedToV2Children(embed, { text: 0 }, { datetime })) addChild(container, child);
  return container;
}

/**
 * Builds a Components V2 payload for text plus optional embed content and
 * action rows. Buttons have to live inside the container in V2 messages.
 * Returns null when there is no embed content, so plain text keeps working.
 */
export function messageV2Payload({ content, embed, rows = [], extraContainers = [], files = [], datetime }) {
  if (!embed && !extraContainers.length) return null;

  const components = [];
  const hasMainContent = Boolean(embed || String(content ?? '').trim() || rows.length);

  if (hasMainContent) {
    const container = new ContainerBuilder();
    container.setAccentColor(parseColor(embed?.color) ?? COLORS.default);

    const budget = { text: 0 };
    const children = [];
    const text = String(content ?? '').trim();
    if (text) {
      const room = MAX_TEXT - budget.text;
      const fitted = text.length > room ? `${text.slice(0, Math.max(0, room - 1))}…` : text;
      budget.text += fitted.length;
      children.push(new TextDisplayBuilder().setContent(fitted));
    }

    if (embed) {
      for (const child of embedToV2Children(embed, budget, { datetime })) {
        if (children.length >= MAX_CONTAINER_CHILDREN) break;
        children.push(child);
      }
    }

    for (const row of rows) {
      if (children.length >= MAX_CONTAINER_CHILDREN) break;
      if (row instanceof ActionRowBuilder) children.push(row);
    }

    for (const child of children) addChild(container, child);
    components.push(container);
  }

  for (const container of extraContainers) components.push(container);
  if (components.length > 10) {
    throw new Error(TOO_MANY_COMPONENTS);
  }

  const payload = { flags: MessageFlags.IsComponentsV2, components };
  // Uploaded embed images travel as attachments of the same message.
  if (files.length) payload.files = files;
  return payload;
}
