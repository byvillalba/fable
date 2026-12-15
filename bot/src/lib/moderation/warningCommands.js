import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  MessageFlags,
  PermissionsBitField,
} from 'discord.js';
import { containerPayload, textContainer } from '../shared/embedV2.js';
import { COLORS } from '../shared/colors.js';
import { dateTimeForGuild, formatDateTime } from '../shared/dateFormat.js';
import { warningExpiresAt } from './warnings.js';
import {
  MODERATION_DISABLED,
  USER_NOT_MEMBER,
  WARNINGS_DISABLED,
  youNeedPermission,
} from '../shared/messages.js';
import {
  botsCannotBeWarned,
  deletedTheLastWarning,
  fableCanOnlyManageWarningsInside,
  fableCannotWarnItself,
  noActiveWarnings,
  serverOwnerCannotBeWarned,
  thereWasNoWarningToDelete,
  warningsAreNotReadyYetPleaseTry,
  youCannotWarnYourself,
} from './messages.js';

const MAX_LISTED_WARNINGS = 10;
const MAX_REASON_LENGTH = 120;

function timestamp(value, datetime, style = 'f') {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Unknown';
  if (style === 'R') return `<t:${Math.floor(date.getTime() / 1000)}:R>`;
  if (style === 'D') return formatDateTime(date, datetime, { time: false });
  if (style === 't') return formatDateTime(date, datetime, { date: false });
  return formatDateTime(date, datetime);
}

function countLabel(count) {
  return `${count} warning${count === 1 ? '' : 's'}`;
}

/**
 * Shared pre-checks for /warn and /warnings. Returns the guild, settings and
 * stores after deferring the reply, or null when an error was sent.
 */
async function warningAccess(interaction) {
  if (!interaction.inGuild()) {
    await interaction.reply(
      containerPayload(fableCanOnlyManageWarningsInside, {
        ephemeral: true,
        tone: 'error',
      }),
    );
    return null;
  }

  const moderation = interaction.client.moderation;
  const warnings = interaction.client.warnings;
  if (!moderation || !warnings) {
    await interaction.reply(
      containerPayload(warningsAreNotReadyYetPleaseTry, {
        ephemeral: true,
        tone: 'error',
      }),
    );
    return null;
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const config = moderation.stateFor(interaction.guild.id);
  if (!config.enabled) {
    await interaction.editReply(
      containerPayload(MODERATION_DISABLED, {
        tone: 'error',
      }),
    );
    return null;
  }
  if (!config.warningsEnabled) {
    await interaction.editReply(
      containerPayload(
        WARNINGS_DISABLED,
        { tone: 'error' },
      ),
    );
    return null;
  }
  if (!interaction.memberPermissions?.has(PermissionsBitField.Flags.ModerateMembers)) {
    await interaction.editReply(
      containerPayload(youNeedPermission('Moderate Members', 'use warnings'), {
        tone: 'error',
      }),
    );
    return null;
  }

  return { guild: interaction.guild, config, warnings };
}

/** Adds a warning after checking that the target is a real member. */
export async function runWarnCommand(interaction) {
  const access = await warningAccess(interaction);
  if (!access) return;

  const targetUser = interaction.options.getUser('user', true);
  const targetMember = interaction.options.getMember('user');
  if (!targetMember) {
    await interaction.editReply(
      containerPayload(USER_NOT_MEMBER, { tone: 'error' }),
    );
    return;
  }
  if (targetUser.bot) {
    await interaction.editReply(containerPayload(botsCannotBeWarned, { tone: 'error' }));
    return;
  }
  if (targetUser.id === interaction.user.id) {
    await interaction.editReply(containerPayload(youCannotWarnYourself, { tone: 'error' }));
    return;
  }
  if (targetUser.id === interaction.client.user?.id) {
    await interaction.editReply(containerPayload(fableCannotWarnItself, { tone: 'error' }));
    return;
  }
  if (targetUser.id === access.guild.ownerId) {
    await interaction.editReply(
      containerPayload(serverOwnerCannotBeWarned, { tone: 'error' }),
    );
    return;
  }

  const reason = (interaction.options.getString('reason') ?? '').trim();
  const warning = access.warnings.add(access.guild.id, {
    userId: targetUser.id,
    userName: targetUser.globalName || targetUser.username,
    moderatorId: interaction.user.id,
    reason,
  });
  const active = access.warnings.listForUser(
    access.guild.id,
    targetUser.id,
    access.config.warningRetentionDays,
  );
  const expires = warningExpiresAt(warning.createdAt, access.config.warningRetentionDays);
  const datetime = dateTimeForGuild(access.guild);
  const deletes = expires
    ? `${timestamp(expires, datetime)} (${timestamp(expires, datetime, 'R')})`
    : 'Never';

  await interaction.editReply(
    containerPayload(
      `## Warning added\n<@${targetUser.id}> now has **${countLabel(active.length)}**.\n` +
        `**Warned:** ${timestamp(warning.createdAt, datetime)}\n` +
        `**Deletes:** ${deletes}\n` +
        `**Reason:** ${warning.reason || 'No reason provided'}`,
      { tone: 'warning' },
    ),
  );
}

/** The prefix of the two delete buttons; the user ID follows it. */
export const WARNINGS_ACTION_PREFIX = 'warnings:del:';

/** True for the button interactions of the /warnings answer. */
export function isWarningsAction(interaction) {
  return String(interaction?.customId ?? '').startsWith(WARNINGS_ACTION_PREFIX);
}

/** The warnings answer: the list, plus one button row to delete warnings. */
function warningsPayload({ targetUserId, active, retentionDays, datetime, notice = '' }) {
  const listed = active.slice(0, MAX_LISTED_WARNINGS);
  const lines = listed.map((warning, index) => {
    const expires = warningExpiresAt(warning.createdAt, retentionDays);
    const deletes = expires
      ? `${timestamp(expires, datetime)} (${timestamp(expires, datetime, 'R')})`
      : 'Never';
    const reason = warning.reason
      ? `\n**Reason:** ${warning.reason.slice(0, MAX_REASON_LENGTH)}`
      : '';
    return (
      `**Warning ${index + 1}**\n` +
      `**Warned:** ${timestamp(warning.createdAt, datetime)}\n` +
      `**Deletes:** ${deletes}${reason}`
    );
  });
  const more =
    active.length > MAX_LISTED_WARNINGS
      ? `\n\nShowing the ${MAX_LISTED_WARNINGS} most recent of **${active.length}**.`
      : '';
  const body =
    `## Warnings for <@${targetUserId}>\n` +
    `**Count:** ${countLabel(active.length)}\n\n` +
    `${lines.join('\n\n') || noActiveWarnings}${more}`;

  const container = textContainer(notice ? `${body}\n\n${notice}` : body, { color: COLORS.warning });
  container.addActionRowComponents(
    new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(`${WARNINGS_ACTION_PREFIX}last:${targetUserId}`)
        .setLabel('Delete last')
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(active.length === 0),
      new ButtonBuilder()
        .setCustomId(`${WARNINGS_ACTION_PREFIX}all:${targetUserId}`)
        .setLabel('Delete all')
        .setStyle(ButtonStyle.Danger)
        .setDisabled(active.length === 0),
    ),
  );

  return {
    flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
    components: [container],
  };
}

