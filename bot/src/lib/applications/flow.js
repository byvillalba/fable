import {
  ActionRowBuilder,
  AttachmentBuilder,
  ChannelType,
  MessageFlags,
  ModalBuilder,
  PermissionsBitField,
  TextInputBuilder,
  TextInputStyle,
} from 'discord.js';
import {
  applicationModalPayload,
  readApplicationAnswers,
  renderTicketMessage,
  ticketMessageForRule,
} from './modal/index.js';
import { applicationWindowClosed } from './normalize.js';
import { buildComponents, resolvePartComponents } from '../shared/components.js';
import { buildComponentsV2 } from '../shared/componentsV2.js';
import { containerPayload, messageV2Payload } from '../shared/embedV2.js';
import { dateTimeForGuild } from '../shared/dateFormat.js';
import {
  applicantIsNoLongerAMember,
  applicationAccepted,
  applicationChannelCouldNotBeCreatedPlease,
  applicationChannelIsNoLongerAvailable,
  applicationCouldNotBeOpenedPleaseTry,
  applicationCouldNotBeSaved,
  applicationFormCouldNotBeOpened,
  applicationRejected,
  applicationRuleNoLongerExists,
  applicationWindowHasClosed,
  applicationsCanOnlyBeOpened,
  onlyTheReviewTeamCanAskQuestions,
  onlyTheReviewTeamCanDecideApplications,
  questionCouldNotBeSent,
  questionSentToTheApplicant,
  roleForThisApplicationIsNoLonger,
  roleForThisApplicationNoLongerExists,
  thisApplicationIsNoLongerAvailable,
  thisApplicationIsNoLongerOpen,
  thisApplicationWasAlreadyDecided,
  writeAQuestionFirst,
  youAlreadyHaveAnOpenApplication,
} from './messages.js';
import { needPermission } from '../shared/messages.js';

const APPLY_BUTTON_PREFIXES = new Set(['applyok', 'applyno', 'applyask']);
const APPLY_MODAL_PREFIXES = new Set(['apply', 'applydeny', 'applyaskmodal']);
const ARCHIVE_SWEEP_INTERVAL_MS = 60 * 60 * 1000;

/** True for the buttons and modals that belong to the application flow. */
export function isApplicationInteraction(interaction) {
  if (!interaction.isButton() && !interaction.isModalSubmit()) return false;
  const prefix = String(interaction.customId ?? '').split(':')[0];
  return APPLY_BUTTON_PREFIXES.has(prefix) || APPLY_MODAL_PREFIXES.has(prefix);
}

function windowOpen(rule) {
  return !applicationWindowClosed(rule);
}

function roleName(guild, rule) {
  return guild.roles.cache.get(rule.roleId)?.name || 'this role';
}

async function replyEphemeral(interaction, content, tone = 'error') {
  const payload = containerPayload(content, { tone });
  if (interaction.deferred || interaction.replied) {
    await interaction.editReply(payload).catch(() => {});
    return;
  }
  await interaction.reply(payload).catch(() => {});
}

async function reviewMember(interaction) {
  if (!interaction.guild) return null;
  const cached = interaction.guild.members.cache.get(interaction.user.id);
  if (cached) return cached;
  return interaction.guild.members.fetch(interaction.user.id).catch(() => null);
}

function canReview(guild, member, rule) {
  if (!member) return false;
  if (guild.ownerId === member.id) return true;
  if (member.permissions.has(PermissionsBitField.Flags.Administrator)) return true;
  if (member.permissions.has(PermissionsBitField.Flags.ManageGuild)) return true;
  return (rule?.reviewerRoleIds ?? []).some((roleId) => member.roles.cache.has(roleId));
}

function channelNameFor(user) {
  const base = String(user?.username ?? 'member')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  return `application-${base || 'member'}`.slice(0, 100);
}

function buildApplyModal(guild, rule) {
  return applicationModalPayload(rule, roleName(guild, rule));
}

/** Builds the stored ticket message as a Discord payload. */
function ticketMessagePayload(part, deps, guild) {
  if (part.mode === 'components') {
    const built = buildComponentsV2(part.nodes, deps.actions);
    return {
      flags: MessageFlags.IsComponentsV2,
      components: built.components,
      files: built.files.map((file) => new AttachmentBuilder(file.buffer, { name: file.name })),
    };
  }

  const rows = buildComponents(resolvePartComponents(part, deps.actions));
  const payload = messageV2Payload({
    content: part.content,
    embed: part.embed,
    rows,
    datetime: dateTimeForGuild(guild),
  });
  if (payload) return payload;
  return rows.length
    ? { content: part.content || undefined, components: rows }
    : { content: part.content || undefined };
}

