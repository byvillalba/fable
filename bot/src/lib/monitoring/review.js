import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  MessageFlags,
  PermissionsBitField,
} from 'discord.js';
import { COLORS } from '../shared/colors.js';
import { dateTimeForGuild, formatTime } from '../shared/dateFormat.js';
import { containerPayload, embedContainer } from '../shared/embedV2.js';
import { targetName } from './normalize.js';
import {
  DEFAULT_ESCALATION_ACTION,
  ESCALATION_ACTIONS,
  MONITORING_WINDOW_MINUTES,
  TEAM_REVIEW_PREFIX,
} from './constants.js';
import {
  incidentDismissed,
  incidentMarkedAsReviewed,
  noAutomaticActionIsConfiguredReview,
  onlyServerManagersCanReviewJuniorIncidents,
  thisActionOnlyWorksInAServer,
  thisIncidentNoLongerExists,
  thisIncidentWasAlreadyReviewed,
  thisWarningIsPinnedInTheTeam,
  warningDismissedNoAutomaticActionWillBe,
} from './messages.js';

/** True when a reviewer may resolve an incident from the Discord message. */
export function canReviewIncident(guild, member, permissions = member?.permissions) {
  if (!guild || !member) return false;
  if (guild.ownerId === member.id) return true;
  return Boolean(
    permissions?.has?.(PermissionsBitField.Flags.Administrator) ||
      permissions?.has?.(PermissionsBitField.Flags.ManageGuild),
  );
}

/** True for the review buttons Fable posts in a server's review channel. */
export function isTeamMonitoringInteraction(interaction) {
  return (
    interaction?.isButton?.() &&
    String(interaction.customId ?? '').startsWith(`${TEAM_REVIEW_PREFIX}:`)
  );
}

export function reviewButtons(incidentId) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`${TEAM_REVIEW_PREFIX}:reviewed:${incidentId}`)
      .setLabel('Mark reviewed')
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId(`${TEAM_REVIEW_PREFIX}:dismissed:${incidentId}`)
      .setLabel('Dismiss')
      .setStyle(ButtonStyle.Secondary),
  );
}

export function incidentEmbed(
  guild,
  incident,
  meta,
  escalationAction = DEFAULT_ESCALATION_ACTION,
) {
  const role = guild?.roles?.cache?.get(incident.roleId);
  const roleValue = role ? `<@&${role.id}>` : 'Team role deleted';
  const datetime = dateTimeForGuild(guild);
  const recent = incident.details
    .slice(0, 5)
    .map((event) => {
      const target = event.targetName
        ? event.targetName
        : event.channelId
          ? `<#${event.channelId}>`
          : 'server action';
      return `• ${event.count > 1 ? `${event.count}× ` : ''}${target} · ${formatTime(
        event.createdAt,
        datetime,
      )}`;
    })
    .join('\n');

  const escalationLabel =
    ESCALATION_ACTIONS[escalationAction]?.label ?? escalationAction;
  const executedLabel =
    ESCALATION_ACTIONS[incident.escalationAction]?.label ?? incident.escalationAction;
  let escalationValue;
  if (incident.escalationResult) {
    escalationValue = `**${executedLabel}:** ${incident.escalationResult}`;
  } else if (incident.status === 'dismissed') {
    escalationValue = warningDismissedNoAutomaticActionWillBe;
  } else if (escalationAction === 'none') {
    escalationValue =
      noAutomaticActionIsConfiguredReview;
  } else if (incident.status === 'reviewed') {
    escalationValue =
      `Reviewed. If one more action is recorded for **${meta.label}**, Fable will ` +
      `**${escalationLabel.toLowerCase()}**. Dismiss this warning to stop it.`;
  } else {
    escalationValue =
      `If one more action is recorded for **${meta.label}**, Fable will ` +
      `**${escalationLabel.toLowerCase()}**.`;
  }

  const embed = new EmbedBuilder()
    .setColor(COLORS.warning)
    .setTitle('Junior action limit reached')
    .setDescription(
      `<@${incident.userId}> reached the review limit for a junior team member. ` +
        thisWarningIsPinnedInTheTeam,
    )
    .addFields(
      { name: 'Team role', value: roleValue, inline: true },
      {
        name: 'Action',
        value: `**${meta.label}**: ${incident.count} in ${MONITORING_WINDOW_MINUTES} minutes (limit ${meta.limit})`,
        inline: false,
      },
      { name: 'Escalation', value: escalationValue, inline: false },
    )
    .setTimestamp(new Date(incident.createdAt));

  if (recent) embed.addFields({ name: 'Recent activity', value: recent });
  embed.setFooter({ text: `Incident #${incident.id} · Review in Discord or the Fable dashboard` });
  return embed;
}

/**
 * The incident as Components V2: the warning container plus review buttons.
 *
 * It goes into the review channel, so it is public and has no ephemeral flag.
 */
export function incidentPayload(
  guild,
  incident,
  meta,
  escalationAction = DEFAULT_ESCALATION_ACTION,
  { footer, rows = [] } = {},
) {
  const embed = incidentEmbed(guild, incident, meta, escalationAction);
  if (footer) embed.setFooter({ text: footer });
  // The builder keeps its data in `data`, so the container gets plain JSON.
  const container = embedContainer(embed.toJSON(), { datetime: dateTimeForGuild(guild) });
  for (const row of rows) container.addActionRowComponents(row);
  return { flags: MessageFlags.IsComponentsV2, components: [container] };
}

/** Handles the Review/Dismiss buttons on an incident message. */
export async function handleTeamReviewInteraction(interaction, monitoring) {
  if (!isTeamMonitoringInteraction(interaction) || !monitoring) return false;
  if (!interaction.guild) {
    await interaction
      .reply(containerPayload(thisActionOnlyWorksInAServer, { tone: 'error' }))
      .catch(() => {});
    return true;
  }

  const [, status, rawId] = String(interaction.customId).split(':');
  if (!['reviewed', 'dismissed'].includes(status)) return false;

  const member =
    interaction.member ??
    (await interaction.guild.members.fetch(interaction.user.id).catch(() => null));
  if (
    !canReviewIncident(
      interaction.guild,
      member,
      interaction.memberPermissions ?? member?.permissions,
    )
  ) {
    await interaction
      .reply(containerPayload(onlyServerManagersCanReviewJuniorIncidents, { tone: 'error' }))
      .catch(() => {});
    return true;
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral }).catch(() => {});
  try {
    const incident = monitoring.getIncident(interaction.guild.id, Number(rawId));
    if (!incident) {
      await interaction.editReply(
        containerPayload(thisIncidentNoLongerExists, { tone: 'error' }),
      );
      return true;
    }
    if (incident.status !== 'open') {
      await interaction.editReply(
        containerPayload(thisIncidentWasAlreadyReviewed, { tone: 'warning' }),
      );
      return true;
    }
    await monitoring.reviewIncident({
      guild: interaction.guild,
      incidentId: incident.id,
      status,
      reviewerId: interaction.user.id,
      reviewerName: member?.displayName || interaction.user.username,
    });
    await interaction.editReply(
      containerPayload(
        status === 'reviewed' ? incidentMarkedAsReviewed : incidentDismissed,
        { tone: 'success' },
      ),
    );
  } catch (error) {
    console.warn('[team-monitoring] Could not review an incident:', error.message);
    await interaction
      .editReply(containerPayload(error.message, { tone: 'error' }))
      .catch(() => {});
  }
  return true;
}
