import { ROLE_MENU_PREFIX } from '../roleSelection/index.js';
import { COLOR_HEX } from '../shared/colors.js';
import { cutText } from '../shared/text.js';
import {
  pasteAMessageLinkFirst,
  thatIsNotADiscordMessageLink,
  thatMessageCouldNotBeRead,
  thatMessageHasNoContentToLoad,
} from './messages.js';

/** The link Discord copies for a message: /channels/<server>/<channel>/<message>. */
const MESSAGE_LINK =
  /^(?:https?:\/\/)?(?:(?:www|ptb|canary)\.)?discord(?:app)?\.com\/channels\/(\d{5,25})\/(\d{5,25})\/(\d{5,25})$/i;

const ACTION_ROW = 1;
const BUTTON = 2;
const STRING_SELECT = 3;
const SECTION = 9;
const TEXT_DISPLAY = 10;
const THUMBNAIL = 11;
const MEDIA_GALLERY = 12;
const FILE = 13;
const SEPARATOR = 14;
const CONTAINER = 17;

const V2_TYPES = [SECTION, MEDIA_GALLERY, FILE, SEPARATOR, CONTAINER];
const BUTTON_STYLES = { 1: 'primary', 2: 'secondary', 3: 'success', 4: 'danger', 5: 'link' };
const COMPONENTS_V2_FLAG = 1 << 15;

const MAX_TOP_LEVEL = 10;
const MAX_CONTAINER_ITEMS = 10;
const MAX_GALLERY_ITEMS = 10;
const MAX_ROW_BUTTONS = 5;
const MAX_SELECT_OPTIONS = 25;
const MAX_TEXT = 4000;
const MAX_UPLOAD_BYTES = 8 * 1024 * 1024;
const MAX_TOTAL_BYTES = 20 * 1024 * 1024;
const MAX_DOWNLOAD_MS = 15_000;

function hexColor(value) {
  const number = Number(value);
  if (!Number.isInteger(number) || number < 0 || number > 0xffffff) return '';
  return `#${number.toString(16).padStart(6, '0')}`;
}

function emojiString(emoji) {
  const id = String(emoji?.id ?? '');
  const name = String(emoji?.name ?? '');
  if (id) return `<${emoji?.animated ? 'a' : ''}:${name}:${id}>`;
  return name;
}

/** Breaks a link Discord copied for a message into its three ids. */
export function parseMessageLink(value) {
  const link = String(value ?? '').trim();
  if (!link) throw new Error(pasteAMessageLinkFirst);
  const match = MESSAGE_LINK.exec(link.split(/[?#]/)[0]);
  if (!match) throw new Error(thatIsNotADiscordMessageLink);
  return { guildId: match[1], channelId: match[2], messageId: match[3] };
}

function isComponentsV2Message(raw) {
  if ((Number(raw?.flags ?? 0) & COMPONENTS_V2_FLAG) === COMPONENTS_V2_FLAG) return true;
  return (raw?.components || []).some((component) =>
    V2_TYPES.includes(Number(component?.type)),
  );
}

function resolveUrl(value, attachments) {
  const url = String(value ?? '').trim();
  if (!url) return '';
  if (!url.startsWith('attachment://')) return url;
  return String(attachments.get(url.slice('attachment://'.length))?.url ?? '');
}

/** Downloads an attached image or file so the composer can upload it again. */
async function readUpload(url, attachments, budget) {
  if (!/^https?:/i.test(url)) return null;
  const attachment = [...attachments.values()].find((entry) => entry?.url === url);
  if (Number(attachment?.size ?? 0) > MAX_UPLOAD_BYTES) return null;
  if (budget.bytes >= MAX_TOTAL_BYTES) return null;

  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(MAX_DOWNLOAD_MS) });
    if (!response.ok) return null;
    const data = Buffer.from(await response.arrayBuffer());
    if (!data.length || data.length > MAX_UPLOAD_BYTES) return null;
    budget.bytes += data.length;
    if (budget.bytes > MAX_TOTAL_BYTES) return null;

    const type = String(
      attachment?.content_type ||
        response.headers.get('content-type') ||
        'application/octet-stream',
    ).split(';')[0];
    return {
      name: String(attachment?.name || 'image'),
      type,
      size: data.length,
      dataUrl: `data:${type};base64,${data.toString('base64')}`,
    };
  } catch {
    return null;
  }
}