/**
 * Answers the delete buttons of /warnings.
 *
 * The permission is checked again on every press: the panel is only a view, not
 * a permission.
 */
export async function handleWarningsComponent(interaction, client) {
  if (!isWarningsAction(interaction)) return false;

  const [, , action, targetUserId] = String(interaction.customId).split(':');
  const moderation = client?.moderation;
  const warnings = client?.warnings;

  if (!interaction.inGuild?.() || !moderation || !warnings || !targetUserId) {
    await interaction
      .reply(
        containerPayload(fableCanOnlyManageWarningsInside, {
          ephemeral: true,
          tone: 'error',
        }),
      )
      .catch(() => {});
    return true;
  }

  const guildId = interaction.guildId ?? interaction.guild?.id;
  const config = moderation.stateFor(guildId);
  if (!config.enabled || !config.warningsEnabled) {
    await interaction
      .reply(
        containerPayload(WARNINGS_DISABLED, {
          ephemeral: true,
          tone: 'error',
        }),
      )
      .catch(() => {});
    return true;
  }
  if (!interaction.memberPermissions?.has(PermissionsBitField.Flags.ModerateMembers)) {
    await interaction
      .reply(
        containerPayload(youNeedPermission('Moderate Members', 'delete warnings'), {
          ephemeral: true,
          tone: 'error',
        }),
      )
      .catch(() => {});
    return true;
  }

  const removed =
    action === 'all'
      ? warnings.removeAllForUser(guildId, targetUserId)
      : warnings.removeLatest(guildId, targetUserId, config.warningRetentionDays);

  const active = warnings.listForUser(guildId, targetUserId, config.warningRetentionDays);
  const notice = removed
    ? action === 'all'
      ? `Deleted all ${countLabel(removed)}.`
      : deletedTheLastWarning
    : thereWasNoWarningToDelete;

  await interaction
    .update(
      warningsPayload({
        targetUserId,
        active,
        retentionDays: config.warningRetentionDays,
        datetime: dateTimeForGuild(interaction.guild),
        notice,
      }),
    )
    .catch(() => {});
  return true;
}

/** Lists a user's active warnings, including timestamps and expiry. */
export async function runWarningsCommand(interaction) {
  const access = await warningAccess(interaction);
  if (!access) return;

  const targetUser = interaction.options.getUser('user', true);
  const active = access.warnings.listForUser(
    access.guild.id,
    targetUser.id,
    access.config.warningRetentionDays,
  );
  await interaction.editReply(
    warningsPayload({
      targetUserId: targetUser.id,
      active,
      retentionDays: access.config.warningRetentionDays,
      datetime: dateTimeForGuild(access.guild),
    }),
  );
}
