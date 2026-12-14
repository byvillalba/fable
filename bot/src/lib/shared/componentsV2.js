import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  FileBuilder,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  SectionBuilder,
  SeparatorBuilder,
  SeparatorSpacingSize,
  TextDisplayBuilder,
  ThumbnailBuilder,
} from 'discord.js';
import {
  isApplicationReviewAction,
  isApplicationReviewCustomId,
  reviewPlaceholderCustomId,
} from '../applications/review.js';
import { MAX_ROLE_MENUS, buildRoleMenuRow } from '../roleSelection/index.js';
import {
  COMPONENT_REQUIRED,
  containerNeedsAtLeastOneComponent,
  containersCannotBeNested,
  eachRoleMenuCanOnlyAppearOnce,
  uploadedFilesAreLargerThan20MB,
} from './messages.js';

const BUTTON_STYLES = {
  primary: ButtonStyle.Primary,
  secondary: ButtonStyle.Secondary,
  success: ButtonStyle.Success,
  danger: ButtonStyle.Danger,
  link: ButtonStyle.Link,
};

const MAX_TOP_LEVEL = 10;
const MAX_COMPONENTS = 40;
const MAX_CONTAINER_CHILDREN = 10;
const MAX_GALLERY_ITEMS = 10;
const MAX_ROW_BUTTONS = 5;
const MAX_TEXT_LENGTH = 4000;
const MAX_FILE_BYTES = 8 * 1024 * 1024;
const MAX_TOTAL_BYTES = 20 * 1024 * 1024;
const MAX_FILES = 10;
const MAX_LABEL_LENGTH = 80;

function readText(value, label, { max = MAX_TEXT_LENGTH, required = false } = {}) {
  if (value === undefined || value === null) value = '';
  if (typeof value !== 'string') {
    throw new Error(`${label} must be a string.`);
  }
  if (required && !value.trim()) {
    throw new Error(`${label} must not be empty.`);
  }
  if (value.length > max) {
    throw new Error(`${label} must be at most ${max} characters long.`);
  }
  return value;
}

function readUrl(value, label) {
  const url = String(value ?? '').trim();
  if (!url) throw new Error(`${label} needs a URL.`);
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`${label} must be a valid URL.`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`${label} must start with http:// or https://.`);
  }
  return parsed.toString();
}

