/**
 * Session data, the server list and the per-server lookups.
 *
 * Also home of /api/me and /api/guilds; every server id goes through
 * assertGuildAccess.
 */

import { listMembers as readMemberList, lookupMember } from '../dto/access.js';
import { findCategory } from '../dto/applications.js';
import {
  accessibleGuilds,
  buildGuildOverview,
  listCategories as readCategories,
  listChannels as readChannels,
  listEmojis as readEmojis,
  listMentionChannels as readMentionChannels,
  listMentionMembers as readMentionMembers,
  listRoles as readRoles,
} from '../dto/guild.js';
import { HttpError } from '../http/errors.js';
import { assertGuildAccess, canManageGuildAccess, requireGuild } from '../http/guildAccess.js';
import { isOwner } from '../http/owner.js';
import { readJsonBody, sendJson } from '../http/respond.js';
import { readText } from '../messages/compose.js';
import { ChannelType, PermissionsBitField } from 'discord.js';
import { SERVER_NOT_FOUND, onlyServerOwner } from '../lib/shared/messages.js';
import {
  botNeedsTheManageChannelsPermission,
  botNeedsManageChannelsToCreateChannel,
  chooseAnExistingCategoryForTheChannel,
  enterACategoryName,
  enterAChannelName,
} from './replies.js';

/**
 * GET /api/me
 * Open to everyone who may open that server.
 */
export async function getMe(context, req, res, session, params) {
  sendJson(res, 200, {
    user: session.user,
    admin: !session.fableConnect,
    isOwner: session.user ? await isOwner(context, session.user.id) : true,
    guilds: accessibleGuilds(context, session).map(({ id, name, iconUrl, modules }) => ({
      id,
      name,
      iconUrl,
      modules,
    })),
  });
}

/**
 * GET /api/guilds/:guildId/overview
 * Open to everyone who may open that server.
 */
export async function getGuildOverview(context, req, res, session, params) {
  const guildOverviewMatch = params;

  const guild = requireGuild(context, session, decodeURIComponent(guildOverviewMatch[1]));
  sendJson(res, 200, buildGuildOverview(context, guild));
}

/**
 * GET /api/guilds
 * Open to everyone who may open that server.
 */
export async function getGuildList(context, req, res, session, params) {
  sendJson(res, 200, { guilds: accessibleGuilds(context, session) });
}

/**
 * GET /api/guilds/:guildId/channels
 * Open to everyone who may open that server.
 */
export async function getChannels(context, req, res, session, params) {
  const channelsMatch = params;

  const guildId = decodeURIComponent(channelsMatch[1]);
  assertGuildAccess(session, guildId);
  const guild = context.client.guilds.cache.get(guildId);
  if (!guild) throw new HttpError(404, SERVER_NOT_FOUND);
  sendJson(res, 200, { channels: readChannels(guild, context.client) });
}

// Quick setup: creates a text or voice channel the dashboard can pick right away.
/**
 * POST /api/guilds/:guildId/channels
 * Requires the "settings" dashboard area.
 */
export async function createChannel(context, req, res, session, params) {
  const channelsMatch = params;

  const guildId = decodeURIComponent(channelsMatch[1]);
  const guild = requireGuild(context, session, guildId);
  const body = await readJsonBody(req);
  const channelType = body.type === undefined ? 'text' : body.type;
  if (channelType !== 'text' && channelType !== 'voice') {
    throw new HttpError(400, 'type must be text or voice.');
  }

  const raw = readText(body.name, 100, 'Channel name', { required: true });
  const name =
    channelType === 'voice'
      ? raw
      : raw
          .toLowerCase()
          .replace(/\s+/g, '-')
          .replace(/-+/g, '-')
          .replace(/^-|-$/g, '');
  if (!name) throw new HttpError(400, enterAChannelName);

  if (!guild.members.me?.permissions.has(PermissionsBitField.Flags.ManageChannels)) {
    throw new HttpError(
      403,
      botNeedsManageChannelsToCreateChannel,
    );
  }

  const normalized = (value) => value.trim().toLowerCase().replace(/\s+/g, '-');
  if ([...guild.channels.cache.values()].some(
    (channel) => normalized(channel.name) === normalized(name),
  )) {
    throw new HttpError(409, `A channel named "${name}" already exists. Choose another name.`);
  }

  const categoryId =
    body.categoryId === undefined ? '' : readText(body.categoryId, 32, 'categoryId');
  let category = null;
  if (categoryId) {
    category = findCategory(guild, categoryId);
    if (!category) {
      throw new HttpError(400, chooseAnExistingCategoryForTheChannel);
    }
  }

  let channel;
  try {
    channel = await guild.channels.create({
      name,
      type: channelType === 'voice' ? ChannelType.GuildVoice : ChannelType.GuildText,
      ...(category ? { parent: category.id } : {}),
      reason: 'Fable quick setup',
    });
  } catch (error) {
    throw new HttpError(400, `The channel could not be created: ${error.message}`);
  }

  sendJson(res, 200, { channel: { id: channel.id, name: channel.name } });
}

