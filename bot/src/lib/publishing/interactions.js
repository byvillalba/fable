/**
 * The Discord side of publishing: pick a template, fill its variables, preview
 * the message, add optional blocks, then send it.
 *
 * Every button and modal repeats the team check. The values live on the bot, not
 * in the interaction, so a client cannot swap the message that will be sent.
 */

import { randomUUID } from 'node:crypto';
import {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  FileUploadBuilder,
  LabelBuilder,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  MessageFlags,
  ModalBuilder,
  StringSelectMenuBuilder,
  TextDisplayBuilder,
  TextInputBuilder,
  TextInputStyle,
} from 'discord.js';
import { preparePartPayload } from '../../messages/compose.js';
import { containerPayload, textContainer } from '../shared/embedV2.js';
import { MAX_CANVAS_TEXT, canvasBlocks, fillCanvasImages } from './canvas.js';
import {
  assignIds,
  blockOption,
  blockTitle,
  findNode,
  insertNode,
  listEditableEntries,
  moveButton,
  moveNode,
  parsePosition,
  positionChoices,
  readButtonTarget,
  removeButton,
  removeNode,
  setNodeText,
  stripIds,
} from './layout.js';
import { renderLayoutPng } from './layoutCanvas.js';
import { renderPart, validateValues, withDefaultColor, withPing } from './render.js';
import { standardAuthor, standardValues } from './standard.js';
import { displayVersion } from '../core/version.js';
import {
  PUBLISH_IDS,
  canUsePublishing,
  isPublishingId,
  publishPanelPayload,
  refreshPublishPanel,
} from './panel.js';

/** The version the panel shows in `{version.fable}`. */
const BOT_VERSION = displayVersion();

const DEFAULT_DRAFT_TTL_MS = 30 * 60 * 1000;
const MAX_IMAGES = 10;
const MAX_FILE_BYTES = 8 * 1024 * 1024;
const BUTTON_STYLES = new Map([
  ['primary', ButtonStyle.Primary],
  ['secondary', ButtonStyle.Secondary],
  ['success', ButtonStyle.Success],
  ['danger', ButtonStyle.Danger],
  ['link', ButtonStyle.Link],
]);

/** Pending previews, keyed by draft id. */
const drafts = new Map();

let draftTtlMs = DEFAULT_DRAFT_TTL_MS;

/** Test helper: shortens the lifetime of a preview draft. */
export function setPublishingDraftTtl(ms) {
  draftTtlMs = Math.max(0, Number(ms) || 0);
}

/** Every custom id of a message, its action rows included. */
function customIds(message) {
  const out = [];
  const walk = (components) => {
    for (const component of components ?? []) {
      if (component?.customId) out.push(String(component.customId));
      if (Array.isArray(component?.components)) walk(component.components);
    }
  };
  walk(message?.components);
  return out;
}

/** True for a message of the publishing flow that exists before the send only. */
function isPreviewMessage(message) {
  return customIds(message).some(
    (id) => id.startsWith(`publish:send:`) || id.startsWith('publish:block:'),
  );
}

/** Removes the preview message of a draft, if it still exists. */
async function deletePreviewMessage(draft) {
  if (!draft?.previewMessageId) return;
  const channel = await draft.client?.channels?.fetch?.(draft.previewChannelId).catch(() => null);
  const message = await channel?.messages?.fetch?.(draft.previewMessageId).catch(() => null);
  if (typeof message?.delete !== 'function') return;
  await message.delete().catch(() => {});
}

/** Drops one draft, its timer and the preview message of the same run. */
function forgetDraft(id) {
  const draft = drafts.get(String(id ?? ''));
  if (!draft) return null;
  clearTimeout(draft.timer);
  drafts.delete(draft.id);
  return draft;
}

/** A draft ends after its lifetime, and the preview message goes with it. */
function scheduleDraftExpiry(draft) {
  const timer = setTimeout(() => {
    const expired = forgetDraft(draft.id);
    if (expired) void deletePreviewMessage(expired);
  }, draftTtlMs);
  timer.unref?.();
  draft.timer = timer;
}

function readDraft(id) {
  const draft = drafts.get(String(id ?? ''));
  if (!draft) return null;
  if (Date.now() - draft.createdAt > draftTtlMs) {
    forgetDraft(draft.id);
    void deletePreviewMessage(draft);
    return null;
  }
  return draft;
}

function writeDraft(draft) {
  drafts.set(draft.id, draft);
  for (const [id, entry] of drafts) {
    if (Date.now() - entry.createdAt > draftTtlMs) forgetDraft(id);
  }
  return draft;
}

/** Removes the dead preview message a press came from. */
async function deleteStalePreview(interaction) {
  const message = interaction.message;
  if (!message || typeof message.delete !== 'function') return;
  if (message.author?.id !== interaction.client?.user?.id) return;
  if (!isPreviewMessage(message)) return;
  await message.delete().catch(() => {});
}

/**
 * Removes the previews a restart left behind. A draft lives in memory only, so
 * every preview message of a team channel is dead after a new login.
 */
export async function clearStalePreviews(client, publishing, guildId) {
  const channelId = publishing?.settingsFor?.(String(guildId ?? ''))?.teamChannelId;
  if (!channelId) return 0;

  const channel = await client.channels.fetch(String(channelId)).catch(() => null);
  const messages = await channel?.messages?.fetch?.({ limit: 100 }).catch(() => null);
  if (!messages || typeof messages.values !== 'function') return 0;

  let removed = 0;
  for (const message of messages.values()) {
    if (message?.author?.id !== client.user?.id) continue;
    if (!isPreviewMessage(message)) continue;
    if (typeof message.delete !== 'function') continue;
    const done = await message.delete().then(
      () => true,
      () => false,
    );
    if (done) removed += 1;
  }
  return removed;
}

/** A draft is a components message when its part holds blocks. */
function isComponentPart(part) {
  return part?.mode === 'components' || Array.isArray(part?.nodes);
}

