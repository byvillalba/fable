/**
 * Application rules, modals and open tickets (area: applications).
 */

import {
  applicantsPayload,
  applicationRulePayload,
  applicationsPayload,
  readApplicationRuleInput,
  validateApplicationTicketMessage,
} from '../dto/applications.js';
import { HttpError } from '../http/errors.js';
import { requireGuild } from '../http/guildAccess.js';
import { readJsonBody, sendJson } from '../http/respond.js';
import {
  applicationWindowClosed,
  decideApplicationFromDashboard,
} from '../lib/applications/index.js';
import { readText } from '../messages/compose.js';
import { APPLICATION_RULE_NOT_FOUND, SAVED_MODAL_NOT_FOUND } from '../lib/shared/messages.js';
import { decideTheOpenApplicationsBeforeDeleting } from './replies.js';

/**
 * GET /api/guilds/:guildId/applications
 * Requires the "applications" dashboard area.
 */
export async function getApplications(context, req, res, session, params) {
  const applicationsMatch = params;

  const guildId = decodeURIComponent(applicationsMatch[1]);
  const guild = requireGuild(context, session, guildId);
  const applicants = await applicantsPayload(context, guild);
  sendJson(res, 200, {
    rules: applicationsPayload(context, guild, context.applications.listOpen(guild.id)),
    applicants,
  });
}

/**
 * GET /api/guilds/:guildId/applications/modals
 * Requires the "applications" dashboard area.
 */
export async function getApplicationModals(context, req, res, session, params) {
  const applicationModalsMatch = params;

  const guildId = decodeURIComponent(applicationModalsMatch[1]);
  requireGuild(context, session, guildId);
  sendJson(res, 200, { modals: context.applications.listModals(guildId) });
}

/**
 * POST /api/guilds/:guildId/applications/modals
 * Requires the "applications" dashboard area.
 */
export async function saveApplicationModals(context, req, res, session, params) {
  const applicationModalsMatch = params;

  const guildId = decodeURIComponent(applicationModalsMatch[1]);
  requireGuild(context, session, guildId);
  const body = await readJsonBody(req);
  const name = readText(body.name, 60, 'Modal name', { required: true });
  try {
    const modal = context.applications.saveModal(guildId, {
      id: body.id ? String(body.id) : '',
      name,
      modal: body.modal,
    });
    sendJson(res, 200, { modal, modals: context.applications.listModals(guildId) });
  } catch (error) {
    throw new HttpError(400, error.message);
  }
}

/**
 * DELETE /api/guilds/:guildId/applications/modals/:modalId
 * Requires the "applications" dashboard area.
 */
export async function deleteApplicationModal(context, req, res, session, params) {
  const applicationModalMatch = params;

  const guildId = decodeURIComponent(applicationModalMatch[1]);
  requireGuild(context, session, guildId);
  const modalId = decodeURIComponent(applicationModalMatch[2]);
  if (!context.applications.removeModal(guildId, modalId)) {
    throw new HttpError(404, SAVED_MODAL_NOT_FOUND);
  }
  sendJson(res, 200, { modals: context.applications.listModals(guildId) });
}

/**
 * POST /api/guilds/:guildId/applications/rules
 * Requires the "applications" dashboard area.
 */