function buttonFromRaw(raw, actions) {
  if (Number(raw?.type) !== BUTTON) return null;
  const label = cutText(raw.label, 80);
  const emoji = emojiString(raw.emoji);
  const style = BUTTON_STYLES[Number(raw.style)] || 'secondary';

  if (style === 'link') {
    const url = String(raw.url ?? '').trim();
    if (!url) return null;
    return { label: label || 'Open', style, emoji, actionId: '', url, ephemeral: false };
  }

  const match = /^act:([^:]*):([01])$/.exec(String(raw.custom_id ?? ''));
  const actionId = match?.[1] === 'none' ? '' : String(match?.[1] ?? '');
  if (!match || !actionId || (actions && !actions.get(actionId))) return null;

  return {
    label: label || 'Button',
    style,
    emoji,
    actionId,
    url: '',
    ephemeral: match[2] === '1',
  };
}

function selectFromRaw(raw, actions) {
  if (Number(raw?.type) !== STRING_SELECT) return null;
  const options = [];
  for (const option of raw.options || []) {
    const [actionId, ephemeral] = String(option?.value ?? '').split('|');
    if (!actionId || actionId === 'none' || (actions && !actions.get(actionId))) continue;
    options.push({
      label: cutText(option.label, 100),
      description: cutText(option.description, 100),
      actionId,
      ephemeral: ephemeral === '1',
    });
    if (options.length >= MAX_SELECT_OPTIONS) break;
  }
  if (!options.length) return null;
  return { placeholder: cutText(raw.placeholder, 150) || 'Select an option', options };
}

function roleMenuRowFromRaw(raw, roleMenus) {
  if (Number(raw?.type) !== STRING_SELECT) return null;
  const match = /^([^:]+):([^:]+):[01]$/.exec(String(raw.custom_id ?? ''));
  if (!match || match[1] !== ROLE_MENU_PREFIX) return null;
  const menuId = match[2];
  if (typeof roleMenus?.get !== 'function' || !roleMenus.get(menuId)) return null;
  return { type: 'row', kind: 'dropdown', roleMenuId: menuId, buttons: [] };
}

/**
 * Reads one embed. `resolve` turns `attachment://<name>` into the link of the
 * attachment in the same message, so an uploaded image loads as a link.
 */
function embedFromRaw(embed, resolve = (value) => String(value ?? '')) {
  if (!embed || typeof embed !== 'object') return null;
  const fields = (embed.fields || [])
    .slice(0, 25)
    .map((field) => ({
      name: cutText(field.name, 256),
      value: cutText(field.value, 1024),
      inline: Boolean(field.inline),
    }))
    .filter((field) => field.name && field.value);

  const data = {
    title: cutText(embed.title, 256),
    description: cutText(embed.description, 4096),
    color: hexColor(embed.color) || COLOR_HEX.fallback,
    author: {
      name: cutText(embed.author?.name, 256),
      iconUrl: resolve(embed.author?.icon_url),
    },
    footer: {
      text: cutText(embed.footer?.text, 2048),
      iconUrl: resolve(embed.footer?.icon_url),
    },
    imageUrl: resolve(embed.image?.url),
    thumbnailUrl: resolve(embed.thumbnail?.url),
    fields,
    timestamp: Boolean(embed.timestamp),
  };

  if (
    !data.title &&
    !data.description &&
    !data.imageUrl &&
    !data.thumbnailUrl &&
    !data.author.name &&
    !data.footer.text &&
    !data.fields.length
  ) {
    return null;
  }
  return data;
}

function embedPart(raw, actions) {
  const attachments = new Map();
  for (const attachment of raw.attachments || []) {
    const name = String(attachment?.name ?? '');
    if (name) attachments.set(name, attachment);
  }

  const embed = embedFromRaw((raw.embeds || [])[0], (value) => resolveUrl(value, attachments));
  const buttons = [];
  let select = null;

  for (const row of raw.components || []) {
    if (Number(row?.type) !== ACTION_ROW) continue;
    const menu = (row.components || []).find(
      (component) => Number(component?.type) === STRING_SELECT,
    );
    if (menu) {
      select = selectFromRaw(menu, actions) ?? select;
      continue;
    }
    for (const component of row.components || []) {
      const button = buttonFromRaw(component, actions);
      if (button) buttons.push(button);
    }
  }

  const content = cutText(raw.content, 2000);
  if (!content && !embed && !buttons.length && !select) {
    throw new Error(thatMessageHasNoContentToLoad);
  }

  return {
    mode: 'embed',
    content,
    embed,
    buttons: buttons.slice(0, MAX_ROW_BUTTONS),
    select,
    roleMenuIds: [],
  };
}