/** A new draft: the filled values plus one id on every block. */
function createDraft(interaction, template, values) {
  const rendered = renderPart(template.part, values);
  const draft = {
    id: randomUUID(),
    guildId: String(interaction.guildId),
    template,
    values,
    ping: Boolean(template.pingRoleIds?.length),
    nodes: isComponentPart(template.part) ? structuredClone(rendered.nodes ?? []) : [],
    buttons: [],
    text: '',
    blockSeq: 0,
    previewChannelId: String(interaction.channelId),
    previewMessageId: '',
    createdAt: Date.now(),
    client: interaction.client,
    // The standard variables need the server and the person who pressed.
    guild: interaction.guild,
    author: standardAuthor(interaction.member, interaction.user),
    version: BOT_VERSION,
  };
  draft.blockSeq = assignIds(draft.nodes, 0);
  scheduleDraftExpiry(draft);
  return writeDraft(draft);
}

async function replyError(interaction, message) {
  await interaction.reply(containerPayload(message, { tone: 'error', ephemeral: true })).catch(() => {});
}

/**
 * Discord keeps the picked option of a dropdown until its message changes, so
 * the same template could not be picked twice. Editing the panel clears it.
 */
async function resetPanelChoice(interaction, publishing) {
  const guildId = String(interaction.guildId ?? '');
  const message = interaction.message;
  if (message?.edit && typeof publishing?.listTemplates === 'function') {
    await message
      .edit(publishPanelPayload(publishing.listTemplates(guildId), { client: interaction.client }))
      .catch(() => {});
    return;
  }
  await refreshPublishPanel(interaction.client, publishing, guildId).catch(() => {});
}

/** The buttons of a preview: send, ping, layout and cancel in one row. */
function controlRow(draft, template) {
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`publish:send:${draft.id}`)
      .setLabel('Send')
      .setStyle(ButtonStyle.Success),
  );
  if (template.pingRoleIds?.length) {
    row.addComponents(
      new ButtonBuilder()
        .setCustomId(`publish:ping:${draft.id}`)
        .setLabel(draft.ping ? 'Ping role: On' : 'Ping role: Off')
        .setStyle(draft.ping ? ButtonStyle.Primary : ButtonStyle.Secondary),
    );
  }
  if (isComponentPart(template.part)) {
    row.addComponents(
      new ButtonBuilder()
        .setCustomId(`publish:layout:${draft.id}`)
        .setLabel('Edit layout')
        .setStyle(ButtonStyle.Primary),
    );
  }
  if (canvasNodes(draft).length) {
    row.addComponents(
      new ButtonBuilder()
        .setCustomId(`publish:canvas:${draft.id}`)
        .setLabel('Edit canvas')
        .setStyle(ButtonStyle.Primary),
    );
  }
  row.addComponents(
    new ButtonBuilder()
      .setCustomId(`publish:cancel:${draft.id}`)
      .setLabel('Cancel')
      .setStyle(ButtonStyle.Secondary),
  );
  return row;
}

/** The Add dropdown: one place for every block type. */
function addRow(draft, template) {
  const isComponents = isComponentPart(template.part);
  const options = [
    { value: 'content', label: 'Add content', description: 'A text block at a chosen place' },
  ];
  if (isComponents) {
    options.push(
      { value: 'container', label: 'Add container', description: 'A group of blocks with the default color' },
      { value: 'media', label: 'Add media', description: 'Image URLs or uploaded images' },
      { value: 'file', label: 'Add file', description: 'One uploaded file, up to 8 MB' },
    );
  }
  options.push({ value: 'button', label: 'Add button', description: 'A button or a link button' });

  return new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId(`publish:add:${draft.id}`)
      .setPlaceholder('Add a block')
      .addOptions(options),
  );
}

/** Builds the preview payload from the current values and the drafted blocks. */
async function previewPayload(draft, { actions, roleMenus, guild, canvas }) {
  const template = draft.template;
  const part = await buildPart(draft, template, { canvas });
  // Every button keeps its label and style, but no action runs before the send.
  const payload = preparePartPayload(part, 0, {
    actions,
    roleMenus,
    guild,
    previewButtonId: PUBLISH_IDS.preview,
  });

  const controls = controlRow(draft, template);
  const adder = addRow(draft, template);

  // A Components V2 message keeps boxes of its own: every control of the post
  // sits in one edit box, so sending, editing and adding are in one place.
  if (payload.flags & MessageFlags.IsComponentsV2) {
    const editBox = new ContainerBuilder();
    editBox.addTextDisplayComponents(
      new TextDisplayBuilder().setContent('**Edit this post**'),
    );
    editBox.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        '-# Add a block or use the buttons below. This part is only for editing and is not sent with the message.',
      ),
    );
    editBox.addActionRowComponents(adder);
    editBox.addActionRowComponents(controls);

    return { ...payload, components: [...(payload.components ?? []), editBox] };
  }

  // A plain embed message has no containers, so both rows just follow the message.
  return { ...payload, components: [...(payload.components ?? []), adder, controls] };
}

/**
 * Clears the Add dropdown. Discord keeps the picked option until the message
 * changes, so the same block type could not be picked twice.
 */
async function resetAddChoice(interaction, draft, stores) {
  const message = interaction.message;
  if (!message?.edit) return;
  try {
    const payload = await previewPayload(draft, {
      actions: stores.actions,
      roleMenus: stores.roleMenus,
      guild: interaction.guild,
      canvas: stores.canvas,
    });
    await message.edit(payload).catch(() => {});
  } catch {
    // A message without blocks cannot be redrawn; the next edit fixes it.
  }
}

/** The rendered part, including every edited block and the canvases. */
async function buildPart(draft, template, { canvas } = {}) {
  let built;
  if (isComponentPart(template.part)) {
    built = withPing(
      { mode: 'components', nodes: stripIds(draft.nodes) },
      template.pingRoleIds,
      draft.ping,
    );
  } else {
    const rendered = withDefaultColor(
      withPing(renderPart(template.part, draft.values), template.pingRoleIds, draft.ping),
      template.color,
    );
    built = {
      ...rendered,
      content: [rendered.content, draft.text].filter(Boolean).join('\n'),
      buttons: [...(rendered.buttons ?? []), ...draft.buttons],
    };
  }

  const standard = standardValues({
    guild: draft.guild,
    channel: draft.guild?.channels?.cache?.get?.(template.channelId),
    author: draft.author,
    version: draft.version,
  });

  // The team channel has no browser, so the bot draws the canvas itself.
  return fillCanvasImages(renderPart(built, standard), {
    canvasStore: canvas,
    guildId: draft.guildId,
  });
}

