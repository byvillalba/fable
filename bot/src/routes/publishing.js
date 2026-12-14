/**
 * Publishing templates, the team channel and sending one post (area: publishing).
 */

import { guildPublishing } from '../dto/publishing.js';
import { HttpError } from '../http/errors.js';
import { requireGuild } from '../http/guildAccess.js';
import { readJsonBody, sendJson } from '../http/respond.js';
import { findMember } from '../http/session.js';
import { partHasContent } from '../lib/messages/normalize.js';
import { MAX_PING_ROLES } from '../lib/publishing/constants.js';
import { normalizeVariables } from '../lib/publishing/normalize.js';
import { fillCanvasImages } from '../lib/publishing/canvas.js';
import { removePublishPanel, refreshPublishPanel } from '../lib/publishing/panel.js';
import {
  renderPart,
  validateValues,
  withDefaultColor,
  withPing,
} from '../lib/publishing/render.js';
import { standardAuthor, standardValues } from '../lib/publishing/standard.js';
import { preparePartPayload, readText } from '../messages/compose.js';

/** The channel of a template must exist in that server and accept messages. */
function readChannel(guild, value, label) {
  const channelId = readText(value, 32, label, { required: true });
  const channel = guild.channels.cache.get(channelId);
  if (!channel) throw new HttpError(404, 'That channel is not in this server.');
  if (!channel.isTextBased() || typeof channel.send !== 'function') {
    throw new HttpError(400, 'That channel cannot receive messages.');
  }
  return channelId;
}

