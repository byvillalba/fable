/**
 * Every dashboard API route in one table, plus handleRequest.
 *
 * A server route must name module, shared or ownerOnly; the route-table test
 * fails otherwise.
 */

import { NOT_FOUND } from '../lib/shared/messages.js';

import { assertRouteAccess } from '../http/gate.js';
import { HttpError } from '../http/errors.js';
import { requireDashboardSession } from '../http/session.js';
import { compileRoute, matchRoute } from './match.js';
import * as access from './access.js';
import * as actions from './actions.js';
import * as admin from './admin.js';
import * as applications from './applications.js';
import * as autoDelete from './autoDelete.js';
import * as canvas from './canvas.js';
import * as connect from './connect.js';
import * as dynamicSlowMode from './dynamicSlowMode.js';
import * as health from './health.js';
import * as invites from './invites.js';
import * as joinRoles from './joinRoles.js';
import * as messages from './messages.js';
import * as meta from './meta.js';
import * as moderation from './moderation.js';
import * as monitoring from './monitoring.js';
import * as presence from './presence.js';
import * as publishing from './publishing.js';
import * as roleSelection from './roleSelection.js';
import * as security from './security.js';
import * as settings from './settings.js';
import * as stickyMessages from './stickyMessages.js';
import * as team from './team.js';
import * as teamLinks from './teamLinks.js';
import * as voiceChannels from './voiceChannels.js';
import * as welcome from './welcome.js';

/**
 * Every dashboard API route, in one table.
 *
 * Each entry says:
 *   `methods`   HTTP methods the route answers.
 *   `path`      URL path; a `:name` segment becomes a handler parameter.
 *   `handler`   `async (context, req, res, session, params) => void`.
 *   `module`    the dashboard area a restricted member needs (see
 *               `lib/dashboardAccess.js`). Leave it out only with `shared` or
 *               `ownerOnly`, otherwise the access gate rejects the route.
 *   `shared`    every member who may open the server can call it.
 *   `ownerOnly` the handler itself checks that the caller owns the server.
 *   `public`    no session at all (health check, Fable Connect handshake).
 *
 * The file each handler lives in is named after its dashboard area, so a
 * selfhoster looking for a setting can search `src/routes/` for it.
 */