async function showPreview(interaction, draft, context) {
  const template = draft.template;
  const guild = interaction.guild;
  const payload = await previewPayload(draft, { ...context, guild });

  const channel = await interaction.client.channels
    .fetch(draft.previewChannelId)
    .catch(() => null);
  if (!channel || typeof channel.send !== 'function') {
    await replyError(interaction, 'The team channel is no longer available.');
    return;
  }

  if (draft.previewMessageId) {
    const message = await channel.messages.fetch(draft.previewMessageId).catch(() => null);
    if (message) {
      await message.edit(payload);
      return;
    }
  }

  const message = await channel.send(payload);
  draft.previewMessageId = message.id;
  writeDraft(draft);

  await interaction
    .followUp(
      containerPayload(
        `Preview for **${template.name}** is in this channel. Use its buttons to add blocks, switch the ping, cancel or send it.`,
        { tone: 'info', ephemeral: true },
      ),
    )
    .catch(() => {});
}

/** The modal with one field per variable; five fit in one Discord modal. */
function fillModal(template) {
  const modal = new ModalBuilder()
    .setCustomId(`publish:fill:${template.id}`)
    .setTitle(`Publish ${template.name}`.slice(0, 45));

  for (const variable of template.variables.slice(0, 5)) {
    const input = new TextInputBuilder()
      .setCustomId(`v:${variable.key}`)
      .setStyle(variable.type === 'paragraph' ? TextInputStyle.Paragraph : TextInputStyle.Short)
      .setRequired(variable.required)
      .setMaxLength(Math.min(Math.max(variable.maxLength, 1), 4000));
    modal.addLabelComponents(
      new LabelBuilder().setLabel(variable.label.slice(0, 45)).setTextInputComponent(input),
    );
  }
  return modal;
}

/** The "where" dropdown of a form, so a block can go inside a container. */
function positionSelect(nodes, { containers = true } = {}) {
  return new StringSelectMenuBuilder()
    .setCustomId('where')
    .setPlaceholder('Where the block goes')
    .addOptions(
      positionChoices(nodes, { containers }).map((option, index) => ({
        ...option,
        default: index === 0,
      })),
    );
}

function addContentModal(draft) {
  return new ModalBuilder()
    .setCustomId(`publish:content:${draft.id}`)
    .setTitle('Add content')
    .addLabelComponents(
      new LabelBuilder().setLabel('Text').setTextInputComponent(
        new TextInputBuilder()
          .setCustomId('content')
          .setStyle(TextInputStyle.Paragraph)
          .setRequired(true)
          .setMaxLength(4000),
      ),
      new LabelBuilder().setLabel('Where').setStringSelectMenuComponent(positionSelect(draft.nodes)),
    );
}

function addContainerModal(draft) {
  return new ModalBuilder()
    .setCustomId(`publish:container:${draft.id}`)
    .setTitle('Add container')
    .addLabelComponents(
      new LabelBuilder().setLabel('Container text').setTextInputComponent(
        new TextInputBuilder()
          .setCustomId('content')
          .setStyle(TextInputStyle.Paragraph)
          .setRequired(true)
          .setMaxLength(4000),
      ),
      new LabelBuilder()
        .setLabel('Where')
        .setStringSelectMenuComponent(positionSelect(draft.nodes, { containers: false })),
    );
}

function addMediaModal(draft) {
  // Either the links or the upload; the form keeps both paths open.
  return new ModalBuilder()
    .setCustomId(`publish:media:${draft.id}`)
    .setTitle('Add media')
    .addLabelComponents(
      new LabelBuilder().setLabel('Image URLs, one per line (optional)').setTextInputComponent(
        new TextInputBuilder()
          .setCustomId('urls')
          .setStyle(TextInputStyle.Paragraph)
          .setRequired(false)
          .setMaxLength(4000),
      ),
      new LabelBuilder().setLabel('Or upload images').setFileUploadComponent(
        new FileUploadBuilder()
          .setCustomId('images')
          .setRequired(false)
          .setMinValues(0)
          .setMaxValues(MAX_IMAGES),
      ),
      new LabelBuilder().setLabel('Where').setStringSelectMenuComponent(positionSelect(draft.nodes)),
    );
}

function addFileModal(draft) {
  return new ModalBuilder()
    .setCustomId(`publish:file:${draft.id}`)
    .setTitle('Add file')
    .addLabelComponents(
      new LabelBuilder().setLabel('File').setFileUploadComponent(
        new FileUploadBuilder().setCustomId('file').setMinValues(1).setMaxValues(1).setRequired(true),
      ),
      new LabelBuilder().setLabel('Where').setStringSelectMenuComponent(positionSelect(draft.nodes)),
    );
}

function addButtonModal(draft, actions) {
  const modal = new ModalBuilder()
    .setCustomId(`publish:button:${draft.id}`)
    .setTitle('Add button');

  modal.addLabelComponents(
    new LabelBuilder().setLabel('Label').setTextInputComponent(
      new TextInputBuilder()
        .setCustomId('label')
        .setStyle(TextInputStyle.Short)
        .setRequired(true)
        .setMaxLength(80),
    ),
  );

  modal.addLabelComponents(
    new LabelBuilder().setLabel('Style').setStringSelectMenuComponent(
      new StringSelectMenuBuilder()
        .setCustomId('style')
        .setPlaceholder('Primary, Secondary, …')
        .addOptions([
          { value: 'primary', label: 'Primary', default: true },
          { value: 'secondary', label: 'Secondary' },
          { value: 'success', label: 'Success' },
          { value: 'danger', label: 'Danger' },
          { value: 'link', label: 'Link' },
        ]),
    ),
  );

  const actionOptions = (actions ?? []).slice(0, 25).map((action) => ({
    value: action.id,
    label: `${action.name} · ${action.type}`.slice(0, 100),
  }));
  modal.addLabelComponents(
    new LabelBuilder().setLabel('Button Action').setStringSelectMenuComponent(
      new StringSelectMenuBuilder()
        .setCustomId('action')
        .setPlaceholder(actionOptions.length ? 'Pick an action' : 'No actions yet')
        .setRequired(false)
        .addOptions(
          actionOptions.length ? actionOptions : [{ value: 'none', label: 'No Button Action' }],
        ),
    ),
  );

  modal.addLabelComponents(
    new LabelBuilder().setLabel('Link (only for the Link style)').setTextInputComponent(
      new TextInputBuilder()
        .setCustomId('url')
        .setStyle(TextInputStyle.Short)
        .setRequired(false)
        .setMaxLength(500),
    ),
  );

  modal.addLabelComponents(
    new LabelBuilder().setLabel('Position').setStringSelectMenuComponent(
      new StringSelectMenuBuilder()
        .setCustomId('position')
        .setPlaceholder('Beside the text or in its own row')
        .addOptions([
          { value: 'beside', label: 'Beside the last text', default: true },
          { value: 'row', label: 'Own row' },
        ]),
    ),
  );

  return modal;
}