/** The default color of a template, stored as `#rrggbb` or empty. */
function readTemplateColor(value) {
  const hex = String(value ?? '')
    .trim()
    .replace(/^#/, '');
  if (!hex) return '';
  if (!/^[0-9a-fA-F]{6}$/.test(hex)) {
    throw new HttpError(400, 'The template color must be a hex color like #5865F2.');
  }
  return `#${hex.toLowerCase()}`;
}

/** The roles a post may mention: at most three, all of them in this server. */
function readPingRoles(guild, value) {
  const list = Array.isArray(value) ? value : value ? [value] : [];
  const out = [];
  for (const entry of list) {
    const roleId = readText(entry, 32, 'pingRoleIds');
    if (!roleId || out.includes(roleId)) continue;
    if (!guild.roles.cache.get(roleId)) {
      throw new HttpError(404, 'That ping role is not in this server.');
    }
    out.push(roleId);
    if (out.length >= MAX_PING_ROLES) break;
  }
  return out;
}

/**
 * GET /api/guilds/:guildId/publishing
 * Requires the "publishing" dashboard area.
 */
export async function getPublishing(context, req, res, session, params) {
  const guildId = decodeURIComponent(params[1]);
  requireGuild(context, session, guildId);
  sendJson(res, 200, guildPublishing(context, guildId));
}

/**
 * POST /api/guilds/:guildId/publishing
 * Saves the team channel and posts or moves the panel message.
 */
export async function savePublishingSettings(context, req, res, session, params) {
  const guildId = decodeURIComponent(params[1]);
  const guild = requireGuild(context, session, guildId);
  const body = await readJsonBody(req);

  const current = context.publishing.settingsFor(guildId);
  const teamChannelId = body.teamChannelId
    ? readChannel(guild, body.teamChannelId, 'teamChannelId')
    : '';

  if (current.teamChannelId && current.teamChannelId !== teamChannelId) {
    await removePublishPanel(context.client, context.publishing, guildId);
  }

  await context.publishing.saveSettings(guildId, {
    teamChannelId,
    panelMessageId: current.teamChannelId === teamChannelId ? current.panelMessageId : '',
  });

  if (teamChannelId) {
    try {
      await refreshPublishPanel(context.client, context.publishing, guildId);
    } catch (error) {
      console.warn('[publishing] Could not post the team panel:', error.message);
    }
  }

  sendJson(res, 200, guildPublishing(context, guildId));
}

/**
 * POST /api/guilds/:guildId/publishing/templates
 * Creates or updates one template.
 */
export async function savePublishingTemplate(context, req, res, session, params) {
  const guildId = decodeURIComponent(params[1]);
  const guild = requireGuild(context, session, guildId);
  const body = await readJsonBody(req);

  if (body.id) {
    const existing = context.publishing.getTemplate(String(body.id));
    if (!existing || existing.guildId !== guildId) {
      throw new HttpError(404, 'Publishing template not found.');
    }
  }

  const part = body.part;
  if (!partHasContent(part)) {
    throw new HttpError(400, 'The template has no content.');
  }

  try {
    await context.publishing.saveTemplate({
      id: readText(body.id, 64, 'id'),
      guildId,
      name: readText(body.name, 80, 'name', { required: true }),
      channelId: readChannel(guild, body.channelId, 'channelId'),
      pingRoleIds: readPingRoles(guild, body.pingRoleIds ?? body.pingRoleId),
      color: readTemplateColor(body.color),
      variables: normalizeVariables(body.variables),
      part,
    });
  } catch (error) {
    throw new HttpError(400, error.message);
  }

  await refreshPublishPanel(context.client, context.publishing, guildId).catch((error) => {
    console.warn('[publishing] Could not refresh the team panel:', error.message);
  });
  sendJson(res, 200, guildPublishing(context, guildId));
}

/**
 * DELETE /api/guilds/:guildId/publishing/templates/:templateId
 */
export async function deletePublishingTemplate(context, req, res, session, params) {
  const guildId = decodeURIComponent(params[1]);
  requireGuild(context, session, guildId);
  const templateId = decodeURIComponent(params[2]);
  const template = context.publishing.getTemplate(templateId);
  if (!template || template.guildId !== guildId) {
    throw new HttpError(404, 'Publishing template not found.');
  }
  await context.publishing.removeTemplate(templateId);
  await refreshPublishPanel(context.client, context.publishing, guildId).catch((error) => {
    console.warn('[publishing] Could not refresh the team panel:', error.message);
  });
  sendJson(res, 200, guildPublishing(context, guildId));
}

/**
 * POST /api/guilds/:guildId/publishing/templates/:templateId/send
 * Fills the template and posts it to its channel.
 */
export async function sendPublishingTemplate(context, req, res, session, params) {
  const guildId = decodeURIComponent(params[1]);
  const guild = requireGuild(context, session, guildId);
  const templateId = decodeURIComponent(params[2]);
  const template = context.publishing.getTemplate(templateId);
  if (!template || template.guildId !== guildId) {
    throw new HttpError(404, 'Publishing template not found.');
  }

  const body = await readJsonBody(req);
  // The author may pick another channel and other ping roles than the template.
  const channelId = body.channelId
    ? readChannel(guild, body.channelId, 'channelId')
    : template.channelId;
  const channel = guild.channels.cache.get(channelId);
  if (!channel || typeof channel.send !== 'function') {
    throw new HttpError(404, 'The target channel of this template is no longer available.');
  }
  const pingRoleIds = body.pingRoleIds
    ? readPingRoles(guild, body.pingRoleIds)
    : template.pingRoleIds;
  // Only the Zepp version comes from the dashboard: the bot cannot read it.
  const zeppVersion = readText(body.standardValues?.['version.zepp'], 32, 'standardValues');

  let payload;
  try {
    const values = validateValues(template, body.values);
    // The dashboard may send a layout it edited from the filled template, so
    // content, links and images added there win over the stored layout.
    const source =
      body.part && typeof body.part === 'object' && !Array.isArray(body.part)
        ? body.part
        : template.part;
    const member = session.user ? await findMember(guild, session.user.id) : null;
    const standard = standardValues({
      guild,
      channel,
      author: standardAuthor(member, session.user),
      version: context.version,
      zeppVersion,
    });
    const rendered = withDefaultColor(
      withPing(
        renderPart(renderPart(source, values), standard),
        pingRoleIds,
        body.ping === true,
      ),
      template.color,
    );
    const part = await fillCanvasImages(rendered, {
      canvasStore: context.canvas,
      guildId,
      values: body.canvasValues,
    });
    payload = preparePartPayload(part, 0, {
      actions: context.actions,
      roleMenus: context.roleMenus,
      guild,
    });
  } catch (error) {
    throw new HttpError(400, error.message);
  }

  const message = await channel.send(payload).catch((error) => {
    throw new HttpError(400, `Discord could not send the message: ${error.message}`);
  });
  context.stats?.addMessagesSent?.(guildId, 1);

  sendJson(res, 200, {
    sent: { channelId: channel.id, messageId: message.id, url: message.url },
  });
}