async function elementFromRaw(raw, context) {
  const type = Number(raw?.type);

  if (type === TEXT_DISPLAY) {
    const content = cutText(raw.content, MAX_TEXT);
    return content.trim() ? { type: 'content', content, button: null } : null;
  }

  if (type === CONTAINER) {
    const items = [];
    for (const child of raw.components || []) {
      const item = await elementFromRaw(child, context);
      if (!item || item.type === 'container') continue;
      items.push(item);
      if (items.length >= MAX_CONTAINER_ITEMS) break;
    }
    if (!items.length) return null;
    return {
      type: 'container',
      accentColor: hexColor(raw.accent_color),
      spoiler: Boolean(raw.spoiler),
      items,
    };
  }

  if (type === SECTION) {
    const content = (raw.components || [])
      .map((child) => cutText(child?.content, MAX_TEXT))
      .filter(Boolean)
      .join('\n');
    const accessory = raw.accessory || null;

    if (Number(accessory?.type) === BUTTON) {
      const button = buttonFromRaw(accessory, context.actions);
      if (!button) return null;
      return { type: 'content', content: content || '\u200b', button };
    }

    if (Number(accessory?.type) === THUMBNAIL) {
      const url = resolveUrl(accessory.media?.url, context.attachments);
      const upload = url ? await readUpload(url, context.attachments, context.budget) : null;
      if (!upload && !/^https?:/i.test(url)) return null;
      return {
        type: 'thumbnail',
        content,
        url: /^https?:/i.test(url) ? url : '',
        upload,
      };
    }

    return content.trim() ? { type: 'content', content, button: null } : null;
  }

  if (type === MEDIA_GALLERY) {
    const items = [];
    for (const item of raw.items || []) {
      const url = resolveUrl(item?.media?.url, context.attachments);
      const upload = url ? await readUpload(url, context.attachments, context.budget) : null;
      if (!upload) continue;
      items.push({ upload });
      if (items.length >= MAX_GALLERY_ITEMS) break;
    }
    if (!items.length) return null;
    return { type: 'media', items };
  }

  if (type === FILE) {
    const url = resolveUrl(raw.file?.url, context.attachments);
    const upload = url ? await readUpload(url, context.attachments, context.budget) : null;
    if (!upload) return null;
    return { type: 'file', upload, spoiler: Boolean(raw.spoiler) };
  }

  if (type === SEPARATOR) {
    return {
      type: 'separator',
      divider: raw.divider !== false,
      spacing: Number(raw.spacing) === 2 ? 'large' : 'small',
    };
  }

  if (type === ACTION_ROW) {
    const menu = (raw.components || []).find(
      (component) => Number(component?.type) === STRING_SELECT,
    );
    if (menu) return roleMenuRowFromRaw(menu, context.roleMenus);

    const buttons = [];
    for (const component of raw.components || []) {
      const button = buttonFromRaw(component, context.actions);
      if (button) buttons.push(button);
      if (buttons.length >= MAX_ROW_BUTTONS) break;
    }
    if (!buttons.length) return null;
    return { type: 'row', kind: 'buttons', buttons };
  }

  return null;
}

async function componentsPart(raw, { actions, roleMenus }) {
  const attachments = new Map();
  for (const attachment of raw.attachments || []) {
    const name = String(attachment?.name ?? '');
    if (name) attachments.set(name, attachment);
  }

  const context = { actions, roleMenus, attachments, budget: { bytes: 0 } };
  const nodes = [];
  for (const component of raw.components || []) {
    const node = await elementFromRaw(component, context);
    if (node) nodes.push(node);
    if (nodes.length >= MAX_TOP_LEVEL) break;
  }

  if (!nodes.length) throw new Error(thatMessageHasNoContentToLoad);
  return { mode: 'components', nodes };
}

/**
 * Turns a message the bot sent into the part the dashboard composer edits.
 * Embed messages load as an embed part, Components V2 messages as its nodes;
 * buttons and dropdown options are matched against the stored actions.
 */
export async function messageToPart(message, { actions, roleMenus } = {}) {
  const raw = typeof message?.toJSON === 'function' ? message.toJSON() : message;
  if (!raw) throw new Error(thatMessageCouldNotBeRead);
  if (isComponentsV2Message(raw)) return componentsPart(raw, { actions, roleMenus });
  return embedPart(raw, actions);
}
