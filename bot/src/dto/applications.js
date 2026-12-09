/**
 * JSON for application rules, applicants and modals.
 */

import { HttpError } from '../http/errors.js';
import { ticketMessageForRule, ticketMessageMode } from '../lib/applications/modal/index.js';
import {
  applicationWindowClosed,
  missingApplicationReviewButtons,
} from '../lib/applications/index.js';
import { buildComponents, resolvePartComponents } from '../lib/shared/components.js';
import { buildComponentsV2 } from '../lib/shared/componentsV2.js';
import { readText } from '../messages/compose.js';
import { ChannelType } from 'discord.js';
import {
  addATicketMessageWithAccept,
  archiveCategoryDoesNotExist,
  chooseARoleApplicantsShouldReceive,
  oneOfTheReviewerRolesIsNo,
  pickACategoryForArchivedApplicationTickets,
  ticketCategoryDoesNotExist,
} from './replies.js';

export function applicationRulePayload(context, guild, rule, applicantCounts) {
  const action = context.actions.get(rule.actionId);
  const role = guild.roles.cache.get(rule.roleId);
  const category = guild.channels.cache.get(rule.categoryId);
  const archiveCategory = guild.channels.cache.get(rule.archiveCategoryId);
  const now = Date.now();
  const closed = applicationWindowClosed(rule, {
    sent: Boolean(action?.lastSentAt),
    now,
  });
  return {
    ...rule,
    roleName: role?.name || 'Deleted role',
    categoryName: category?.name || '',
    archiveCategoryName: archiveCategory?.name || '',
    reviewerRoles: rule.reviewerRoleIds
      .map((roleId) => guild.roles.cache.get(roleId))
      .filter(Boolean)
      .map((entry) => ({ id: entry.id, name: entry.name, color: entry.hexColor })),
    ticketMessage: ticketMessageForRule(rule),
    ticketMessageMode: ticketMessageMode(rule),
    actionName: action?.name || '',
    actionSentAt: action?.lastSentAt || null,
    active: Boolean(role && action?.lastSentAt && !closed),
    closed,
    applicantCount: applicantCounts?.get(rule.id) ?? 0,
  };
}

export function applicationsPayload(context, guild, applicants = []) {
  const applicantCounts = new Map();
  for (const application of applicants) {
    applicantCounts.set(application.ruleId, (applicantCounts.get(application.ruleId) ?? 0) + 1);
  }
  return context.applications
    .listRules(guild.id)
    .map((rule) => applicationRulePayload(context, guild, rule, applicantCounts));
}

export async function applicantsPayload(context, guild) {
  const open = context.applications.listOpen(guild.id);
  return Promise.all(
    open.map(async (application) => {
      const member = await guild.members.fetch(application.userId).catch(() => null);
      const rule = context.applications.getRuleById(application.ruleId);
      const role = rule ? guild.roles.cache.get(rule.roleId) : null;
      return {
        id: application.id,
        ruleId: application.ruleId,
        roleName: role?.name || 'Deleted role',
        userId: application.userId,
        name: member?.displayName || application.userTag || 'Unknown member',
        tag: member?.user.tag || application.userTag,
        avatarUrl:
          member?.displayAvatarURL({ size: 64 }) ||
          member?.user.displayAvatarURL({ size: 64 }) ||
          null,
        channelId: application.channelId,
        createdAt: application.createdAt,
        status: application.status,
      };
    }),
  );
}

export function findCategory(guild, value) {
  const id = typeof value === 'string' ? value.trim() : '';
  if (!id) return null;
  const channel = guild.channels.cache.get(id);
  return channel?.type === ChannelType.GuildCategory ? channel : null;
}

export function readApplicationRuleInput(guild, body) {
  const roleId = readText(body.roleId, 32, 'roleId', { required: true });
  const role = guild.roles.cache.get(roleId);
  if (!role || role.id === guild.roles.everyone.id) {
    throw new HttpError(400, chooseARoleApplicantsShouldReceive);
  }
  if (!role.editable) {
    throw new HttpError(400, "Fable cannot assign that role. Move it below Fable's highest role.");
  }

  if (body.categoryId) {
    const category = findCategory(guild, body.categoryId);
    if (!category) throw new HttpError(400, ticketCategoryDoesNotExist);
  }
  if (body.archiveCategoryId) {
    const category = findCategory(guild, body.archiveCategoryId);
    if (!category) throw new HttpError(400, archiveCategoryDoesNotExist);
  }
  if (body.archiveMode === 'archive' && !body.archiveCategoryId) {
    throw new HttpError(400, pickACategoryForArchivedApplicationTickets);
  }

  const reviewerRoleIds = Array.isArray(body.reviewerRoleIds)
    ? [...new Set(body.reviewerRoleIds.map((id) => String(id)))]
    : [];
  for (const reviewerId of reviewerRoleIds) {
    if (reviewerId === guild.id || !guild.roles.cache.has(reviewerId)) {
      throw new HttpError(400, oneOfTheReviewerRolesIsNo);
    }
  }

  return {
    roleId,
    questions: body.questions,
    modal: body.modal,
    ticketMessage: body.ticketMessage,
    closesAt: body.closesAt ?? null,
    maxApplications: body.maxApplications,
    categoryId: body.categoryId ?? '',
    archiveMode: body.archiveMode,
    archiveCategoryId: body.archiveCategoryId ?? '',
    archiveDeleteDays: body.archiveDeleteDays,
    reviewerRoleIds,
  };
}

export function validateApplicationTicketMessage(part, actions) {
  if (!part) return;
  if (part.mode === 'none') {
    throw new Error(addATicketMessageWithAccept);
  }
  if (part.mode === 'components') {
    buildComponentsV2(part.nodes, actions);
  } else {
    buildComponents(resolvePartComponents(part, actions));
  }

  const missing = missingApplicationReviewButtons(part);
  if (missing.length) {
    throw new Error(
      `Add the ${missing.join(' and ')} review button${missing.length === 1 ? '' : 's'} to the ticket message.`,
    );
  }
}
