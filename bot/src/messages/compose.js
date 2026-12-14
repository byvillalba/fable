/**
 * The dashboard message composer.
 *
 * Turns a stored draft into the payload Discord needs, including components and
 * the channel types a message may target. Sending and editing live here too, so
 * routes/messages.js stays a thin handler.
 */

import { HttpError } from '../http/errors.js';
import { buildComponents, resolvePartComponents } from '../lib/shared/components.js';
import { buildComponentsV2 } from '../lib/shared/componentsV2.js';
import { readUploadAttachment } from '../lib/shared/uploads.js';
import { dateTimeForGuild } from '../lib/shared/dateFormat.js';
import { messageV2Payload } from '../lib/shared/embedV2.js';
import { buildRoleMenuRows, roleMenuIds } from '../lib/roleSelection/index.js';
import {
  AttachmentBuilder,
  ChannelType,
  EmbedBuilder,
  MessageFlags,
  PermissionsBitField,
} from 'discord.js';
import {
  CHANNEL_NOT_FOUND,
  CHANNEL_NOT_IN_SERVER,
  MISSING_SEND_PERMISSION,
} from '../lib/shared/messages.js';
import {
  avatarImageIsEmpty,
  avatarMustBeAPNGJPEG,
  avatarMustBeSmallerThan2MB,
  channelCannotContainMessages,
  channelCannotReceiveMessages,
  chooseAnImageForTheBotAvatar,
  embedCanHaveAtMost25Fields,
  embedNeedsAtLeastATitleDescription,
  embedTextMustBeAtMost6000,
  messageNeedsAtLeastOnePart,
  messageNotFound,
  onlyMessagesTheBotSentCanBe,
  youCanSendAtMost10Messages,
} from './replies.js';

export const SENDABLE_CHANNEL_TYPES = new Set([ChannelType.GuildText, ChannelType.GuildAnnouncement]);

export function readText(value, maxLength, label, { required = false } = {}) {
  if (value === undefined || value === null) value = '';
  if (typeof value !== 'string') {
    throw new HttpError(400, `${label} must be a string.`);
  }
  const text = value.trim();
  if (required && !text) {
    throw new HttpError(400, `${label} must not be empty.`);
  }
  if (text.length > maxLength) {
    throw new HttpError(400, `${label} must be at most ${maxLength} characters long.`);
  }
  return text;
}

export function readUrl(value, label) {
  if (!value) return null;
  let parsed;
  try {
    parsed = new URL(String(value));
  } catch {
    throw new HttpError(400, `${label} must be a valid URL.`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new HttpError(400, `${label} must start with http:// or https://.`);
  }
  return parsed.toString();
}

export function readAvatar(value) {
  if (typeof value !== 'string' || !value.startsWith('data:image/')) {
    throw new HttpError(400, chooseAnImageForTheBotAvatar);
  }
  const match = /^data:image\/(png|jpe?g|webp);base64,([a-z0-9+/=\s]+)$/i.exec(value);
  if (!match) {
    throw new HttpError(400, avatarMustBeAPNGJPEG);
  }
  const buffer = Buffer.from(match[2], 'base64');
  if (!buffer.length) throw new HttpError(400, avatarImageIsEmpty);
  if (buffer.length > 2 * 1024 * 1024) {
    throw new HttpError(413, avatarMustBeSmallerThan2MB);
  }
  return buffer;
}

export function readColor(value, label) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value === 'number') {
    if (!Number.isInteger(value) || value < 0 || value > 0xffffff) {
      throw new HttpError(400, `${label} must be an integer between 0 and 16777215.`);
    }
    return value;
  }
  const hex = String(value).trim().replace(/^#/, '');
  if (!/^[0-9a-fA-F]{6}$/.test(hex)) {
    throw new HttpError(400, `${label} must be a hex color like #5865F2.`);
  }
  return Number.parseInt(hex, 16);
}

/**
 * Reads one uploaded embed image. `addUpload` attaches the file and returns the
 * name the embed references as `attachment://<name>`.
 */
function readImageUpload(upload, label, addUpload) {
  if (typeof addUpload !== 'function') {
    throw new HttpError(400, `${label} needs a public URL in this message.`);
  }
  return `attachment://${addUpload(upload, label)}`;
}