/** Opens the application modal from an application button action. */
export async function openApplicationModal(interaction, action, deps) {
  if (!interaction.guild) {
    await replyEphemeral(interaction, applicationsCanOnlyBeOpened);
    return;
  }
  const rule = deps.applications.getRuleByAction(interaction.guild.id, action.id);
  if (!rule) {
    await replyEphemeral(interaction, thisApplicationIsNoLongerAvailable);
    return;
  }
  if (!windowOpen(rule)) {
    await replyEphemeral(interaction, applicationWindowHasClosed);
    return;
  }
  if (deps.applications.findOpenForUser(interaction.guild.id, interaction.user.id)) {
    await replyEphemeral(interaction, youAlreadyHaveAnOpenApplication);
    return;
  }

  const member =
    interaction.guild.members.cache.get(interaction.user.id) ??
    (await interaction.guild.members.fetch(interaction.user.id).catch(() => null));
  const role = interaction.guild.roles.cache.get(rule.roleId);
  if (!role) {
    await replyEphemeral(interaction, roleForThisApplicationIsNoLonger);
    return;
  }
  if (member?.roles.cache.has(role.id)) {
    await replyEphemeral(interaction, `You already have the **${role.name}** role.`);
    return;
  }
  if (!interaction.guild.members.me?.permissions.has(PermissionsBitField.Flags.ManageChannels)) {
    await replyEphemeral(
      interaction,
      needPermission('Manage Channels', 'to open application tickets'),
    );
    return;
  }

  try {
    await interaction.showModal(buildApplyModal(interaction.guild, rule));
  } catch (error) {
    console.warn('[applications] Could not open the application modal:', error.message);
    await replyEphemeral(interaction, applicationFormCouldNotBeOpened);
  }
}

async function handleApplyModal(interaction, deps) {
  const ruleId = interaction.customId.split(':')[1] ?? '';
  if (!interaction.guild) {
    await replyEphemeral(interaction, applicationsCanOnlyBeOpened);
    return;
  }
  const guild = interaction.guild;
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const rule = deps.applications.getRuleById(ruleId);
  if (!rule || rule.guildId !== guild.id) {
    await replyEphemeral(interaction, thisApplicationIsNoLongerAvailable);
    return;
  }
  if (!windowOpen(rule)) {
    await replyEphemeral(interaction, applicationWindowHasClosed);
    return;
  }
  if (deps.applications.findOpenForUser(guild.id, interaction.user.id)) {
    await replyEphemeral(interaction, youAlreadyHaveAnOpenApplication);
    return;
  }

  const member =
    guild.members.cache.get(interaction.user.id) ??
    (await guild.members.fetch(interaction.user.id).catch(() => null));
  const role = guild.roles.cache.get(rule.roleId);
  if (!member || !role) {
    await replyEphemeral(interaction, roleForThisApplicationIsNoLonger);
    return;
  }
  if (member.roles.cache.has(role.id)) {
    await replyEphemeral(interaction, `You already have the **${role.name}** role.`);
    return;
  }
  if (!guild.members.me?.permissions.has(PermissionsBitField.Flags.ManageChannels)) {
    await replyEphemeral(
      interaction,
      needPermission('Manage Channels', 'to open application tickets'),
    );
    return;
  }

  const answers = readApplicationAnswers(rule, interaction);

  const overwrites = [
    {
      id: guild.roles.everyone.id,
      deny: [PermissionsBitField.Flags.ViewChannel],
    },
    {
      id: interaction.user.id,
      allow: [
        PermissionsBitField.Flags.ViewChannel,
        PermissionsBitField.Flags.SendMessages,
        PermissionsBitField.Flags.ReadMessageHistory,
      ],
    },
    {
      id: interaction.client.user.id,
      allow: [
        PermissionsBitField.Flags.ViewChannel,
        PermissionsBitField.Flags.SendMessages,
        PermissionsBitField.Flags.ReadMessageHistory,
        PermissionsBitField.Flags.ManageChannels,
      ],
    },
  ];
  for (const roleId of rule.reviewerRoleIds) {
    overwrites.push({
      id: roleId,
      allow: [
        PermissionsBitField.Flags.ViewChannel,
        PermissionsBitField.Flags.SendMessages,
        PermissionsBitField.Flags.ReadMessageHistory,
      ],
    });
  }

  const category = rule.categoryId
    ? guild.channels.cache.get(rule.categoryId)
    : null;
  let channel;
  try {
    channel = await guild.channels.create({
      name: channelNameFor(interaction.user),
      type: ChannelType.GuildText,
      parent: category?.type === ChannelType.GuildCategory ? category.id : undefined,
      permissionOverwrites: overwrites,
      reason: `Application for ${role.name}`,
    });
  } catch (error) {
    console.warn('[applications] Could not create the ticket channel:', error.message);
    await interaction.editReply(
      containerPayload(applicationChannelCouldNotBeCreatedPlease, {
        tone: 'error',
      }),
    );
    return;
  }

  let application;
  try {
    application = deps.applications.createApplication({
      guildId: guild.id,
      ruleId: rule.id,
      userId: interaction.user.id,
      userTag: interaction.user.tag,
      channelId: channel.id,
      answers,
      text: '',
    });
    if (!application) throw new Error(applicationCouldNotBeSaved);

    const ticketPart = ticketMessageForRule(rule);
    if (ticketPart) {
      const rendered = renderTicketMessage(ticketPart, {
        guild,
        role,
        user: interaction.user,
        application,
      });
      await channel.send({
        ...ticketMessagePayload(rendered, deps, guild),
        allowedMentions: { users: [interaction.user.id] },
      });
    }
  } catch (error) {
    console.warn('[applications] Could not open the application:', error.message);
    if (application) deps.applications.removeApplication(application.id, { refund: true });
    await channel.delete('Application setup failed').catch(() => {});
    await interaction.editReply(
      containerPayload(
        error.message.includes('open application') || error.message.includes('application window')
          ? error.message
          : applicationCouldNotBeOpenedPleaseTry,
        { tone: 'error' },
      ),
    );
    return;
  }

  await interaction.editReply(
    containerPayload(`Your application is open in <#${channel.id}>.`, { tone: 'success' }),
  );
}

