import { AuditLogEvent } from 'discord.js';

/** The rolling window used by every monitoring limit. */
export const MONITORING_WINDOW_MINUTES = 15;

export const MONITORING_WINDOW_MS = MONITORING_WINDOW_MINUTES * 60 * 1000;

/**
 * The action groups Fable monitors for junior team members. A limit of 0 means
 * the first action in the window is reviewed. Servers can override every
 * default in the dashboard.
 */
export const MONITORED_ACTIONS = Object.freeze({
  ban: { label: 'Bans', defaultLimit: 2 },
  kick: { label: 'Kicks', defaultLimit: 5 },
  messageDelete: { label: 'Deleted messages', defaultLimit: 10 },
  timeout: { label: 'Timeouts', defaultLimit: 5 },
  channelDelete: { label: 'Channels deleted', defaultLimit: 0 },
  categoryDelete: { label: 'Categories deleted', defaultLimit: 0 },
  roleChange: { label: 'Role changes', defaultLimit: 0 },
  critical: { label: 'Critical server changes', defaultLimit: 0 },
});

export const MAX_MONITORING_LIMIT = 1000;

/** The automatic action Fable can apply after one more monitored action. */
export const ESCALATION_ACTIONS = Object.freeze({
  none: { label: 'No action' },
  remove_role: { label: 'Remove all team roles' },
  kick: { label: 'Kick' },
  ban: { label: 'Ban' },
});

export const DEFAULT_ESCALATION_ACTION = 'none';

/** Recent actions shown when a dashboard user opens a junior's activity. */
export const MAX_JUNIOR_ACTIVITY = 20;

export const DEFAULT_MONITORING_LIMITS = Object.freeze(
  Object.fromEntries(
    Object.entries(MONITORED_ACTIONS).map(([action, meta]) => [action, meta.defaultLimit]),
  ),
);

export const CRITICAL_AUDIT_EVENTS = new Set([
  AuditLogEvent.GuildUpdate,
  AuditLogEvent.ChannelOverwriteCreate,
  AuditLogEvent.ChannelOverwriteUpdate,
  AuditLogEvent.ChannelOverwriteDelete,
  AuditLogEvent.MemberPrune,
  AuditLogEvent.BotAdd,
  AuditLogEvent.WebhookCreate,
  AuditLogEvent.WebhookUpdate,
  AuditLogEvent.WebhookDelete,
  AuditLogEvent.IntegrationCreate,
  AuditLogEvent.IntegrationUpdate,
  AuditLogEvent.IntegrationDelete,
  AuditLogEvent.EmojiDelete,
  AuditLogEvent.StickerDelete,
  AuditLogEvent.ThreadDelete,
  AuditLogEvent.SoundboardSoundDelete,
  AuditLogEvent.AutoModerationRuleCreate,
  AuditLogEvent.AutoModerationRuleUpdate,
  AuditLogEvent.AutoModerationRuleDelete,
  AuditLogEvent.ApplicationCommandPermissionUpdate,
]);

export const ROLE_AUDIT_EVENTS = new Set([
  AuditLogEvent.RoleCreate,
  AuditLogEvent.RoleUpdate,
  AuditLogEvent.RoleDelete,
  AuditLogEvent.RolePositionUpdate,
  AuditLogEvent.MemberRoleUpdate,
]);

export const TEAM_REVIEW_PREFIX = 'teamreview';