export function buildEmbed(input, { addUpload } = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new HttpError(400, 'embed must be a JSON object.');
  }

  const embed = new EmbedBuilder();
  const title = readText(input.title, 256, 'Embed title');
  const description = readText(input.description, 4096, 'Embed description');

  if (title) embed.setTitle(title);
  if (description) embed.setDescription(description);

  const color = readColor(input.color, 'Embed color');
  if (color !== null) embed.setColor(color);

  const authorName = readText(input.author?.name, 256, 'Author name');
  if (authorName) {
    const authorIcon = input.authorIconUpload
      ? readImageUpload(input.authorIconUpload, 'Author icon', addUpload)
      : readUrl(input.author?.iconUrl, 'Author icon URL');
    embed.setAuthor({
      name: authorName,
      iconURL: authorIcon ?? undefined,
    });
  }

  const footerText = readText(input.footer?.text, 2048, 'Footer text');
  if (footerText) {
    const footerIcon = input.footerIconUpload
      ? readImageUpload(input.footerIconUpload, 'Footer icon', addUpload)
      : readUrl(input.footer?.iconUrl, 'Footer icon URL');
    embed.setFooter({
      text: footerText,
      iconURL: footerIcon ?? undefined,
    });
  }

  // An upload wins over the link: the file travels with the message.
  const imageUrl = input.imageUpload
    ? readImageUpload(input.imageUpload, 'Embed image', addUpload)
    : readUrl(input.imageUrl, 'Image URL');
  if (imageUrl) embed.setImage(imageUrl);

  const thumbnailUrl = input.thumbnailUpload
    ? readImageUpload(input.thumbnailUpload, 'Embed thumbnail', addUpload)
    : readUrl(input.thumbnailUrl, 'Thumbnail URL');
  if (thumbnailUrl) embed.setThumbnail(thumbnailUrl);

  let fields = [];
  if (input.fields !== undefined && input.fields !== null) {
    if (!Array.isArray(input.fields)) {
      throw new HttpError(400, 'embed.fields must be an array.');
    }
    if (input.fields.length > 25) {
      throw new HttpError(400, embedCanHaveAtMost25Fields);
    }
    fields = input.fields.map((field, index) => {
      if (!field || typeof field !== 'object') {
        throw new HttpError(400, `Field ${index + 1} must be an object.`);
      }
      return {
        name: readText(field.name, 256, `Field ${index + 1} name`, { required: true }),
        value: readText(field.value, 1024, `Field ${index + 1} value`, { required: true }),
        inline: Boolean(field.inline),
      };
    });
    if (fields.length) embed.addFields(fields);
  }

  const totalLength =
    title.length + description.length + fields.reduce((sum, f) => sum + f.name.length + f.value.length, 0);
  if (totalLength > 6000) {
    throw new HttpError(400, embedTextMustBeAtMost6000);
  }

  if (input.timestamp) {
    const date = input.timestamp === true ? new Date() : new Date(String(input.timestamp));
    if (Number.isNaN(date.getTime())) {
      throw new HttpError(400, 'embed.timestamp must be a valid date.');
    }
    embed.setTimestamp(date);
  }

  if (!embed.data.title && !embed.data.description && !embed.data.fields?.length && !embed.data.image) {
    throw new HttpError(400, embedNeedsAtLeastATitleDescription);
  }

  return embed;
}

export function resolvePart(part, actions, index) {
  try {
    return resolvePartComponents(part, actions);
  } catch (error) {
    throw new HttpError(400, `Part ${index + 1}: ${error.message}`);
  }
}

/** Builds the Discord payload for one stored message part. */
export function preparePartPayload(
  part,
  index,
  { actions, roleMenus, guild, previewButtonId = '' },
) {
  const datetime = dateTimeForGuild(guild);
  let roleMenuRows;
  try {
    roleMenuRows = buildRoleMenuRows(guild, roleMenus, part?.roleMenuIds);
  } catch (error) {
    throw new HttpError(400, `Part ${index + 1}: ${error.message}`);
  }

  if (part?.mode === 'components' || Array.isArray(part?.nodes)) {
    let built = { components: [], files: [] };
    if (Array.isArray(part.nodes) && part.nodes.length) {
      try {
        built = buildComponentsV2(part.nodes, actions, { guild, roleMenus, previewButtonId });
      } catch (error) {
        throw new HttpError(400, `Part ${index + 1}: ${error.message}`);
      }
    } else if (!roleMenuRows.length) {
      throw new HttpError(400, `Part ${index + 1}: add at least one component.`);
    }
    if (built.components.length + roleMenuRows.length > 10) {
      throw new HttpError(
        400,
        `Part ${index + 1}: a component-based message can have at most 10 top-level components.`,
      );
    }
    return {
      flags: MessageFlags.IsComponentsV2,
      components: [...built.components, ...roleMenuRows],
      files: built.files.map((file) => new AttachmentBuilder(file.buffer, { name: file.name })),
    };
  }

  const content = readText(part?.content, 2000, `Part ${index + 1} content`);
  // Uploaded embed images become attachments of this message.
  const files = [];
  const usedNames = new Set();
  const embed = part?.embed
    ? buildEmbed(part.embed, {
        addUpload: (upload, label) => {
          const attachment = readUploadAttachment(upload, label, usedNames);
          files.push(new AttachmentBuilder(attachment.buffer, { name: attachment.name }));
          return attachment.name;
        },
      })
    : null;
  const resolved = resolvePart(part, actions, index);
  const components = buildComponents(resolved, { previewButtonId });
  if (!content && !embed && !components.length && !roleMenuRows.length) {
    throw new HttpError(400, `Part ${index + 1} needs text, an embed, a button or a dropdown.`);
  }
  const v2 = messageV2Payload({
    content,
    embed: embed?.data,
    rows: components,
    extraContainers: roleMenuRows,
    files,
    datetime,
  });
  return v2 ?? { content, components, files };
}

