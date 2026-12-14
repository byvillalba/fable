import { randomBytes } from 'node:crypto';
import { getConnectTrust } from '../core/connectTrust.js';
import { COLORS } from '../shared/colors.js';
import { formatDate } from '../shared/dateFormat.js';
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  MessageFlags,
  PermissionsBitField,
  TextDisplayBuilder,
} from 'discord.js';
import {
  DEFAULT_TEAM_LINK_DAYS,
  TEAM_LINK_RENEW_BEFORE_MS,
  normalizeAccess,
  normalizeTeamLink,
} from '../core/dashboardAccess.js';
import {
  chooseTheChannelForTheTeamLink,
  createATeamLinkFirst,
  fableCannotSeeThatChannelAnyMore,
  fableMayNotViewOrSendMessages,
  teamMessageNeedsTheFableConnectAddress,
} from './messages.js';

/** Accent color of the team message container: the normal Fable accent. */
const TEAM_LINK_ACCENT = COLORS.default;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Builds the shareable /join/<token> URL for one Fable Connect address. */
export function teamLinkJoinUrl(joinBase, token, deploymentId = '') {
  const base = String(joinBase ?? '').trim();
  const value = String(token ?? '').trim();
  if (!base || !value) return '';
  try {
    const url = new URL(base);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
    // Root query, because Fable Connect is a single-page app and Cloudflare
    // Pages serves the root document; the /join path would not reach the SPA.
    url.searchParams.set('join', value);
    // The hub resolves only this installation, so a link is never broadcast to
    // every customer's bot. Older links without it are intentionally refused.
    if (deploymentId) url.searchParams.set('deployment', String(deploymentId));
    return url.toString();
  } catch {
    return '';
  }
}

/** The Components V2 message that keeps the link in the team channel. */
export function buildTeamLinkMessage({ guildName, url, expiresAt, datetime }) {
  const container = new ContainerBuilder()
    .setAccentColor(TEAM_LINK_ACCENT)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent('## Server team dashboard'),
      new TextDisplayBuilder().setContent(
        `Members with the allowed roles can open the dashboard of **${guildName}** with this link. It is valid until ${formatDate(expiresAt, datetime)} and renews automatically while auto-renew is on.\n\n${url}`,
      ),
    )
    .addActionRowComponents(
      new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setStyle(ButtonStyle.Link)
          .setLabel('Open team dashboard')
          .setURL(url),
      ),
    );

  return { flags: MessageFlags.IsComponentsV2, components: [container] };
}

async function resolveChannel(client, channelId) {
  const cached = client.channels?.cache?.get?.(channelId);
  if (cached) return cached;
  return client.channels?.fetch?.(channelId).catch(() => null) ?? null;
}

function newTeamLink(now) {
  return normalizeTeamLink({
    token: randomBytes(24).toString('base64url'),
    createdAt: now,
    expiresAt: now + DEFAULT_TEAM_LINK_DAYS * DAY_MS,
  });
}

/**
 * Posts or edits the team message and returns its id. Nothing is written to the
 * settings here, so a failed Discord call leaves the saved state untouched.
 */
export async function postTeamLinkMessage(context, guildId, access) {
  const { teamChannel, teamLink } = access;
  if (!teamChannel.channelId) {
    throw new Error(chooseTheChannelForTheTeamLink);
  }
  if (!teamLink) {
    throw new Error(createATeamLinkFirst);
  }

  const url = teamLinkJoinUrl(
    teamChannel.joinBase,
    teamLink.token,
    getConnectTrust()?.deploymentId ?? '',
  );
  if (!url) {
    throw new Error(
      teamMessageNeedsTheFableConnectAddress,
    );
  }

  const guild = context.client.guilds?.cache?.get?.(guildId);
  const channel = await resolveChannel(context.client, teamChannel.channelId);
  if (!channel) {
    throw new Error(fableCannotSeeThatChannelAnyMore);
  }

  const permissions = channel.permissionsFor?.(guild?.members?.me ?? null);
  if (
    permissions &&
    (!permissions.has(PermissionsBitField.Flags.ViewChannel) ||
      !permissions.has(PermissionsBitField.Flags.SendMessages))
  ) {
    throw new Error(fableMayNotViewOrSendMessages);
  }

  const payload = buildTeamLinkMessage({
    guildName: guild?.name ?? 'this server',
    url,
    expiresAt: teamLink.expiresAt,
    datetime: context.settings?.get?.(guildId)?.datetime,
  });

  if (teamChannel.messageId) {
    const existing = await channel.messages?.fetch?.(teamChannel.messageId).catch(() => null);
    if (existing) {
      const edited = await existing.edit(payload);
      return edited.id;
    }
  }

  const sent = await channel.send(payload);
  return sent.id;
}

/** Removes the posted message, e.g. after revoking the link. */
export async function removeTeamLinkMessage(context, access) {
  const { teamChannel } = access;
  if (!teamChannel.messageId) return;
  const channel = await resolveChannel(context.client, teamChannel.channelId ?? '');
  if (!channel) return;
  const message = await channel.messages?.fetch?.(teamChannel.messageId).catch(() => null);
  await message?.delete().catch(() => null);
}

/**
 * Renews links shortly before they expire and edits the posted message. Runs on
 * a timer, so a team channel keeps working without anyone opening the dashboard.
 */
export async function renewTeamChannels(context, now = Date.now()) {
  let renewed = 0;

  for (const guildId of context.settings?.listGuildIds?.() ?? []) {
    const settings = context.settings.get(guildId);
    const access = normalizeAccess(settings.access);
    const { teamChannel, teamLink } = access;
    if (!teamChannel.enabled || !teamChannel.autoRenew || !teamLink) continue;
    if (teamLink.expiresAt - now > TEAM_LINK_RENEW_BEFORE_MS) continue;

    const nextLink = newTeamLink(now);
    try {
      const messageId = await postTeamLinkMessage(context, guildId, {
        ...access,
        teamLink: nextLink,
      });
      await context.settings.update(guildId, {
        ...settings,
        access: {
          ...access,
          teamLink: nextLink,
          teamChannel: { ...teamChannel, messageId },
        },
      });
      renewed += 1;
      console.log(`[team-link] Renewed the team link of ${guildId}.`);
    } catch (error) {
      // Keep the old link and try again next hour; nothing is saved on failure.
      console.warn(`[team-link] Could not renew the team link of ${guildId}:`, error.message);
    }
  }

  return renewed;
}