/** The text block a new button can sit beside: the last one in message order. */
function lastContentNode(nodes) {
  let found = null;
  for (const node of nodes || []) {
    if (node?.type === 'content') found = node;
    if (node?.type === 'container') found = lastContentNode(node.items) ?? found;
  }
  return found;
}

/** The form that changes the text of one block. */
function editTextModal(draft, node) {
  return new ModalBuilder()
    .setCustomId(`publish:blockedit:${draft.id}:${node.id}`)
    .setTitle(`Edit ${blockTitle(node)}`.slice(0, 45))
    .addLabelComponents(
      new LabelBuilder().setLabel('Text').setTextInputComponent(
        new TextInputBuilder()
          .setCustomId('content')
          .setStyle(TextInputStyle.Paragraph)
          .setRequired(true)
          .setMaxLength(4000)
          .setValue(String(node.content ?? '').slice(0, 4000)),
      ),
    );
}

/** The form that changes the accent color of one container. */
function containerColorModal(draft, node) {
  return new ModalBuilder()
    .setCustomId(`publish:blockcolor:${draft.id}:${node.id}`)
    .setTitle('Container color')
    .addLabelComponents(
      new LabelBuilder().setLabel('Hex color, empty for the default').setTextInputComponent(
        new TextInputBuilder()
          .setCustomId('color')
          .setStyle(TextInputStyle.Short)
          .setRequired(false)
          .setMaxLength(7)
          .setValue(String(node.accentColor ?? '').slice(0, 7)),
      ),
    );
}

/** Every canvas block of a draft, in message order, containers included. */
function canvasNodes(draft) {
  return canvasBlocks({ nodes: draft.nodes });
}

/** The text elements of a canvas template that a form can change. */
function canvasTexts(template) {
  return (template?.elements ?? [])
    .filter((element) => element?.kind === 'text')
    .slice(0, 5);
}

/**
 * The form that writes the text of one canvas block. A modal holds five fields,
 * so a canvas with more text elements keeps the rest as the template draws them.
 */
function canvasModal(draft, node, stores) {
  const template = stores.canvas?.get?.(String(node?.canvas?.templateId ?? ''));
  const texts = canvasTexts(template);
  if (!template || !texts.length) return null;

  const stored = node.canvas?.values ?? {};
  const modal = new ModalBuilder()
    .setCustomId(`publish:canvasfill:${draft.id}:${node.id}`)
    .setTitle(`Canvas ${template.name}`.slice(0, 45));

  for (const element of texts) {
    modal.addLabelComponents(
      new LabelBuilder()
        .setLabel(String(element.name || 'Text').slice(0, 45))
        .setTextInputComponent(
          new TextInputBuilder()
            .setCustomId(`c:${element.id}`)
            .setStyle(TextInputStyle.Paragraph)
            .setRequired(false)
            .setMaxLength(MAX_CANVAS_TEXT)
            .setValue(String(stored[element.id] ?? element.text ?? '').slice(0, MAX_CANVAS_TEXT)),
        ),
    );
  }
  return modal;
}

/** The dropdown for a post with more than one canvas block. */
function canvasPickPayload(draft, nodes) {
  const container = textContainer(
    '## Edit canvas\nThis post holds more than one canvas. Pick the one to change.',
  );
  container.addActionRowComponents(
    new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId(`publish:canvaspick:${draft.id}`)
        .setPlaceholder('Pick a canvas')
        .addOptions(
          nodes.slice(0, 25).map((node) => ({
            value: node.id,
            label: `Canvas "${node.canvas?.name || 'Canvas'}"`.slice(0, 100),
          })),
        ),
    ),
  );
  return {
    flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
    components: [container],
  };
}

/** The name of the target channel, so the layout map can show it. */
async function targetChannelName(client, channelId) {
  if (!channelId) return '';
  const cached = client.channels.cache.get(String(channelId));
  if (cached?.name) return String(cached.name);
  const fetched = await client.channels.fetch(String(channelId)).catch(() => null);
  return String(fetched?.name ?? '');
}

/**
 * The layout editor: the map the bot draws, a dropdown with every block in
 * message order, and the actions for the picked block.
 */