async function closeTicket(deps, { application, rule, guild, outcome, reason, actorName }) {
  const channel = await deps.client.channels.fetch(application.channelId).catch(() => null);
  if (!channel) {
    deps.applications.removeApplication(application.id);
    return;
  }

  const archive = rule?.archiveMode === 'archive' && rule.archiveCategoryId;
  if (archive) {
    const category = guild.channels.cache.get(rule.archiveCategoryId);
    if (category?.type === ChannelType.GuildCategory) {
      await channel
        .setParent(category.id, { lockPermissions: false, reason: 'Application archived' })
        .catch((error) =>
          console.warn('[applications] Could not move the archived channel:', error.message),
        );
    }
    await channel.permissionOverwrites
      .edit(application.userId, {
        SendMessages: false,
        AddReactions: false,
        CreatePublicThreads: false,
        CreatePrivateThreads: false,
      })
      .catch(() => {});
    const lines = [
      outcome === 'accepted'
        ? `Accepted by **${actorName}**.`
        : `Rejected by **${actorName}**.`,
    ];
    if (reason) lines.push(`Reason: ${reason}`);
    lines.push(`This channel will be deleted in ${rule.archiveDeleteDays} day(s).`);
    await channel.send({ content: lines.join('\n') }).catch(() => {});
    deps.applications.markArchived(
      application.id,
      new Date(Date.now() + rule.archiveDeleteDays * 86400000).toISOString(),
    );
    return;
  }

  try {
    await channel.delete(`Application ${outcome}`);
    deps.applications.removeApplication(application.id);
  } catch (error) {
    console.warn('[applications] Could not delete the ticket channel:', error.message);
    // Retry through the archive sweep instead of leaving the channel unreachable.
    deps.applications.markArchived(application.id, new Date(Date.now() + 3600000).toISOString());
  }
}

/** Assigns the role and closes the ticket, or closes it as rejected. */
export async function decideApplication(
  deps,
  { guild, application, outcome, reason = '', actorId = null, actorName = 'the team' },
) {
  if (!application || application.status !== 'open') {
    throw new Error(thisApplicationIsNoLongerOpen);
  }
  const rule = deps.applications.getRuleById(application.ruleId);
  if (!rule) throw new Error(applicationRuleNoLongerExists);

  if (outcome === 'accepted') {
    const role = guild.roles.cache.get(rule.roleId);
    if (!role) throw new Error(roleForThisApplicationNoLongerExists);
    if (!role.editable) {
      throw new Error("Fable cannot assign that role. Move it below Fable's highest role.");
    }
    const member = await guild.members.fetch(application.userId).catch(() => null);
    if (!member) throw new Error(applicantIsNoLongerAMember);
    try {
      await member.roles.add(role, `Application accepted by ${actorName}`);
    } catch (error) {
      throw new Error(`The role could not be assigned: ${error.message}`);
    }
  }

  const changed = deps.applications.setDecision(application.id, {
    status: outcome,
    reason,
    decidedBy: actorId,
  });
  if (!changed) throw new Error(thisApplicationWasAlreadyDecided);

  if (outcome === 'accepted' && deps.teamMonitoring) {
    try {
      await deps.teamMonitoring.assignFromApplication({
        guild,
        userId: application.userId,
        roleId: rule.roleId,
      });
    } catch (error) {
      console.warn('[applications] Could not assign the junior status:', error.message);
    }
  }

  await closeTicket(deps, { application, rule, guild, outcome, reason, actorName });
  return { ...application, status: outcome, reason };
}