function readColor(value, label) {
  const raw = String(value ?? '').trim().replace(/^#/, '');
  if (!raw) return null;
  if (!/^[0-9a-fA-F]{6}$/.test(raw)) {
    throw new Error(`${label} must be a hex color like #5865F2.`);
  }
  return Number.parseInt(raw, 16);
}

function safeFileName(name, mime, used) {
  const base = String(name || 'file').split(/[\\/]/).pop();
  const dot = base.lastIndexOf('.');
  const stem =
    (dot > 0 ? base.slice(0, dot) : base)
      .replace(/[^a-zA-Z0-9._-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'file';
  let ext = dot > 0 ? base.slice(dot + 1).replace(/[^a-zA-Z0-9]/g, '').slice(0, 8) : '';
  if (!ext) {
    ext = (String(mime).split('/')[1] || 'bin').replace(/[^a-zA-Z0-9]/g, '').slice(0, 8) || 'bin';
  }

  let candidate = `${stem}.${ext}`;
  let counter = 2;
  while (used.has(candidate)) {
    candidate = `${stem}-${counter}.${ext}`;
    counter += 1;
  }
  used.add(candidate);
  return candidate;
}

function isRoleMenuRow(node) {
  return Boolean(node && (node.roleMenuId || node.kind === 'dropdown'));
}

function collectDropdownRows(nodes, out = []) {
  for (const node of nodes || []) {
    if (!node || typeof node !== 'object') continue;
    if (node.type === 'row' && isRoleMenuRow(node)) out.push(node);
    if (node.type === 'container') collectDropdownRows(node.items, out);
  }
  return out;
}

/**
 * Builds a Components V2 message. Uploads arrive as data URLs from the
 * dashboard; they become real attachments referenced with `attachment://`.
 * `roleMenuContext` carries the guild and the role-menu store so a row can
 * place its role dropdown at the row's position in the message.
 */
export function buildComponentsV2(nodes, actions, roleMenuContext = {}) {
  if (!Array.isArray(nodes) || nodes.length === 0) {
    throw new Error(COMPONENT_REQUIRED);
  }
  if (nodes.length > MAX_TOP_LEVEL) {
    throw new Error(`A component-based message can have at most ${MAX_TOP_LEVEL} top-level components.`);
  }

  const guild = roleMenuContext.guild ?? null;
  const roleMenuStore = roleMenuContext.roleMenus ?? null;
  // A preview keeps the look of every button but must not run an action yet.
  const previewButtonId = String(roleMenuContext.previewButtonId ?? '');
  const dropdownRows = collectDropdownRows(nodes);
  if (dropdownRows.length > MAX_ROLE_MENUS) {
    throw new Error(`A message can include at most ${MAX_ROLE_MENUS} role menus.`);
  }
  const seenMenuIds = new Set();
  for (const row of dropdownRows) {
    const menuId = String(row.roleMenuId ?? '').trim();
    if (!menuId) continue;
    if (seenMenuIds.has(menuId)) {
      throw new Error(eachRoleMenuCanOnlyAppearOnce);
    }
    seenMenuIds.add(menuId);
  }

  const files = [];
  const usedNames = new Set();
  let totalBytes = 0;
  let textLength = 0;
  let count = 0;

  function addCount(amount) {
    count += amount;
    if (count > MAX_COMPONENTS) {
      throw new Error(`A component-based message can have at most ${MAX_COMPONENTS} components.`);
    }
  }

  function addFile(upload, label) {
    const dataUrl = String(upload?.dataUrl ?? '');
    const match = /^data:([^;,]+);base64,([\s\S]+)$/.exec(dataUrl);
    if (!match) {
      throw new Error(`${label} needs an uploaded file.`);
    }
    if (files.length >= MAX_FILES) {
      throw new Error(`A message can contain at most ${MAX_FILES} uploaded files.`);
    }

    const buffer = Buffer.from(match[2].replace(/\s+/g, ''), 'base64');
    if (!buffer.length) {
      throw new Error(`${label} is empty.`);
    }
    if (buffer.length > MAX_FILE_BYTES) {
      throw new Error(`${label} is larger than 8 MB.`);
    }
    totalBytes += buffer.length;
    if (totalBytes > MAX_TOTAL_BYTES) {
      throw new Error(uploadedFilesAreLargerThan20MB);
    }

    const name = safeFileName(upload?.name, match[1], usedNames);
    files.push({ name, buffer });
    return name;
  }

  function buildRoleMenu(node, label) {
    const menuId = String(node?.roleMenuId ?? '').trim();
    if (!menuId) {
      throw new Error(`${label} needs a role menu.`);
    }
    if (!guild || !roleMenuStore?.get) {
      throw new Error(`${label} cannot use a role menu here.`);
    }
    const menu = roleMenuStore.get(menuId);
    if (!menu || menu.guildId !== guild.id) {
      throw new Error(`${label} uses a role menu that no longer exists.`);
    }
    const row = buildRoleMenuRow(guild, menu);
    addCount(1);
    return row;
  }

  function readUploadUrl(upload, url, label) {
    if (String(url ?? '').trim()) return readUrl(url, label);
    if (upload?.dataUrl) return `attachment://${addFile(upload, label)}`;
    throw new Error(`${label} needs an image.`);
  }

  function textComponent(value, label) {
    const content = readText(value, label, { required: true });
    textLength += content.length;
    if (textLength > MAX_TEXT_LENGTH) {
      throw new Error(`All text together must be at most ${MAX_TEXT_LENGTH} characters.`);
    }
    addCount(1);
    return new TextDisplayBuilder().setContent(content);
  }

  function buildContent(node, label) {
    const display = textComponent(node.content, `${label} text`);
    if (!node.button) return display;

    // A section keeps the button beside the text instead of below it.
    addCount(1);
    return new SectionBuilder()
      .addTextDisplayComponents(display)
      .setButtonAccessory(buildButton(node.button, `${label} button`));
  }

  function buildButton(button, label) {
    if (!button || typeof button !== 'object') {
      throw new Error(`${label} must be an object.`);
    }

    const buttonLabel = readText(button.label, `${label} label`, {
      max: MAX_LABEL_LENGTH,
      required: true,
    }).trim();
    const styleKey = String(button.style ?? 'secondary');
    const style = BUTTON_STYLES[styleKey];
    if (!style) {
      throw new Error(`${label} has an unknown style.`);
    }

    const actionId = String(button.actionId ?? '');
    const reviewAction =
      isApplicationReviewAction(actionId) || isApplicationReviewCustomId(actionId);
    if (reviewAction && style === ButtonStyle.Link) {
      throw new Error(`${label} cannot use the Link style.`);
    }

    const builder = new ButtonBuilder().setLabel(buttonLabel).setStyle(style);

    if (button.emoji) {
      try {
        builder.setEmoji(String(button.emoji));
      } catch {
        throw new Error(`${label} has an invalid emoji.`);
      }
    }

    if (style === ButtonStyle.Link) {
      builder.setURL(readUrl(button.url, `${label} URL`));
    } else if (previewButtonId) {
      builder.setCustomId(previewButtonId);
    } else if (isApplicationReviewCustomId(actionId)) {
      builder.setCustomId(actionId);
    } else if (reviewAction) {
      builder.setCustomId(reviewPlaceholderCustomId(actionId));
    } else {
      const action = button.actionId ? actions.get(String(button.actionId)) : null;
      if (!action) {
        throw new Error(`${label} needs a Button Action.`);
      }
      if (action.type === 'link') {
        builder
          .setStyle(ButtonStyle.Link)
          .setURL(readUrl(action.url, `${label} action URL`));
      } else {
        builder.setCustomId(`act:${action.id}:${button.ephemeral ? 1 : 0}`);
      }
    }

    addCount(1);
    return builder;
  }

  function buildRow(node, label) {
    const buttons = Array.isArray(node.buttons) ? node.buttons : [];
    if (!buttons.length) {
      throw new Error(`${label} needs at least one button.`);
    }
    if (buttons.length > MAX_ROW_BUTTONS) {
      throw new Error(`${label} can have at most ${MAX_ROW_BUTTONS} buttons.`);
    }

    const row = new ActionRowBuilder();
    buttons.forEach((button, index) => {
      row.addComponents(buildButton(button, `${label} button ${index + 1}`));
    });
    addCount(1);
    return row;
  }

  function buildMedia(node, label) {
    const items = Array.isArray(node.items) ? node.items : [];
    if (!items.length) {
      throw new Error(`${label} needs at least one image.`);
    }
    if (items.length > MAX_GALLERY_ITEMS) {
      throw new Error(`${label} can have at most ${MAX_GALLERY_ITEMS} images.`);
    }

    const gallery = new MediaGalleryBuilder();
    items.forEach((item, index) => {
      const builder = new MediaGalleryItemBuilder().setURL(
        readUploadUrl(item?.upload, item?.url, `${label} image ${index + 1}`),
      );
      if (item?.description) {
        builder.setDescription(
          readText(item.description, `${label} image ${index + 1} description`, { max: 1024 }),
        );
      }
      if (item?.spoiler) builder.setSpoiler(true);
      gallery.addItems(builder);
      addCount(1);
    });

    addCount(1);
    return gallery;
  }

  function buildFile(node, label) {
    if (!node?.upload?.dataUrl) {
      throw new Error(`${label} needs an uploaded file.`);
    }
    const name = addFile(node.upload, label);
    const builder = new FileBuilder().setURL(`attachment://${name}`);
    if (node.spoiler) builder.setSpoiler(true);
    addCount(1);
    return builder;
  }

  function buildSeparator(node) {
    const builder = new SeparatorBuilder().setDivider(node.divider !== false);
    builder.setSpacing(
      node.spacing === 'large' ? SeparatorSpacingSize.Large : SeparatorSpacingSize.Small,
    );
    addCount(1);
    return builder;
  }

  function buildContainer(node) {
    const items = Array.isArray(node.items) ? node.items : [];
    if (!items.length) {
      throw new Error(containerNeedsAtLeastOneComponent);
    }
    if (items.length > MAX_CONTAINER_CHILDREN) {
      throw new Error(`A container can have at most ${MAX_CONTAINER_CHILDREN} components.`);
    }

    addCount(1);
    const container = new ContainerBuilder();
    const accent = readColor(node.accentColor, 'Container accent color');
    if (accent !== null) container.setAccentColor(accent);
    if (node.spoiler) container.setSpoiler(true);

    items.forEach((item, index) => {
      const label = `Container component ${index + 1}`;
      const type = String(item?.type ?? '');

      if (type === 'content') {
        const content = buildContent(item, label);
        if (item.button) container.addSectionComponents(content);
        else container.addTextDisplayComponents(content);
      } else if (type === 'media') {
        container.addMediaGalleryComponents(buildMedia(item, label));
      } else if (type === 'file') {
        container.addFileComponents(buildFile(item, label));
      } else if (type === 'separator') {
        container.addSeparatorComponents(buildSeparator(item));
      } else if (type === 'row') {
        if (!isRoleMenuRow(item)) {
          container.addActionRowComponents(buildRow(item, label));
        } else {
          container.addActionRowComponents(buildRoleMenu(item, label));
        }
      } else if (type === 'container') {
        throw new Error(containersCannotBeNested);
      } else {
        throw new Error(`${label} has an unknown type.`);
      }
    });

    return container;
  }

  function buildLink(node, label) {
    const button = buildButton(
      {
        label: node.label,
        style: 'link',
        emoji: node.emoji,
        url: node.url,
      },
      label,
    );
    addCount(1);
    return new ActionRowBuilder().addComponents(button);
  }

  function buildThumbnail(node, label) {
    const section = new SectionBuilder();
    // Discord requires section text; a zero-width space keeps the thumbnail
    // usable when the author does not add text next to it.
    const content = readText(node.content, `${label} text`, { max: MAX_TEXT_LENGTH }).trim()
      ? readText(node.content, `${label} text`, { max: MAX_TEXT_LENGTH })
      : '\u200b';
    textLength += content.length;
    if (textLength > MAX_TEXT_LENGTH) {
      throw new Error(`All text together must be at most ${MAX_TEXT_LENGTH} characters.`);
    }
    section.addTextDisplayComponents(new TextDisplayBuilder().setContent(content));

    const url = readUploadUrl(node.upload, node.url, `${label} image`);
    section.setThumbnailAccessory(new ThumbnailBuilder().setURL(url));
    addCount(3);
    return section;
  }

  function buildTopLevel(node, index) {
    const label = `Component ${index + 1}`;
    const type = String(node?.type ?? '');

    if (type === 'content') return buildContent(node, label);
    if (type === 'container') return buildContainer(node);
    if (type === 'media') return buildMedia(node, label);
    if (type === 'file') return buildFile(node, label);
    if (type === 'separator') return buildSeparator(node);
    if (type === 'row') {
      if (!isRoleMenuRow(node)) return buildRow(node, label);
      return buildRoleMenu(node, label);
    }
    if (type === 'link') return buildLink(node, label);
    if (type === 'thumbnail') return buildThumbnail(node, label);
    throw new Error(`${label} has an unknown type.`);
  }

  const components = nodes.map((node, index) => buildTopLevel(node, index));

  return { components, files };
}