async function layoutPayload(draft, interaction, { blockId = '' } = {}) {
  const png = await renderLayoutPng({
    template: draft.template,
    channelName: await targetChannelName(interaction.client, draft.template.channelId),
    nodes: draft.nodes,
    ping: draft.ping,
  });

  const entries = listEditableEntries(draft.nodes);
  const container = new ContainerBuilder().setAccentColor(0x5865f2);
  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(
      '## Message layout\nEvery block in message order. Pick one below to edit, move or delete it.',
    ),
  );
  container.addMediaGalleryComponents(
    new MediaGalleryBuilder().addItems(
      new MediaGalleryItemBuilder().setURL('attachment://layout.png'),
    ),
  );

  if (entries.length) {
    container.addActionRowComponents(
      new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(`publish:pickblock:${draft.id}`)
          .setPlaceholder('Pick a block to edit')
          .addOptions(entries.slice(0, 25).map(blockOption)),
      ),
    );
  }

  const isButtonEntry = String(blockId || '').startsWith('button~');
  const selected = blockId && !isButtonEntry ? findNode(draft.nodes, blockId) : null;
  const row = new ActionRowBuilder();
  if (isButtonEntry) {
    // A button beside a text: move it to another text or take it off.
    row.addComponents(
      new ButtonBuilder()
        .setCustomId(`publish:block:${draft.id}:${blockId}:up`)
        .setLabel('Move up')
        .setStyle(ButtonStyle.Secondary),
      new ButtonBuilder()
        .setCustomId(`publish:block:${draft.id}:${blockId}:down`)
        .setLabel('Move down')
        .setStyle(ButtonStyle.Secondary),
      new ButtonBuilder()
        .setCustomId(`publish:block:${draft.id}:${blockId}:delete`)
        .setLabel('Remove button')
        .setStyle(ButtonStyle.Danger),
    );
  } else if (selected) {
    const type = String(selected.node.type ?? '');
    if (type === 'content' || type === 'thumbnail') {
      row.addComponents(
        new ButtonBuilder()
          .setCustomId(`publish:block:${draft.id}:${blockId}:edit`)
          .setLabel('Edit text')
          .setStyle(ButtonStyle.Primary),
      );
    }
    if (type === 'container') {
      row.addComponents(
        new ButtonBuilder()
          .setCustomId(`publish:block:${draft.id}:${blockId}:color`)
          .setLabel('Set color')
          .setStyle(ButtonStyle.Secondary),
      );
    }
    row.addComponents(
      new ButtonBuilder()
        .setCustomId(`publish:block:${draft.id}:${blockId}:up`)
        .setLabel('Move up')
        .setStyle(ButtonStyle.Secondary),
      new ButtonBuilder()
        .setCustomId(`publish:block:${draft.id}:${blockId}:down`)
        .setLabel('Move down')
        .setStyle(ButtonStyle.Secondary),
      new ButtonBuilder()
        .setCustomId(`publish:block:${draft.id}:${blockId}:delete`)
        .setLabel('Delete')
        .setStyle(ButtonStyle.Danger),
    );
  }
  row.addComponents(
    new ButtonBuilder()
      .setCustomId(`publish:block:${draft.id}:${blockId || 'none'}:done`)
      .setLabel('Done')
      .setStyle(ButtonStyle.Secondary),
  );
  container.addActionRowComponents(row);

  return {
    flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
    components: [container],
    files: [new AttachmentBuilder(png, { name: 'layout.png' })],
  };
}

const DEFAULT_CLEANUP_DELAY_MS = 10_000;
let cleanupDelayMs = DEFAULT_CLEANUP_DELAY_MS;

/** Test helper: shortens the wait before a channel is cleared. */
export function setPublishingCleanupDelay(ms) {
  cleanupDelayMs = Math.max(0, Number(ms) || 0);
}

/**
 * Deletes the messages the bot sent in one channel and keeps the panel with the
 * template dropdown. Ephemeral answers are not part of the channel.
 */
export async function clearPublishingChannel(client, publishing, guildId, channelId, keep = []) {
  const channel = await client.channels.fetch(String(channelId)).catch(() => null);
  if (!channel || typeof channel.messages?.fetch !== 'function') return 0;

  const panelMessageId = String(publishing?.settingsFor?.(guildId)?.panelMessageId ?? '');
  const keepIds = new Set([panelMessageId, ...keep.map(String)].filter(Boolean));
  const messages = await channel.messages.fetch({ limit: 100 }).catch(() => null);
  if (!messages || typeof messages.values !== 'function') return 0;

  let removed = 0;
  for (const message of messages.values()) {
    if (!message?.id || keepIds.has(message.id)) continue;
    if (message.author?.id !== client.user?.id) continue;
    if (typeof message.delete !== 'function') continue;
    const done = await message.delete().then(
      () => true,
      () => false,
    );
    if (done) removed += 1;
  }
  return removed;
}

/** Clears the channel a moment after the answer, so the note stays readable. */
function scheduleChannelCleanup(client, publishing, guildId, channelId, keep = []) {
  const timer = setTimeout(() => {
    void clearPublishingChannel(client, publishing, guildId, channelId, keep).catch(() => {});
  }, cleanupDelayMs);
  timer.unref?.();
}

/** True when the id belongs to a block or to a button beside a text. */
function hasEntry(draft, blockId) {
  if (String(blockId ?? '').startsWith('button~')) {
    return Boolean(readButtonTarget(draft.nodes, blockId));
  }
  return Boolean(findNode(draft.nodes, blockId));
}

/** Edits the preview message after a change in the layout editor. */
async function refreshPreview(interaction, draft, stores) {
  if (!draft.previewMessageId || !draft.nodes.length) return;
  const channel = await interaction.client.channels.fetch(draft.previewChannelId).catch(() => null);
  const message = await channel?.messages?.fetch?.(draft.previewMessageId).catch(() => null);
  if (!message) return;
  const payload = await previewPayload(draft, {
    actions: stores.actions,
    roleMenus: stores.roleMenus,
    guild: interaction.guild,
    canvas: stores.canvas,
  });
  await message.edit(payload).catch(() => {});
}

function teamMember(interaction, stores) {
  const settings = stores.settings?.get?.(String(interaction.guildId ?? ''));
  return canUsePublishing(interaction.member, settings);
}

/**
 * Answers every publishing interaction. Returns false for other interactions.
 */