export async function saveApplicationRule(context, req, res, session, params) {
  const applicationRulesMatch = params;

  const guildId = decodeURIComponent(applicationRulesMatch[1]);
  const guild = requireGuild(context, session, guildId);
  const body = await readJsonBody(req);
  const input = readApplicationRuleInput(guild, body);
  try {
    validateApplicationTicketMessage(input.ticketMessage, context.actions);
  } catch (error) {
    throw new HttpError(400, error.message);
  }
  const role = guild.roles.cache.get(input.roleId);
  const actionName = `Application: ${role.name}`.slice(0, 60);

  let rule;
  if (body.id) {
    const existing = context.applications.getRule(guildId, String(body.id));
    if (!existing) throw new HttpError(404, APPLICATION_RULE_NOT_FOUND);
    const existingAction = existing.actionId
      ? context.actions.get(existing.actionId)
      : null;
    const wasClosed = applicationWindowClosed(existing, {
      sent: Boolean(existingAction?.lastSentAt),
    });
    try {
      rule = context.applications.updateRule(guildId, existing.id, input);
    } catch (error) {
      throw new HttpError(400, error.message);
    }
    if (wasClosed) {
      context.applications.setReopenPending(guildId, rule.id, true);
      rule = context.applications.getRule(guildId, rule.id);
    }
    const action = context.actions.get(rule.actionId);
    if (action) {
      await context.actions.rename(action.id, actionName);
    } else {
      try {
        const created = await context.actions.create(guildId, {
          name: actionName,
          type: 'application',
          guildId,
        });
        context.applications.setActionId(guildId, rule.id, created.id);
      } catch (error) {
        throw new HttpError(400, error.message);
      }
    }
  } else {
    let action;
    try {
      action = await context.actions.create(guildId, {
        name: actionName,
        type: 'application',
        guildId,
      });
      rule = context.applications.createRule(guildId, input, action.id);
    } catch (error) {
      if (action) await context.actions.remove(action.id);
      throw new HttpError(400, error.message);
    }
  }

  const applicants = await applicantsPayload(context, guild);
  sendJson(res, 200, {
    rule: applicationRulePayload(
      context,
      guild,
      context.applications.getRule(guildId, rule.id),
      new Map([[rule.id, applicants.filter((entry) => entry.ruleId === rule.id).length]]),
    ),
    rules: applicationsPayload(context, guild, context.applications.listOpen(guildId)),
    applicants,
  });
}

/**
 * DELETE /api/guilds/:guildId/applications/rules/:ruleId
 * Requires the "applications" dashboard area.
 */
export async function deleteApplicationRule(context, req, res, session, params) {
  const applicationRuleMatch = params;

  const guildId = decodeURIComponent(applicationRuleMatch[1]);
  const guild = requireGuild(context, session, guildId);
  const ruleId = decodeURIComponent(applicationRuleMatch[2]);
  const rule = context.applications.getRule(guildId, ruleId);
  if (!rule) throw new HttpError(404, APPLICATION_RULE_NOT_FOUND);
  if (context.applications.countOpenForRule(guildId, ruleId) > 0) {
    throw new HttpError(409, decideTheOpenApplicationsBeforeDeleting);
  }
  context.applications.removeRule(guildId, ruleId);
  if (rule.actionId) await context.actions.remove(rule.actionId);
  sendJson(res, 200, {
    rules: applicationsPayload(context, guild, context.applications.listOpen(guildId)),
    applicants: await applicantsPayload(context, guild),
  });
}

/**
 * POST /api/guilds/:guildId/applications/:applicationId/:decision
 * Requires the "applications" dashboard area.
 */
export async function decideApplication(context, req, res, session, params) {
  const applicationDecisionMatch = params;

  const guildId = decodeURIComponent(applicationDecisionMatch[1]);
  const guild = requireGuild(context, session, guildId);
  const applicationId = decodeURIComponent(applicationDecisionMatch[2]);
  const outcome = applicationDecisionMatch[3] === 'accept' ? 'accepted' : 'denied';
  const body = await readJsonBody(req);
  try {
    await decideApplicationFromDashboard(
      {
        client: context.client,
        applications: context.applications,
        actions: context.actions,
        teamMonitoring: context.teamMonitoring,
      },
      {
        guild,
        applicationId,
        outcome,
        reason: typeof body.reason === 'string' ? body.reason : '',
        actor: session.user ?? null,
      },
    );
  } catch (error) {
    throw new HttpError(409, error.message);
  }
  sendJson(res, 200, {
    rules: applicationsPayload(context, guild, context.applications.listOpen(guildId)),
    applicants: await applicantsPayload(context, guild),
  });
}