/**
 * GET /api/guilds/:guildId/members
 * Open to everyone who may open that server.
 */
export async function getMembers(context, req, res, session, params) {
  const membersMatch = params;

  const guild = requireGuild(context, session, decodeURIComponent(membersMatch[1]));
  // The member roster only feeds the owner's access editor.
  if (!canManageGuildAccess(session, guild)) {
    throw new HttpError(403, onlyServerOwner('list the members here'));
  }
  sendJson(res, 200, await readMemberList(guild));
}

/**
 * GET /api/guilds/:guildId/members/:userId
 * Open to everyone who may open that server.
 */
export async function getMember(context, req, res, session, params) {
  const memberMatch = params;

  const guild = requireGuild(context, session, decodeURIComponent(memberMatch[1]));
  if (!canManageGuildAccess(session, guild)) {
    throw new HttpError(403, onlyServerOwner('look up members here'));
  }
  sendJson(res, 200, await lookupMember(guild, decodeURIComponent(memberMatch[2])));
}

/**
 * GET /api/guilds/:guildId/roles
 * Open to everyone who may open that server.
 */
export async function getRoles(context, req, res, session, params) {
  const rolesMatch = params;

  const guildId = decodeURIComponent(rolesMatch[1]);
  assertGuildAccess(session, guildId);
  const guild = context.client.guilds.cache.get(guildId);
  if (!guild) throw new HttpError(404, SERVER_NOT_FOUND);
  sendJson(res, 200, { roles: readRoles(guild) });
}

/**
 * GET /api/guilds/:guildId/emojis
 * Open to everyone who may open that server.
 */
export async function getEmojis(context, req, res, session, params) {
  const emojisMatch = params;

  const guildId = decodeURIComponent(emojisMatch[1]);
  assertGuildAccess(session, guildId);
  const guild = context.client.guilds.cache.get(guildId);
  if (!guild) throw new HttpError(404, SERVER_NOT_FOUND);
  // The cache is filled on READY; fetch again so emojis added since then show up.
  await guild.emojis.fetch().catch(() => {});
  sendJson(res, 200, { emojis: readEmojis(guild) });
}

/**
 * GET /api/guilds/:guildId/mentions
 * Channel, role and emoji names for the dashboard message preview.
 */
export async function getMentions(context, req, res, session, params) {
  const guildId = decodeURIComponent(params[1]);
  assertGuildAccess(session, guildId);
  const guild = context.client.guilds.cache.get(guildId);
  if (!guild) throw new HttpError(404, SERVER_NOT_FOUND);
  await guild.emojis.fetch().catch(() => {});
  sendJson(res, 200, {
    channels: readMentionChannels(guild),
    roles: readRoles(guild),
    emojis: readEmojis(guild),
  });
}

/**
 * GET /api/guilds/:guildId/mentions/members?ids=1,2
 * Display names for the member ids a message mentions.
 */
export async function getMentionMembers(context, req, res, session, params) {
  const guild = requireGuild(context, session, decodeURIComponent(params[1]));
  const url = new URL(req.url, 'http://localhost');
  const ids = (url.searchParams.get('ids') ?? '')
    .split(',')
    .map((id) => id.trim())
    .filter(Boolean);
  sendJson(res, 200, { members: await readMentionMembers(guild, ids) });
}

/**
 * GET /api/guilds/:guildId/categories
 * Open to everyone who may open that server.
 */
export async function getCategories(context, req, res, session, params) {
  const categoriesMatch = params;

  const guildId = decodeURIComponent(categoriesMatch[1]);
  const guild = requireGuild(context, session, guildId);
  sendJson(res, 200, { categories: readCategories(guild) });
}

// Quick setup: creates a category the dashboard can pick right away.
/**
 * POST /api/guilds/:guildId/categories
 * Requires the "team" dashboard area.
 */
export async function createCategory(context, req, res, session, params) {
  const categoriesMatch = params;

  const guildId = decodeURIComponent(categoriesMatch[1]);
  const guild = requireGuild(context, session, guildId);
  const body = await readJsonBody(req);
  const raw = readText(body.name, 100, 'Category name', { required: true });
  const name = raw
    .toLowerCase()
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  if (!name) throw new HttpError(400, enterACategoryName);

  if (!guild.members.me?.permissions.has(PermissionsBitField.Flags.ManageChannels)) {
    throw new HttpError(
      403,
      botNeedsTheManageChannelsPermission,
    );
  }

  const normalized = (value) => value.trim().toLowerCase().replace(/\s+/g, '-');
  if (
    guild.channels.cache.some(
      (channel) =>
        channel.type === ChannelType.GuildCategory && normalized(channel.name) === name,
    )
  ) {
    throw new HttpError(409, `A category named "${name}" already exists. Choose another name.`);
  }

  let category;
  try {
    category = await guild.channels.create({
      name,
      type: ChannelType.GuildCategory,
      reason: 'Fable quick setup',
    });
  } catch (error) {
    throw new HttpError(400, `The category could not be created: ${error.message}`);
  }

  sendJson(res, 200, { category: { id: category.id, name: category.name } });
}
