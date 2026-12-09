import { normalizeEscalationAction, normalizeMonitoringLimits, targetName } from './normalize.js';
import { DEFAULT_ESCALATION_ACTION, DEFAULT_MONITORING_LIMITS } from './constants.js';

export function mapConfig(row) {
  if (!row) return null;
  let limits = { ...DEFAULT_MONITORING_LIMITS };
  try {
    limits = normalizeMonitoringLimits(JSON.parse(row.limits_json ?? '{}'));
  } catch {
    // Invalid or older data falls back to the current defaults.
  }
  let escalationAction = DEFAULT_ESCALATION_ACTION;
  try {
    escalationAction = normalizeEscalationAction(row.escalation_action);
  } catch {
    // Invalid or older data falls back to no automatic action.
  }
  return {
    guildId: row.guild_id,
    enabled: Boolean(row.enabled),
    reviewChannelId: row.review_channel_id ?? '',
    autoJuniorOnAccept: Boolean(row.auto_junior_on_accept),
    escalationAction,
    limits,
    updatedAt: row.updated_at ?? null,
  };
}

export function mapJunior(row) {
  if (!row) return null;
  return {
    guildId: row.guild_id,
    userId: row.user_id,
    roleId: row.role_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function mapEvent(row) {
  return {
    id: row.id,
    guildId: row.guild_id,
    userId: row.user_id,
    action: row.action,
    count: Number(row.count) || 1,
    targetId: row.target_id ?? '',
    targetName: row.target_name ?? '',
    channelId: row.channel_id ?? '',
    auditEntryId: row.audit_entry_id ?? '',
    createdAt: row.created_at,
  };
}

export function mapIncident(row) {
  if (!row) return null;
  let details = [];
  try {
    details = JSON.parse(row.details_json);
    if (!Array.isArray(details)) details = [];
  } catch {
    // A broken details payload must not hide the incident.
  }
  return {
    id: Number(row.id),
    guildId: row.guild_id,
    userId: row.user_id,
    roleId: row.role_id ?? '',
    action: row.action,
    count: Number(row.count) || 0,
    windowStart: row.window_start,
    windowEnd: row.window_end,
    details,
    status: row.status,
    reviewedBy: row.reviewed_by ?? null,
    reviewedAt: row.reviewed_at ?? null,
    channelId: row.channel_id ?? '',
    messageId: row.message_id ?? '',
    escalatedAt: row.escalated_at ?? null,
    escalationAction: row.escalation_action ?? '',
    escalationResult: row.escalation_result ?? '',
    createdAt: row.created_at,
  };
}

export function incidentKey(guildId, userId) {
  return `${guildId}:${userId}`;
}