const ROUTES = [
  // Health and the Fable Connect handshake - public on purpose.
  { methods: ['GET'], path: '/api/health', public: true, handler: health.getHealth },
  { methods: ['GET'], path: '/api/connect/identity', public: true, handler: connect.getIdentity },
  { methods: ['POST'], path: '/api/connect/register', public: true, handler: connect.registerInstallation },
  { methods: ['GET'], path: '/api/connect/status', handler: connect.getConnectStatus },

  // A team link only names its server, so it stays readable without a session.
  {
    methods: ['GET'],
    path: '/api/team-link/:token',
    public: true,
    paramPatterns: { token: /^[A-Za-z0-9_-]{16,64}$/ },
    handler: teamLinks.getPublicTeamLink,
  },

  // Session, servers and server metadata.
  { methods: ['GET'], path: '/api/me', handler: meta.getMe },
  { methods: ['GET'], path: '/api/guilds', handler: meta.getGuildList },
  {
    methods: ['GET'],
    path: '/api/guilds/:guildId/overview',
    shared: true,
    handler: meta.getGuildOverview,
  },
  {
    methods: ['GET'],
    path: '/api/guilds/:guildId/channels',
    shared: true,
    handler: meta.getChannels,
  },
  {
    methods: ['GET'],
    path: '/api/guilds/:guildId/roles',
    shared: true,
    handler: meta.getRoles,
  },
  {
    methods: ['GET'],
    path: '/api/guilds/:guildId/emojis',
    shared: true,
    handler: meta.getEmojis,
  },
  {
    methods: ['GET'],
    path: '/api/guilds/:guildId/mentions',
    shared: true,
    handler: meta.getMentions,
  },
  {
    methods: ['GET'],
    path: '/api/guilds/:guildId/mentions/members',
    shared: true,
    handler: meta.getMentionMembers,
  },
  {
    methods: ['GET'],
    path: '/api/guilds/:guildId/members',
    shared: true,
    handler: meta.getMembers,
  },
  {
    methods: ['GET'],
    path: '/api/guilds/:guildId/members/:userId',
    shared: true,
    handler: meta.getMember,
  },
  {
    methods: ['POST'],
    path: '/api/guilds/:guildId/channels',
    module: 'settings',
    handler: meta.createChannel,
  },
  {
    methods: ['GET'],
    path: '/api/guilds/:guildId/categories',
    shared: true,
    handler: meta.getCategories,
  },
  {
    methods: ['POST'],
    path: '/api/guilds/:guildId/categories',
    module: 'team',
    handler: meta.createCategory,
  },

  // Dashboard access and the shareable team link.
  { methods: ['GET'], path: '/api/guilds/:guildId/access', shared: true, handler: access.getAccess },
  { methods: ['POST'], path: '/api/guilds/:guildId/access', shared: true, handler: access.saveAccess },
  {
    methods: ['GET', 'POST', 'PUT', 'DELETE'],
    path: '/api/guilds/:guildId/access/link',
    ownerOnly: true,
    handler: teamLinks.teamLink,
  },
  {
    methods: ['GET', 'POST', 'PUT', 'DELETE'],
    path: '/api/guilds/:guildId/access/channel',
    ownerOnly: true,
    handler: teamLinks.teamChannel,
  },

  // Admin dashboard: the handlers require the bot owner.
  { methods: ['GET'], path: '/api/admin/overview', handler: admin.getAdminOverview },
  { methods: ['GET'], path: '/api/admin/joinable', handler: admin.getJoinableGuilds },
  { methods: ['GET'], path: '/api/admin/owners', handler: admin.getOwners },
  { methods: ['POST'], path: '/api/admin/owners', handler: admin.addOwner },
  {
    methods: ['DELETE'],
    path: '/api/admin/owners/:userId',
    paramPatterns: { userId: /^\d{5,25}$/ },
    handler: admin.removeOwner,
  },
  {
    methods: ['POST'],
    path: '/api/admin/guilds/:guildId/leave',
    paramPatterns: { guildId: /^\d+$/ },
    handler: admin.leaveGuild,
  },

  // Presence and the bot profile.
  { methods: ['POST'], path: '/api/admin/presence', handler: presence.setAdminPresence },
  { methods: ['POST'], path: '/api/admin/profile', handler: presence.setAdminProfile },
  { methods: ['POST'], path: '/api/presence', handler: presence.setPresence },

  // Team directory and monitoring.
  { methods: ['GET'], path: '/api/guilds/:guildId/team', module: 'team', handler: team.getTeam },
  { methods: ['POST'], path: '/api/guilds/:guildId/team', module: 'team', handler: team.saveTeam },
  {
    methods: ['GET'],
    path: '/api/guilds/:guildId/team/members',
    module: 'team',
    handler: team.getTeamMembers,
  },
  {
    methods: ['POST'],
    path: '/api/guilds/:guildId/team/members/:userId',
    module: 'team',
    handler: team.setTeamMember,
  },
  {
    methods: ['POST'],
    path: '/api/guilds/:guildId/team/juniors',
    module: 'team',
    handler: team.setTeamJunior,
  },
  {
    methods: ['GET'],
    path: '/api/guilds/:guildId/monitoring',
    module: 'monitoring',
    handler: monitoring.getMonitoring,
  },
  {
    methods: ['POST'],
    path: '/api/guilds/:guildId/monitoring',
    module: 'monitoring',
    handler: monitoring.saveMonitoring,
  },
  {
    methods: ['GET'],
    path: '/api/guilds/:guildId/monitoring/juniors/:userId/activity',
    module: 'monitoring',
    handler: monitoring.getJuniorActivity,
  },
  {
    methods: ['POST'],
    path: '/api/guilds/:guildId/monitoring/incidents/:incidentId',
    module: 'monitoring',
    handler: monitoring.dismissIncident,
  },

  // Stored messages, drafts, scheduled posts and action messages.
  {
    methods: ['POST'],
    path: '/api/guilds/:guildId/send',
    module: 'messages',
    handler: messages.sendStoredMessage,
  },
  {
    methods: ['PATCH'],
    path: '/api/guilds/:guildId/messages/:messageId',
    module: 'messages',
    handler: messages.editStoredMessage,
  },
  { methods: ['POST'], path: '/api/message-links', handler: messages.createMessageLink },
  { methods: ['GET'], path: '/api/guilds/:guildId/drafts', module: 'messages', handler: messages.listDrafts },
  { methods: ['POST'], path: '/api/guilds/:guildId/drafts', module: 'messages', handler: messages.saveDraft },
  {
    methods: ['DELETE'],
    path: '/api/guilds/:guildId/drafts/:draftId',
    module: 'messages',
    handler: messages.deleteDraft,
  },
  { methods: ['GET'], path: '/api/guilds/:guildId/scheduled', module: 'messages', handler: messages.listScheduled },
  {
    methods: ['POST'],
    path: '/api/guilds/:guildId/scheduled',
    module: 'messages',
    handler: messages.scheduleMessage,
  },
  {
    methods: ['DELETE'],
    path: '/api/guilds/:guildId/scheduled/:scheduledId',
    module: 'messages',
    handler: messages.deleteScheduled,
  },
  {
    methods: ['GET'],
    path: '/api/guilds/:guildId/action-messages',
    shared: true,
    handler: messages.getActionMessages,
  },
  {
    methods: ['POST'],
    path: '/api/guilds/:guildId/action-messages',
    module: 'actions',
    handler: messages.saveActionMessage,
  },
  {
    methods: ['DELETE'],
    path: '/api/guilds/:guildId/action-messages/:templateId',
    module: 'actions',
    handler: messages.deleteActionMessage,
  },

  // Publishing templates and the team channel.
  {
    methods: ['GET'],
    path: '/api/guilds/:guildId/publishing',
    module: 'publishing',
    handler: publishing.getPublishing,
  },
  {
    methods: ['POST'],
    path: '/api/guilds/:guildId/publishing',
    module: 'publishing',
    handler: publishing.savePublishingSettings,
  },
  {
    methods: ['POST'],
    path: '/api/guilds/:guildId/publishing/templates',
    module: 'publishing',
    handler: publishing.savePublishingTemplate,
  },
  {
    methods: ['DELETE'],
    path: '/api/guilds/:guildId/publishing/templates/:templateId',
    module: 'publishing',
    handler: publishing.deletePublishingTemplate,
  },
  {
    methods: ['POST'],
    path: '/api/guilds/:guildId/publishing/templates/:templateId/send',
    module: 'publishing',
    handler: publishing.sendPublishingTemplate,
  },

  // Button actions and the application system.
  { methods: ['GET'], path: '/api/guilds/:guildId/actions', module: 'actions', handler: actions.getActions },
  { methods: ['POST'], path: '/api/guilds/:guildId/actions', module: 'actions', handler: actions.saveAction },
  {
    methods: ['DELETE'],
    path: '/api/guilds/:guildId/actions/:actionId',
    module: 'actions',
    handler: actions.deleteAction,
  },

  // Canvas templates for the banner editor.
  {
    methods: ['GET'],
    path: '/api/guilds/:guildId/canvas-templates',
    module: 'canvas',
    handler: canvas.getCanvasTemplates,
  },
  {
    methods: ['POST'],
    path: '/api/guilds/:guildId/canvas-templates',
    module: 'canvas',
    handler: canvas.saveCanvasTemplate,
  },
  {
    methods: ['POST'],
    path: '/api/guilds/:guildId/canvas-templates/:templateId/duplicate',
    module: 'canvas',
    handler: canvas.duplicateCanvasTemplate,
  },
  {
    methods: ['DELETE'],
    path: '/api/guilds/:guildId/canvas-templates/:templateId',
    module: 'canvas',
    handler: canvas.deleteCanvasTemplate,
  },
  {
    methods: ['GET'],
    path: '/api/guilds/:guildId/applications',
    module: 'applications',
    handler: applications.getApplications,
  },
  {
    methods: ['GET'],
    path: '/api/guilds/:guildId/applications/modals',
    module: 'applications',
    handler: applications.getApplicationModals,
  },
  {
    methods: ['POST'],
    path: '/api/guilds/:guildId/applications/modals',
    module: 'applications',
    handler: applications.saveApplicationModals,
  },
  {
    methods: ['DELETE'],
    path: '/api/guilds/:guildId/applications/modals/:modalId',
    module: 'applications',
    handler: applications.deleteApplicationModal,
  },
  {
    methods: ['POST'],
    path: '/api/guilds/:guildId/applications/rules',
    module: 'applications',
    handler: applications.saveApplicationRule,
  },
  {
    methods: ['DELETE'],
    path: '/api/guilds/:guildId/applications/rules/:ruleId',
    module: 'applications',
    handler: applications.deleteApplicationRule,
  },
  {
    methods: ['POST'],
    path: '/api/guilds/:guildId/applications/:applicationId/:decision',
    module: 'applications',
    paramPatterns: { decision: /^(accept|deny)$/ },
    handler: applications.decideApplication,
  },

  // Join roles, welcome, invites.
  {
    methods: ['GET'],
    path: '/api/guilds/:guildId/join-roles',
    module: 'join-roles',
    handler: joinRoles.getJoinRoles,
  },
  {
    methods: ['POST'],
    path: '/api/guilds/:guildId/join-roles',
    module: 'join-roles',
    handler: joinRoles.saveJoinRoles,
  },
  {
    methods: ['POST'],
    path: '/api/guilds/:guildId/join-roles/recheck',
    module: 'join-roles',
    handler: joinRoles.recheckJoinRoles,
  },
  { methods: ['GET'], path: '/api/guilds/:guildId/welcome', module: 'welcome', handler: welcome.getWelcome },
  { methods: ['POST'], path: '/api/guilds/:guildId/welcome', module: 'welcome', handler: welcome.saveWelcome },
  {
    methods: ['DELETE'],
    path: '/api/guilds/:guildId/welcome',
    module: 'welcome',
    handler: welcome.deleteWelcome,
  },
  { methods: ['GET'], path: '/api/guilds/:guildId/invites', module: 'invites', handler: invites.getInvites },
  { methods: ['POST'], path: '/api/guilds/:guildId/invites', module: 'invites', handler: invites.saveInvites },
  {
    methods: ['DELETE'],
    path: '/api/guilds/:guildId/invites',
    module: 'invites',
    handler: invites.deleteInvites,
  },
  {
    methods: ['GET'],
    path: '/api/guilds/:guildId/invites/leaderboard',
    module: 'invites',
    handler: invites.getInviteLeaderboard,
  },
  {
    methods: ['GET'],
    path: '/api/guilds/:guildId/invites/stats',
    module: 'invites',
    handler: invites.getInviteStats,
  },
  {
    methods: ['DELETE'],
    path: '/api/guilds/:guildId/invites/stats',
    module: 'invites',
    handler: invites.clearInviteStats,
  },

  // Security, role menus, voice hubs, slow mode.
  { methods: ['GET'], path: '/api/guilds/:guildId/security', module: 'security', handler: security.getSecurity },
  { methods: ['POST'], path: '/api/guilds/:guildId/security', module: 'security', handler: security.saveSecurity },
  {
    methods: ['GET'],
    path: '/api/guilds/:guildId/role-menus',
    shared: true,
    handler: roleSelection.getRoleMenus,
  },
  {
    methods: ['POST'],
    path: '/api/guilds/:guildId/role-menus',
    module: 'role-selection',
    handler: roleSelection.saveRoleMenu,
  },
  {
    methods: ['DELETE'],
    path: '/api/guilds/:guildId/role-menus/:menuId',
    module: 'role-selection',
    handler: roleSelection.deleteRoleMenu,
  },
  {
    methods: ['GET'],
    path: '/api/guilds/:guildId/voice-channels',
    module: 'voice-channels',
    handler: voiceChannels.getVoiceChannels,
  },
  {
    methods: ['POST'],
    path: '/api/guilds/:guildId/voice-channels',
    module: 'voice-channels',
    handler: voiceChannels.saveVoiceChannels,
  },
  {
    methods: ['GET'],
    path: '/api/guilds/:guildId/dynamic-slow-mode',
    module: 'dynamic-slow-mode',
    handler: dynamicSlowMode.getSlowMode,
  },
  {
    methods: ['POST'],
    path: '/api/guilds/:guildId/dynamic-slow-mode',
    module: 'dynamic-slow-mode',
    handler: dynamicSlowMode.saveSlowMode,
  },
  {
    methods: ['GET'],
    path: '/api/guilds/:guildId/auto-delete',
    module: 'auto-delete',
    handler: autoDelete.getAutoDelete,
  },
  {
    methods: ['POST'],
    path: '/api/guilds/:guildId/auto-delete',
    module: 'auto-delete',
    handler: autoDelete.saveAutoDelete,
  },
  {
    methods: ['GET'],
    path: '/api/guilds/:guildId/sticky-messages',
    module: 'sticky-messages',
    handler: stickyMessages.getStickyMessages,
  },
  {
    methods: ['POST'],
    path: '/api/guilds/:guildId/sticky-messages',
    module: 'sticky-messages',
    handler: stickyMessages.saveStickyMessages,
  },

  // Moderation and the server settings.
  {
    methods: ['GET'],
    path: '/api/guilds/:guildId/moderation',
    module: 'moderation',
    handler: moderation.getModeration,
  },
  {
    methods: ['POST'],
    path: '/api/guilds/:guildId/moderation',
    module: 'moderation',
    handler: moderation.saveModeration,
  },
  {
    methods: ['GET'],
    path: '/api/guilds/:guildId/moderation/warnings',
    module: 'moderation',
    handler: moderation.getModerationWarnings,
  },
  {
    methods: ['DELETE'],
    path: '/api/guilds/:guildId/moderation/warnings',
    module: 'moderation',
    handler: moderation.clearModerationWarnings,
  },
  {
    methods: ['GET'],
    path: '/api/guilds/:guildId/moderation/access',
    module: 'moderation',
    handler: moderation.getModerationAccess,
  },
  { methods: ['GET'], path: '/api/guilds/:guildId/settings', module: 'settings', handler: settings.getSettings },
  {
    methods: ['POST'],
    path: '/api/guilds/:guildId/settings',
    module: 'settings',
    handler: settings.saveSettings,
  },
];

/** The table with its path segments pre-split. */
export const ROUTE_TABLE = Object.freeze(ROUTES.map(compileRoute));

/**
 * Answers one `/api/` request: finds the route, resolves the session, applies
 * the access gate and calls the handler.
 */
export async function handleRequest(req, res, context) {
  const url = new URL(req.url, 'http://localhost');
  const found = matchRoute(ROUTE_TABLE, req.method, url.pathname);
  if (!found) throw new HttpError(404, NOT_FOUND);

  const { route, params, captures } = found;
  const session = route.public ? null : await requireDashboardSession(req, context);
  if (session) assertRouteAccess(session, route, params);

  await route.handler(context, req, res, session, captures);
}
