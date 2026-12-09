import { AuditLogEvent, ChannelType } from 'discord.js';
import { cleanId } from '../shared/text.js';
import { auditChange, channelType, targetName } from './normalize.js';
import { CRITICAL_AUDIT_EVENTS, ROLE_AUDIT_EVENTS } from './constants.js';

/**
 * Maps one Discord audit-log entry to a monitored action. Entries that Fable
 * does not review return null. This function is deliberately independent from
 * the database so it is easy to test.
 */
export function classifyAuditEntry(entry) {
  if (!entry || !Number.isInteger(Number(entry.action))) return null;
  const action = Number(entry.action);
  const targetId = cleanId(entry.targetId);
  const name = targetName(entry);

  if (action === AuditLogEvent.MemberBanAdd) {
    return { action: 'ban', count: 1, targetId, targetName: name, channelId: '' };
  }
  if (action === AuditLogEvent.MemberKick) {
    return { action: 'kick', count: 1, targetId, targetName: name, channelId: '' };
  }
  if (action === AuditLogEvent.MessageDelete) {
    const channelId = cleanId(entry.extra?.channel?.id);
    return {
      action: 'messageDelete',
      count: Math.max(1, Number(entry.extra?.count) || 1),
      targetId,
      targetName: name,
      channelId,
    };
  }
  if (action === AuditLogEvent.MessageBulkDelete) {
    const channelId = cleanId(entry.targetId ?? entry.target?.id);
    return {
      action: 'messageDelete',
      count: Math.max(1, Number(entry.extra?.count) || 1),
      targetId: channelId,
      targetName: name,
      channelId,
    };
  }
  if (action === AuditLogEvent.MemberUpdate) {
    const timeout = auditChange(entry, 'communication_disabled_until');
    if (timeout?.new) {
      return { action: 'timeout', count: 1, targetId, targetName: name, channelId: '' };
    }
    return null;
  }
  if (action === AuditLogEvent.ChannelDelete) {
    const category = channelType(entry) === ChannelType.GuildCategory;
    return {
      action: category ? 'categoryDelete' : 'channelDelete',
      count: 1,
      targetId,
      targetName: name,
      channelId: '',
    };
  }
  if (ROLE_AUDIT_EVENTS.has(action)) {
    return {
      action: 'roleChange',
      count: 1,
      targetId,
      targetName: name,
      channelId: '',
    };
  }
  if (CRITICAL_AUDIT_EVENTS.has(action)) {
    return {
      action: 'critical',
      count: action === AuditLogEvent.MemberPrune
        ? Math.max(1, Number(entry.extra?.removed) || 1)
        : 1,
      targetId,
      targetName: name,
      channelId: '',
    };
  }
  return null;
}
