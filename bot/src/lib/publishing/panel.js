/**
 * The publishing panel inside the team channel.
 *
 * One message lists every template and offers a dropdown. The message is posted
 * again after a change, so the channel always shows the current templates.
 */

import {
  ActionRowBuilder,
  MessageFlags,
  StringSelectMenuBuilder,
  TextDisplayBuilder,
} from 'discord.js';
import { PermissionsBitField } from 'discord.js';
import { textContainer } from '../shared/embedV2.js';

export const PUBLISH_IDS = Object.freeze({
  pick: 'publish:pick',
  // Every button of a preview carries this id, so no action runs before the send.
  preview: 'publish:preview',
  prefix: 'publish:',
});

/** True for every custom id of the publishing flow. */
export function isPublishingId(customId) {
  return String(customId ?? '').startsWith(PUBLISH_IDS.prefix);
}

/** Who may publish from the team channel: owner, admins, managers, setup roles. */
export function canUsePublishing(member, settings) {
  if (!member) return false;
  if (member.id && member.id === member.guild?.ownerId) return true;
  const permissions = member.permissions;
  if (permissions?.has?.(PermissionsBitField.Flags.Administrator)) return true;
  if (permissions?.has?.(PermissionsBitField.Flags.ManageGuild)) return true;
  const roles = settings?.setup?.roleIds ?? [];
  return roles.some((roleId) => member.roles?.cache?.has?.(roleId));
}

/** The channel name of the template, so the dropdown shows a name, not an id. */
function channelName(template, client) {
  if (!template?.channelId) return '';
  const channel = client?.channels?.cache?.get?.(String(template.channelId));
  return String(channel?.name ?? '');
}

/** How many canvas blocks a message part holds, containers included. */
export function canvasCount(part) {
  let total = 0;
  const walk = (nodes) => {
    for (const node of nodes || []) {
      if (!node || typeof node !== 'object') continue;
      if (node.type === 'container') walk(node.items);
      else if (node.type === 'media' && node.canvas?.templateId) total += 1;
    }
  };
  walk(part?.nodes);
  return total;
}

function templateLine(template) {
  const variables = template.variables.length
    ? `${template.variables.length} ${template.variables.length === 1 ? 'variable' : 'variables'}`
    : 'no variables';
  const channel = template.channelId ? `<#${template.channelId}>` : '_no channel_';
  const canvases = canvasCount(template.part);
  const canvas = canvases
    ? `${canvases} ${canvases === 1 ? 'canvas' : 'canvases'}`
    : 'no canvas';
  return `**${template.name}**\n${channel} · ${variables} · ${canvas}`;
}

/** The panel message with every template of the server. */
export function publishPanelPayload(templates, { client } = {}) {
  const list = templates.length
    ? templates.map(templateLine).join('\n\n')
    : '_No publishing templates yet. Create one in the dashboard._';
  const container = textContainer(
    '## Publishing\nPick a template below. Fable asks for its values, then shows a preview before it sends.',
  );
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(list));

  if (templates.length) {
    const select = new StringSelectMenuBuilder()
      .setCustomId(PUBLISH_IDS.pick)
      .setPlaceholder('Pick a template')
      .addOptions(
        templates.slice(0, 25).map((template) => {
          const name = channelName(template, client);
          const where = !template.channelId
            ? 'No channel'
            : name
              ? `Sends to #${name}`
              : 'Sends to the saved channel';
          return {
            value: template.id,
            label: template.name.slice(0, 100),
            description: where.slice(0, 100),
          };
        }),
      );
    container.addActionRowComponents(new ActionRowBuilder().addComponents(select));
  }

  return { flags: MessageFlags.IsComponentsV2, components: [container] };
}

/** Posts or edits the panel and remembers the message id. */
export async function refreshPublishPanel(client, publishing, guildId) {
  const settings = publishing.settingsFor(guildId);
  if (!settings.teamChannelId) return null;

  const channel = await client.channels.fetch(settings.teamChannelId).catch(() => null);
  if (!channel || typeof channel.send !== 'function') {
    await publishing.saveSettings(guildId, { panelMessageId: '' });
    return null;
  }

  const payload = publishPanelPayload(publishing.listTemplates(guildId), { client });
  if (settings.panelMessageId) {
    const message = await channel.messages?.fetch?.(settings.panelMessageId).catch(() => null);
    if (message) {
      await message.edit(payload);
      return message.id;
    }
  }

  const message = await channel.send(payload);
  await publishing.saveSettings(guildId, { panelMessageId: message.id });
  return message.id;
}

/** Removes the panel message from a team channel that is switched off. */
export async function removePublishPanel(client, publishing, guildId) {
  const settings = publishing.settingsFor(guildId);
  const channelId = settings.teamChannelId;
  if (!channelId || !settings.panelMessageId) {
    await publishing.saveSettings(guildId, { panelMessageId: '' });
    return;
  }
  const channel = await client.channels.fetch(channelId).catch(() => null);
  const message = await channel?.messages?.fetch?.(settings.panelMessageId).catch(() => null);
  await message?.delete?.().catch(() => {});
  await publishing.saveSettings(guildId, { panelMessageId: '' });
}