/** Collects every action used by a stored message part, including Components V2 rows. */
export function collectActionIds(value, ids) {
  if (!value || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (const item of value) collectActionIds(item, ids);
    return;
  }
  if (typeof value.actionId === 'string' && value.actionId) ids.add(value.actionId);
  for (const child of Object.values(value)) collectActionIds(child, ids);
}

export async function sendMessage({ client, actions, applications, roleMenus, stats, body }) {
  const guildId = readText(body.guildId, 32, 'guildId', { required: true });
  const channelId = readText(body.channelId, 32, 'channelId', { required: true });
  const parts = Array.isArray(body.parts) ? body.parts : [];

  if (!parts.length) {
    throw new HttpError(400, messageNeedsAtLeastOnePart);
  }
  if (parts.length > 10) {
    throw new HttpError(400, youCanSendAtMost10Messages);
  }

  const channel = await client.channels.fetch(channelId).catch(() => null);
  if (!channel) {
    throw new HttpError(404, CHANNEL_NOT_FOUND);
  }
  if (channel.guildId !== guildId) {
    throw new HttpError(400, CHANNEL_NOT_IN_SERVER);
  }
  if (!channel.isTextBased() || typeof channel.send !== 'function') {
    throw new HttpError(400, channelCannotReceiveMessages);
  }

  const permissions = channel.permissionsFor(client.user);
  if (
    !permissions?.has(PermissionsBitField.Flags.ViewChannel) ||
    !permissions.has(PermissionsBitField.Flags.SendMessages)
  ) {
    throw new HttpError(403, MISSING_SEND_PERMISSION);
  }

  const guild = client.guilds?.cache?.get?.(guildId) ?? null;

  const prepared = parts.map((part, index) =>
    preparePartPayload(part, index, { actions, roleMenus, guild }),
  );

  const sent = [];
  for (const [index, part] of prepared.entries()) {
    const payload = { ...part };
    if (part.files?.length) payload.files = part.files;
    if (part.flags) payload.flags = part.flags;

    const message = await channel.send(payload);
    stats?.addMessagesSent?.(guildId, 1);
    sent.push({ messageId: message.id, url: message.url });

    const partActionIds = new Set();
    collectActionIds(parts[index], partActionIds);
    if (partActionIds.size) {
      await actions?.markSent?.([...partActionIds]);
      for (const actionId of partActionIds) {
        applications?.startWindowForAction?.(guildId, actionId);
      }
    }
  }

  return { channelId, guildId, count: sent.length, sent };
}

/**
 * Updates a message the bot sent. The dashboard loads the message through a
 * link, edits the part and saves it back here.
 */
export async function editMessage({
  client,
  actions,
  applications,
  roleMenus,
  guildId,
  channelId,
  messageId,
  part,
}) {
  const channel = await client.channels.fetch(channelId).catch(() => null);
  if (!channel) {
    throw new HttpError(404, CHANNEL_NOT_FOUND);
  }
  if (channel.guildId !== guildId) {
    throw new HttpError(400, CHANNEL_NOT_IN_SERVER);
  }
  if (!channel.isTextBased() || typeof channel.messages?.fetch !== 'function') {
    throw new HttpError(400, channelCannotContainMessages);
  }

  const message = await channel.messages.fetch(messageId).catch(() => null);
  if (!message) {
    throw new HttpError(404, messageNotFound);
  }
  if (!message.author || message.author.id !== client.user?.id) {
    throw new HttpError(403, onlyMessagesTheBotSentCanBe);
  }

  const guild = client.guilds?.cache?.get?.(guildId) ?? null;
  const payload = preparePartPayload(part, 0, { actions, roleMenus, guild });

  const edit = {};
  if (payload.content !== undefined) edit.content = payload.content;
  if (payload.components) edit.components = payload.components;
  if (payload.files?.length) edit.files = payload.files;
  // Saving a plain message over a Components V2 message clears the flag.
  edit.flags = payload.flags ?? 0;

  let updated;
  try {
    updated = await message.edit(edit);
  } catch (error) {
    throw new HttpError(400, `Discord could not update the message: ${error.message}`);
  }

  const actionIds = new Set();
  collectActionIds(part, actionIds);
  if (actionIds.size) {
    await actions?.markSent?.([...actionIds]);
    for (const actionId of actionIds) {
      applications?.startWindowForAction?.(guildId, actionId);
    }
  }

  return { guildId, channelId, messageId: updated.id, url: updated.url, count: 1 };
}