async function handleDecisionButton(interaction, outcome, deps) {
  if (!interaction.guild) return;
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const applicationId = interaction.customId.split(':')[1] ?? '';
  const application = deps.applications.getApplication(interaction.guild.id, applicationId);
  if (!application || application.status !== 'open' || application.channelId !== interaction.channelId) {
    await interaction.editReply(
      containerPayload(thisApplicationIsNoLongerOpen, { tone: 'error' }),
    );
    return;
  }
  const rule = deps.applications.getRuleById(application.ruleId);
  const member = await reviewMember(interaction);
  if (!canReview(interaction.guild, member, rule)) {
    await interaction.editReply(
      containerPayload(onlyTheReviewTeamCanDecideApplications, { tone: 'error' }),
    );
    return;
  }

  try {
    await decideApplication(deps, {
      guild: interaction.guild,
      application,
      outcome,
      actorId: interaction.user.id,
      actorName: member?.displayName || interaction.user.username,
    });
    await interaction.editReply(
      containerPayload(outcome === 'accepted' ? applicationAccepted : applicationRejected, {
        tone: outcome === 'accepted' ? 'success' : 'warning',
      }),
    );
  } catch (error) {
    await interaction.editReply(containerPayload(error.message, { tone: 'error' }));
  }
}

async function handleDenyButton(interaction, deps) {
  if (!interaction.guild) return;
  const applicationId = interaction.customId.split(':')[1] ?? '';
  const application = deps.applications.getApplication(interaction.guild.id, applicationId);
  if (
    !application ||
    application.status !== 'open' ||
    application.channelId !== interaction.channelId
  ) {
    await replyEphemeral(interaction, thisApplicationIsNoLongerOpen);
    return;
  }
  const rule = deps.applications.getRuleById(application.ruleId);
  const member = await reviewMember(interaction);
  if (!canReview(interaction.guild, member, rule)) {
    await replyEphemeral(interaction, onlyTheReviewTeamCanDecideApplications);
    return;
  }

  const modal = new ModalBuilder()
    .setCustomId(`applydeny:${application.id}`)
    .setTitle('Reject application')
    .addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('reason')
          .setLabel('Reason (optional)')
          .setStyle(TextInputStyle.Paragraph)
          .setMaxLength(1000)
          .setRequired(false),
      ),
    );
  await interaction.showModal(modal);
}

async function handleDenyModal(interaction, deps) {
  if (!interaction.guild) return;
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const applicationId = interaction.customId.split(':')[1] ?? '';
  const application = deps.applications.getApplication(interaction.guild.id, applicationId);
  if (
    !application ||
    application.status !== 'open' ||
    application.channelId !== interaction.channelId
  ) {
    await interaction.editReply(
      containerPayload(thisApplicationIsNoLongerOpen, { tone: 'error' }),
    );
    return;
  }
  const rule = deps.applications.getRuleById(application.ruleId);
  const member = await reviewMember(interaction);
  if (!canReview(interaction.guild, member, rule)) {
    await interaction.editReply(
      containerPayload(onlyTheReviewTeamCanDecideApplications, { tone: 'error' }),
    );
    return;
  }

  try {
    await decideApplication(deps, {
      guild: interaction.guild,
      application,
      outcome: 'denied',
      reason: interaction.fields.getTextInputValue('reason').trim(),
      actorId: interaction.user.id,
      actorName: member?.displayName || interaction.user.username,
    });
    await interaction.editReply(
      containerPayload(applicationRejected, { tone: 'warning' }),
    );
  } catch (error) {
    await interaction.editReply(containerPayload(error.message, { tone: 'error' }));
  }
}