export async function handlePublishingComponent(interaction, { client, stores }) {
  const customId = String(interaction?.customId ?? '');
  if (!isPublishingId(customId)) return false;

  try {
    if (!interaction.guildId) {
      await replyError(interaction, 'Publishing works inside a server only.');
      return true;
    }
    if (!teamMember(interaction, stores)) {
      await replyError(interaction, 'You need the Manage Server permission or a setup role to publish.');
      return true;
    }

    const publishing = stores.publishing;
    const parts = customId.split(':');
    const kind = parts[1] ?? '';

    // 1. The dropdown of the panel opens the form.
    if (kind === 'pick' && interaction.isStringSelectMenu?.()) {
      const template = publishing.getTemplate(String(interaction.values?.[0] ?? ''));
      if (!template || template.guildId !== String(interaction.guildId)) {
        await replyError(interaction, 'That publishing template no longer exists.');
        await resetPanelChoice(interaction, publishing);
        return true;
      }
            if (!template.variables.length) {
        const draft = createDraft(interaction, template, {});
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        await showPreview(interaction, draft, { actions: stores.actions, roleMenus: stores.roleMenus, canvas: stores.canvas });
        await resetPanelChoice(interaction, publishing);
        return true;
      }
      await interaction.showModal(fillModal(template));
      await resetPanelChoice(interaction, publishing);
      return true;
    }

    // 2. The form comes back with the values; the preview follows.
    if (kind === 'fill' && interaction.isModalSubmit?.()) {
      const template = publishing.getTemplate(parts[2] ?? '');
      if (!template || template.guildId !== String(interaction.guildId)) {
        await replyError(interaction, 'That publishing template no longer exists.');
        return true;
      }
      const values = {};
      for (const variable of template.variables.slice(0, 5)) {
        values[variable.key] = interaction.fields.getTextInputValue(`v:${variable.key}`);
      }
      try {
        validateValues(template, values);
      } catch (error) {
        await replyError(interaction, error.message);
        return true;
      }

      const draft = createDraft(interaction, template, values);
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      await showPreview(interaction, draft, { actions: stores.actions, roleMenus: stores.roleMenus, canvas: stores.canvas });
      return true;
    }

    // 2b. A button of the preview looks real but does not run its action yet.
    if (kind === 'preview' && interaction.isButton?.()) {
      await interaction
        .reply(
          containerPayload('This is only a preview. Send the message first to use this button.', {
            tone: 'info',
            ephemeral: true,
          }),
        )
        .catch(() => {});
      return true;
    }

    const draft = readDraft(parts[2]);
    if (!draft || draft.guildId !== String(interaction.guildId)) {
      await replyError(interaction, 'That preview has expired. Pick the template again.');
      // The message of the press is a dead preview, so it leaves the channel too.
      await deleteStalePreview(interaction);
      return true;
    }

    // 3. Send or cancel the preview.
    if (kind === 'send' && interaction.isButton?.()) {
      const channel = await client.channels.fetch(draft.template.channelId).catch(() => null);
      if (!channel || typeof channel.send !== 'function') {
        await replyError(interaction, 'The target channel is no longer available.');
        return true;
      }
      const payload = preparePartPayload(
        await buildPart(draft, draft.template, { canvas: stores.canvas }),
        0,
        {
          actions: stores.actions,
          roleMenus: stores.roleMenus,
          guild: interaction.guild,
        },
      );
      const message = await channel.send(payload);
      forgetDraft(draft.id);
      stores.stats?.addMessagesSent?.(draft.guildId, 1);

      await interaction
        .update(
          containerPayload(`Sent to <#${channel.id}>: ${message.url}`, { tone: 'success' }),
        )
        .catch(() => {});
      // The team channel is only a workshop: clear it after the note. The sent
      // message stays, in case the template targets that same channel.
      scheduleChannelCleanup(client, stores.publishing, draft.guildId, draft.previewChannelId, [
        message.id,
      ]);
      return true;
    }

    if (kind === 'cancel' && interaction.isButton?.()) {
      forgetDraft(draft.id);
      await interaction
        .update(containerPayload('Publishing cancelled.', { tone: 'error' }))
        .catch(() => {});
      // Every message of the run goes, the panel stays.
      scheduleChannelCleanup(client, stores.publishing, draft.guildId, draft.previewChannelId);
      return true;
    }

    if (kind === 'ping' && interaction.isButton?.()) {
      draft.ping = !draft.ping;
      writeDraft(draft);
      await interaction.update(
        await previewPayload(draft, {
          actions: stores.actions,
          roleMenus: stores.roleMenus,
          guild: interaction.guild,
          canvas: stores.canvas,
        }),
      );
      return true;
    }

    // 4. The layout editor: the map of the message and one block at a time.
    if (kind === 'layout' && interaction.isButton?.()) {
      await interaction.reply(await layoutPayload(draft, interaction));
      return true;
    }

    // 4b. The text of a canvas block, written in Discord itself.
    if (kind === 'canvas' && interaction.isButton?.()) {
      const nodes = canvasNodes(draft);
      if (!nodes.length) {
        await replyError(interaction, 'This post has no canvas any more.');
        return true;
      }
      if (nodes.length > 1) {
        await interaction.reply(canvasPickPayload(draft, nodes));
        return true;
      }
      const modal = canvasModal(draft, nodes[0], stores);
      if (!modal) {
        await replyError(interaction, 'That canvas has no text to change or no longer exists.');
        return true;
      }
      await interaction.showModal(modal);
      return true;
    }

    if (kind === 'canvaspick' && interaction.isStringSelectMenu?.()) {
      const found = findNode(draft.nodes, String(interaction.values?.[0] ?? ''));
      if (!found || found.node.type !== 'media' || !found.node.canvas?.templateId) {
        await replyError(interaction, 'That canvas block is gone. Open the preview again.');
        return true;
      }
      const modal = canvasModal(draft, found.node, stores);
      if (!modal) {
        await replyError(interaction, 'That canvas has no text to change or no longer exists.');
        return true;
      }
      await interaction.showModal(modal);
      return true;
    }

    if (kind === 'canvasfill' && interaction.isModalSubmit?.()) {
      const found = findNode(draft.nodes, String(parts[3] ?? ''));
      if (!found || found.node.type !== 'media' || !found.node.canvas?.templateId) {
        await replyError(interaction, 'That canvas block is gone. Open the preview again.');
        return true;
      }
      const template = stores.canvas?.get?.(String(found.node.canvas.templateId));
      if (!template) {
        await replyError(interaction, 'That canvas template no longer exists.');
        return true;
      }
      // An empty field drops the value, so the canvas keeps its own text.
      const values = {};
      for (const element of canvasTexts(template)) {
        const value = String(interaction.fields.getTextInputValue(`c:${element.id}`) ?? '').trim();
        if (value) values[element.id] = value.slice(0, MAX_CANVAS_TEXT);
      }
      found.node.canvas.values = values;
      writeDraft(draft);
      await refreshPreview(interaction, draft, stores);
      await interaction
        .reply(
          containerPayload('Canvas updated. The preview shows the new picture.', {
            tone: 'success',
          }),
        )
        .catch(() => {});
      return true;
    }

    if (kind === 'pickblock' && interaction.isStringSelectMenu?.()) {
      const blockId = String(interaction.values?.[0] ?? '');
      if (!hasEntry(draft, blockId)) {
        await replyError(interaction, 'That block is gone. Open the layout again.');
        return true;
      }
      await interaction.update(await layoutPayload(draft, interaction, { blockId }));
      return true;
    }

    if (kind === 'block' && interaction.isButton?.()) {
      const blockId = String(parts[3] ?? '');
      const action = String(parts[4] ?? '');

      if (action === 'done') {
        await interaction
          .update(
            containerPayload('Layout closed. The preview stays in the channel.', { tone: 'info' }),
          )
          .catch(() => {});
        return true;
      }

      const isButtonEntry = blockId.startsWith('button~');
      const found = isButtonEntry ? null : findNode(draft.nodes, blockId);
      if (!isButtonEntry && !found) {
        await replyError(interaction, 'That block is gone. Open the layout again.');
        return true;
      }

      if (action === 'edit') {
        if (!found) {
          await replyError(interaction, 'A button beside a text has no text to edit.');
          return true;
        }
        await interaction.showModal(editTextModal(draft, found.node));
        return true;
      }

      if (action === 'color') {
        if (!found || found.node.type !== 'container') {
          await replyError(interaction, 'Only a container has a color.');
          return true;
        }
        await interaction.showModal(containerColorModal(draft, found.node));
        return true;
      }

      let nextId = blockId;
      let changed = false;
      if (isButtonEntry) {
        if (action === 'delete') {
          changed = removeButton(draft.nodes, blockId);
        } else if (action === 'up' || action === 'down') {
          const moved = moveButton(draft.nodes, blockId, action === 'up' ? -1 : 1);
          changed = Boolean(moved);
          if (moved) nextId = moved;
        }
      } else if (action === 'up') {
        changed = moveNode(draft.nodes, blockId, -1);
      } else if (action === 'down') {
        changed = moveNode(draft.nodes, blockId, 1);
      } else if (action === 'delete') {
        changed = removeNode(draft.nodes, blockId);
      }

      if (!changed) {
        await replyError(
          interaction,
          isButtonEntry
            ? 'There is no other text block that way.'
            : 'That block cannot move any further.',
        );
        return true;
      }
      writeDraft(draft);
      await refreshPreview(interaction, draft, stores);
      await interaction.update(
        await layoutPayload(draft, interaction, {
          blockId: hasEntry(draft, nextId) ? nextId : '',
        }),
      );
      return true;
    }

    if (kind === 'blockcolor' && interaction.isModalSubmit?.()) {
      const blockId = String(parts[3] ?? '');
      const found = findNode(draft.nodes, blockId);
      if (!found || found.node.type !== 'container') {
        await replyError(interaction, 'That container is gone. Open the layout again.');
        return true;
      }
      const hex = interaction.fields
        .getTextInputValue('color')
        .trim()
        .replace(/^#/, '');
      if (hex && !/^[0-9a-fA-F]{6}$/.test(hex)) {
        await replyError(interaction, 'Use a hex color like #5865F2, or leave the field empty.');
        return true;
      }
      found.node.accentColor = hex ? `#${hex.toLowerCase()}` : '';
      writeDraft(draft);
      await refreshPreview(interaction, draft, stores);
      await interaction.update(await layoutPayload(draft, interaction, { blockId }));
      return true;
    }

    if (kind === 'blockedit' && interaction.isModalSubmit?.()) {
      const blockId = String(parts[3] ?? '');
      const content = interaction.fields.getTextInputValue('content');
      if (!content.trim()) {
        await replyError(interaction, 'The text must not be empty.');
        return true;
      }
      if (!setNodeText(draft.nodes, blockId, content)) {
        await replyError(interaction, 'That block cannot hold text.');
        return true;
      }
      writeDraft(draft);
      await refreshPreview(interaction, draft, stores);
      await interaction.update(await layoutPayload(draft, interaction, { blockId }));
      return true;
    }

    // 5. One Add dropdown opens the form of the chosen block type.
    if (kind === 'add' && interaction.isStringSelectMenu?.()) {
      const choice = String(interaction.values?.[0] ?? '');
      const isComponents = isComponentPart(draft.template.part);
      let modal = null;
      if (choice === 'content') modal = addContentModal(draft);
      else if (choice === 'container' && isComponents) modal = addContainerModal(draft);
      else if (choice === 'media' && isComponents) modal = addMediaModal(draft);
      else if (choice === 'file' && isComponents) modal = addFileModal(draft);
      else if (choice === 'button') {
        modal = addButtonModal(draft, stores.actions.list?.(draft.guildId) ?? []);
      }
      if (!modal) {
        await replyError(interaction, 'That block type is not available here.');
        return true;
      }
      await interaction.showModal(modal);
      // Clear the dropdown, so the same block type can be picked again.
      await resetAddChoice(interaction, draft, stores);
      return true;
    }

    if (kind === 'content' && interaction.isModalSubmit?.()) {
      const content = interaction.fields.getTextInputValue('content').trim();
      if (!content) {
        await replyError(interaction, 'The text must not be empty.');
        return true;
      }
      if (!isComponentPart(draft.template.part)) {
        draft.text = [draft.text, content].filter(Boolean).join('\n');
      } else {
        const where = parsePosition(interaction.fields.getStringSelectValues('where')[0]);
        const added = insertNode(draft.nodes, where, { type: 'content', content, button: null });
        if (!added) {
          await replyError(
            interaction,
            'That place is full. A message holds 10 blocks, a container 10.',
          );
          return true;
        }
        draft.blockSeq = assignIds(draft.nodes, draft.blockSeq);
      }
      writeDraft(draft);
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      await showPreview(interaction, draft, { actions: stores.actions, roleMenus: stores.roleMenus, canvas: stores.canvas });
      return true;
    }

    if (kind === 'container' && interaction.isModalSubmit?.()) {
      const content = interaction.fields.getTextInputValue('content').trim();
      if (!content) {
        await replyError(interaction, 'The container needs a text block.');
        return true;
      }
      const where = parsePosition(interaction.fields.getStringSelectValues('where')[0]);
      if (where.containerId) {
        await replyError(interaction, 'A container cannot go inside another container.');
        return true;
      }
      const added = insertNode(draft.nodes, where, {
        type: 'container',
        // The template color is the default for every container added here.
        accentColor: draft.template.color || '',
        spoiler: false,
        items: [{ type: 'content', content, button: null }],
      });
      if (!added) {
        await replyError(interaction, 'A message holds at most 10 top-level blocks.');
        return true;
      }
      draft.blockSeq = assignIds(draft.nodes, draft.blockSeq);
      writeDraft(draft);
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      await showPreview(interaction, draft, { actions: stores.actions, roleMenus: stores.roleMenus, canvas: stores.canvas });
      return true;
    }

    if (kind === 'media' && interaction.isModalSubmit?.()) {
      const urls = String(interaction.fields.getTextInputValue('urls') ?? '')
        .split(/\s+/)
        .map((url) => url.trim())
        .filter(Boolean);
      const uploaded = interaction.fields.getUploadedFiles?.('images');
      const attachments = uploaded ? [...uploaded.values()] : [];

      if (!urls.length && !attachments.length) {
        await replyError(interaction, 'Add an image URL or upload at least one image.');
        return true;
      }
      if (urls.length + attachments.length > MAX_IMAGES) {
        await replyError(interaction, `A media gallery can hold at most ${MAX_IMAGES} images.`);
        return true;
      }

      const items = urls.map((url) => ({ url }));
      for (const attachment of attachments) {
        const type = String(attachment.contentType ?? '');
        if (!type.startsWith('image/')) {
          await replyError(interaction, `"${attachment.name}" is not an image.`);
          return true;
        }
        if (Number(attachment.size) > MAX_FILE_BYTES) {
          await replyError(interaction, `"${attachment.name}" is larger than 8 MB.`);
          return true;
        }
        const response = await fetch(attachment.url).catch(() => null);
        if (!response?.ok) {
          await replyError(interaction, `"${attachment.name}" could not be read.`);
          return true;
        }
        const buffer = Buffer.from(await response.arrayBuffer());
        if (buffer.length > MAX_FILE_BYTES) {
          await replyError(interaction, `"${attachment.name}" is larger than 8 MB.`);
          return true;
        }
        items.push({
          upload: {
            name: String(attachment.name ?? 'image'),
            type,
            size: buffer.length,
            dataUrl: `data:${type};base64,${buffer.toString('base64')}`,
          },
        });
      }

      const where = parsePosition(interaction.fields.getStringSelectValues('where')[0]);
      const added = insertNode(draft.nodes, where, { type: 'media', items });
      if (!added) {
        await replyError(
          interaction,
          'That place is full. A message holds 10 blocks, a container 10.',
        );
        return true;
      }
      draft.blockSeq = assignIds(draft.nodes, draft.blockSeq);
      writeDraft(draft);
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      await showPreview(interaction, draft, { actions: stores.actions, roleMenus: stores.roleMenus, canvas: stores.canvas });
      return true;
    }

    if (kind === 'file' && interaction.isModalSubmit?.()) {
      const files = interaction.fields.getUploadedFiles?.('file');
      const attachment = files?.first?.() ?? files?.values?.().next?.().value;
      if (!attachment) {
        await replyError(interaction, 'Attach one file.');
        return true;
      }
      if (Number(attachment.size) > MAX_FILE_BYTES) {
        await replyError(interaction, 'The file must be smaller than 8 MB.');
        return true;
      }
      const response = await fetch(attachment.url).catch(() => null);
      if (!response?.ok) {
        await replyError(interaction, 'The file could not be read.');
        return true;
      }
      const buffer = Buffer.from(await response.arrayBuffer());
      const type = attachment.contentType || 'application/octet-stream';
      const where = parsePosition(interaction.fields.getStringSelectValues('where')[0]);
      const added = insertNode(draft.nodes, where, {
        type: 'file',
        spoiler: false,
        upload: {
          name: attachment.name,
          type,
          size: buffer.length,
          dataUrl: `data:${type};base64,${buffer.toString('base64')}`,
        },
      });
      if (!added) {
        await replyError(
          interaction,
          'That place is full. A message holds 10 blocks, a container 10.',
        );
        return true;
      }
      draft.blockSeq = assignIds(draft.nodes, draft.blockSeq);
      writeDraft(draft);
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      await showPreview(interaction, draft, { actions: stores.actions, roleMenus: stores.roleMenus, canvas: stores.canvas });
      return true;
    }

    if (kind === 'button' && interaction.isModalSubmit?.()) {
      const label = interaction.fields.getTextInputValue('label').trim();
      const style = interaction.fields.getStringSelectValues('style')[0] ?? 'secondary';
      const actionId = interaction.fields.getStringSelectValues('action')[0] ?? '';
      const url = interaction.fields.getTextInputValue('url').trim();
      const position = interaction.fields.getStringSelectValues('position')[0] ?? 'row';

      if (!BUTTON_STYLES.has(style)) {
        await replyError(interaction, 'Unknown button style.');
        return true;
      }
      if (style === 'link') {
        if (!/^https?:\/\//i.test(url)) {
          await replyError(interaction, 'A Link button needs an http:// or https:// URL.');
          return true;
        }
      } else if (!actionId || actionId === 'none' || !stores.actions.get?.(actionId)) {
        await replyError(interaction, 'Pick a Button Action for this button.');
        return true;
      }

      const button = {
        label: label.slice(0, 80),
        style,
        emoji: '',
        actionId: style === 'link' ? '' : actionId,
        url: style === 'link' ? url : '',
        ephemeral: false,
      };
      if (!isComponentPart(draft.template.part)) {
        draft.buttons.push(button);
      } else if (position === 'beside') {
        const target = lastContentNode(draft.nodes);
        if (target) {
          target.button = button;
        } else if (
          !insertNode(draft.nodes, { containerId: '', index: null }, { type: 'row', buttons: [button] })
        ) {
          await replyError(interaction, 'The message holds at most 10 top-level blocks.');
          return true;
        }
      } else if (
        !insertNode(draft.nodes, { containerId: '', index: null }, { type: 'row', buttons: [button] })
      ) {
        await replyError(interaction, 'The message holds at most 10 top-level blocks.');
        return true;
      }
      draft.blockSeq = assignIds(draft.nodes, draft.blockSeq);
      writeDraft(draft);
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      await showPreview(interaction, draft, { actions: stores.actions, roleMenus: stores.roleMenus, canvas: stores.canvas });
      return true;
    }

    return true;
  } catch (error) {
    console.error('[publishing] Could not answer an interaction:', error);
    const message = error?.message || 'Something went wrong. Try again.';
    if (interaction.replied || interaction.deferred) {
      await interaction.followUp(containerPayload(message, { tone: 'error', ephemeral: true })).catch(() => {});
    } else {
      await replyError(interaction, message);
    }
    return true;
  }
}

/** Test helper: forgets every pending preview. */
export function resetPublishingDrafts() {
  for (const draft of drafts.values()) clearTimeout(draft.timer);
  drafts.clear();
}
