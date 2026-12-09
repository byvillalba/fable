/**
 * Config, incidents, juniors and recent activity.
 */

import { memberAvatar } from './team.js';
import {
  DEFAULT_MONITORING_LIMITS,
  ESCALATION_ACTIONS,
  MONITORED_ACTIONS,
  MONITORING_WINDOW_MINUTES,
} from '../lib/monitoring/index.js';
import { PermissionsBitField } from 'discord.js';
import {
  fableCanMonitorNativeDiscordActions,
  fableCanPinLimitWarnings,
  giveFableTheManageMessagesPermission,
  giveFableTheViewAuditLogPermission,
} from './replies.js';

export function monitoringConfigPayload(guild, config) {
  const available = Boolean(
    guild.members?.me?.permissions?.has?.(PermissionsBitField.Flags.ViewAuditLog),
  );
  const canPin = Boolean(
    guild.members?.me?.permissions?.has?.(PermissionsBitField.Flags.ManageMessages),
  );
  const limits = config.limits ?? DEFAULT_MONITORING_LIMITS;
  return {
    guildId: config.guildId,
    enabled: Boolean(config.enabled),
    reviewChannelId: config.reviewChannelId ?? '',
    autoJuniorOnAccept: Boolean(config.autoJuniorOnAccept),
    escalationAction: config.escalationAction ?? 'none',
    escalationActions: Object.entries(ESCALATION_ACTIONS).map(([value, meta]) => ({
      value,
      label: meta.label,
    })),
    windowMinutes: MONITORING_WINDOW_MINUTES,
    limits: Object.entries(MONITORED_ACTIONS).map(([action, meta]) => ({
      action,
      label: meta.label,
      limit: limits[action] ?? meta.defaultLimit,
    })),
    auditLog: {
      available,
      message: available
        ? fableCanMonitorNativeDiscordActions
        : giveFableTheViewAuditLogPermission,
    },
    pinning: {
      available: canPin,
      message: canPin
        ? fableCanPinLimitWarnings
        : giveFableTheManageMessagesPermission,
    },
    updatedAt: config.updatedAt ?? null,
  };
}

export function monitoringIncidentPayload(guild, incident, limits = DEFAULT_MONITORING_LIMITS) {
  const member = guild.members?.cache?.get?.(incident.userId);
  const user = member?.user;
  const role = guild.roles?.cache?.get?.(incident.roleId);
  const meta = MONITORED_ACTIONS[incident.action];
  return {
    ...incident,
    userName: member?.displayName || user?.username || 'Unknown member',
    username: user?.username || '',
    avatarUrl: memberAvatar(member),
    roleName: role?.name || 'Deleted role',
    roleColor: role?.hexColor ?? null,
    actionLabel: meta?.label ?? incident.action,
    limit: limits?.[incident.action] ?? meta?.defaultLimit ?? null,
    escalationLabel: ESCALATION_ACTIONS[incident.escalationAction]?.label ?? '',
  };
}

export function monitoringJuniorsPayload(guild, juniors) {
  return juniors.map((junior) => {
    const member = guild.members?.cache?.get?.(junior.userId);
    const role = guild.roles?.cache?.get?.(junior.roleId);
    return {
      userId: junior.userId,
      name: member?.displayName || member?.user?.username || junior.userId,
      username: member?.user?.username || '',
      avatarUrl: memberAvatar(member),
      roleId: junior.roleId,
      roleName: role?.name || 'Deleted role',
      roleColor: role?.hexColor ?? null,
      createdAt: junior.createdAt,
    };
  });
}

export function monitoringActivityPayload(guild, event) {
  const meta = MONITORED_ACTIONS[event.action];
  const channel = guild.channels?.cache?.get?.(event.channelId);
  return {
    ...event,
    actionLabel: meta?.label ?? event.action,
    channelName: channel?.name ?? '',
  };
}

export function monitoringPayload(context, guild) {
  const config = context.teamMonitoring.getConfig(guild.id);
  return {
    monitoring: monitoringConfigPayload(guild, config),
    incidents: context.teamMonitoring
      .listIncidents(guild.id)
      .map((incident) => monitoringIncidentPayload(guild, incident, config.limits)),
    juniors: monitoringJuniorsPayload(
      guild,
      context.teamMonitoring.listJuniors(guild.id),
    ),
  };
}