async function handleAskButton(interaction, deps) {
  if (!interaction.guild) return;
  const applicationId = interaction.customId.split(':')[1] ?? '';
  const application = deps.applications.getApplication(interaction.guild.id, applicationId);
  if (
    !application ||
    application.status !== 'open' ||
    application.channelId !== interaction.channelId
  ) {
    await replyEphemeral(interaction, thisApplicationIsNoLongerOpen);
    return;
  }
  const rule = deps.applications.getRuleById(application.ruleId);
  const member = await reviewMember(interaction);
  if (!canReview(interaction.guild, member, rule)) {
    await replyEphemeral(interaction, onlyTheReviewTeamCanAskQuestions);
    return;
  }

  const modal = new ModalBuilder()
    .setCustomId(`applyaskmodal:${application.id}`)
    .setTitle('Ask the applicant')
    .addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('question')
          .setLabel('Question')
          .setStyle(TextInputStyle.Paragraph)
          .setMaxLength(1000)
          .setRequired(true),
      ),
    );
  await interaction.showModal(modal);
}

async function handleAskModal(interaction, deps) {
  if (!interaction.guild) return;
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const applicationId = interaction.customId.split(':')[1] ?? '';
  const application = deps.applications.getApplication(interaction.guild.id, applicationId);
  if (
    !application ||
    application.status !== 'open' ||
    application.channelId !== interaction.channelId
  ) {
    await interaction.editReply(
      containerPayload(thisApplicationIsNoLongerOpen, { tone: 'error' }),
    );
    return;
  }
  const rule = deps.applications.getRuleById(application.ruleId);
  const member = await reviewMember(interaction);
  if (!canReview(interaction.guild, member, rule)) {
    await interaction.editReply(
      containerPayload(onlyTheReviewTeamCanAskQuestions, { tone: 'error' }),
    );
    return;
  }

  const channel = await deps.client.channels.fetch(application.channelId).catch(() => null);
  if (!channel || typeof channel.send !== 'function') {
    await interaction.editReply(
      containerPayload(applicationChannelIsNoLongerAvailable, { tone: 'error' }),
    );
    return;
  }
  const question = interaction.fields.getTextInputValue('question').trim();
  if (!question) {
    await interaction.editReply(containerPayload(writeAQuestionFirst, { tone: 'error' }));
    return;
  }

  try {
    await channel.send({
      ...containerPayload(
        `<@${application.userId}> **Question from <@${interaction.user.id}>**\n${question}`,
        { ephemeral: false },
      ),
      allowedMentions: { users: [application.userId] },
    });
    await interaction.editReply(
      containerPayload(questionSentToTheApplicant, { tone: 'success' }),
    );
  } catch (error) {
    console.warn('[applications] Could not send the question:', error.message);
    await interaction.editReply(
      containerPayload(questionCouldNotBeSent, { tone: 'error' }),
    );
  }
}

/** Routes application buttons and modals. */
export async function handleApplicationInteraction(interaction, deps) {
  const prefix = String(interaction.customId ?? '').split(':')[0];
  if (interaction.isButton()) {
    if (prefix === 'applyok') return handleDecisionButton(interaction, 'accepted', deps);
    if (prefix === 'applyno') return handleDenyButton(interaction, deps);
    if (prefix === 'applyask') return handleAskButton(interaction, deps);
    return;
  }
  if (interaction.isModalSubmit()) {
    if (prefix === 'apply') return handleApplyModal(interaction, deps);
    if (prefix === 'applydeny') return handleDenyModal(interaction, deps);
    if (prefix === 'applyaskmodal') return handleAskModal(interaction, deps);
  }
}

/** Deletes archived ticket channels whose retention has elapsed. */
export async function sweepArchivedApplications({ client, applications }) {
  for (const application of applications.dueArchived()) {
    let channel = null;
    try {
      channel = await client.channels.fetch(application.channelId);
    } catch (error) {
      if (Number(error?.code) === 10003) {
        applications.removeApplication(application.id);
        continue;
      }
      console.warn('[applications] Could not fetch an archived channel:', error.message);
      continue;
    }
    if (!channel) {
      applications.removeApplication(application.id);
      continue;
    }
    const deleted = await channel
      .delete('Archived application expired')
      .then(() => true)
      .catch((error) => {
        console.warn('[applications] Could not delete an archived channel:', error.message);
        return false;
      });
    if (deleted) applications.removeApplication(application.id);
  }
}

/** Dashboard decision, mirroring the ticket buttons. */
export async function decideApplicationFromDashboard(
  deps,
  { guild, applicationId, outcome, reason = '', actor = null },
) {
  const application = deps.applications.getApplication(guild.id, applicationId);
  if (!application || application.status !== 'open') {
    throw new Error(thisApplicationIsNoLongerOpen);
  }
  return decideApplication(deps, {
    guild,
    application,
    outcome,
    reason,
    actorId: actor?.id ?? null,
    actorName: actor?.globalName || actor?.username || 'the dashboard',
  });
}

export { ARCHIVE_SWEEP_INTERVAL_MS };
