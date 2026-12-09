import { cleanId, coerceText } from '../shared/text.js';
import { normalizeEscalationAction, targetName } from './normalize.js';
import { classifyAuditEntry } from './classify.js';
import { incidentPayload, reviewButtons } from './review.js';
import { MONITORED_ACTIONS, MONITORING_WINDOW_MINUTES, MONITORING_WINDOW_MS } from './constants.js';
import {
  bannedFromTheServer,
  botsCannotBeEscalatedWithAMember,
  discordRejectedTheAction,
  fableCannotBanThatMember,
  fableCannotKickThatMember,
  incidentNotFound,
  kickedFromTheServer,
  memberIsNoLongerInTheServer,
  memberNoLongerHadATeamRole,
  noResultRecorded,
  noTeamRolesAreConfigured,
  removedTheTeamRole,
  serverOwnerCannotBeEscalatedAutomatically,
  unknownEscalationAction,
} from './messages.js';

export class MonitoringActions {
  async evaluateAction(guild, junior, action, limit) {
    const since = new Date(Date.now() - MONITORING_WINDOW_MS).toISOString();
    const events = this.eventsSince(guild.id, junior.userId, action, since);
    const count = events.reduce((sum, event) => sum + event.count, 0);
    if (count < limit) return null;

    const existing = this.findIncidentInWindow(guild.id, junior.userId, action, since);
    if (!existing) {
      const incident = this.createIncident({
        guildId: guild.id,
        userId: junior.userId,
        roleId: junior.roleId,
        action,
        count,
        windowStart: since,
        windowEnd: new Date().toISOString(),
        details: events,
      });
      return this.postIncident(guild, incident, { ...MONITORED_ACTIONS[action], limit });
    }

    if (existing.status === 'dismissed' || existing.escalatedAt) return null;
    if (count <= existing.count) return null;
    return this.escalateIncident(guild, existing, count);
  }

  /** Claims and applies the configured action exactly once for an incident. */
  async escalateIncident(guild, incident, count) {
    const config = this.getConfig(guild.id);
    const action = normalizeEscalationAction(config.escalationAction);
    if (action === 'none') return null;

    const now = new Date().toISOString();
    const claim = this.db
      .prepare(
        `UPDATE guild_team_incidents
         SET escalated_at = ?, escalation_action = ?, escalation_result = 'Pending'
         WHERE guild_id = ? AND id = ? AND escalated_at IS NULL`,
      )
      .run(now, action, cleanId(guild.id), Number(incident.id));
    if (!Number(claim.changes ?? 0)) return null;

    let result;
    try {
      result = await this.applyEscalation(guild, incident, action, count);
    } catch (error) {
      result = { ok: false, message: error.message };
    }
    const outcome = result.ok ? result.message : `Failed: ${result.message}`;
    this.db
      .prepare(
        `UPDATE guild_team_incidents SET escalation_result = ?
         WHERE guild_id = ? AND id = ?`,
      )
      .run(coerceText(outcome, 300) || noResultRecorded, cleanId(guild.id), Number(incident.id));

    const updated = this.getIncident(guild.id, incident.id);
    await this.updateIncidentMessage(guild, updated);
    return updated;
  }

  /** Runs one escalation action with the same safety checks as moderation. */
  async applyEscalation(guild, incident, action, count) {
    const meta = MONITORED_ACTIONS[incident.action];
    const reason =
      `Automatic team monitoring escalation: ${meta?.label ?? incident.action} ` +
      `limit exceeded (${count} in ${MONITORING_WINDOW_MINUTES} minutes).`;
    const member =
      guild.members?.cache?.get?.(incident.userId) ??
      (await guild.members?.fetch?.(incident.userId).catch(() => null));

    if (!member) {
      return { ok: false, message: memberIsNoLongerInTheServer };
    }
    if (member.id === guild.ownerId) {
      return { ok: false, message: serverOwnerCannotBeEscalatedAutomatically };
    }
    if (member.user?.bot) {
      return { ok: false, message: botsCannotBeEscalatedWithAMember };
    }

    try {
      if (action === 'remove_role') {
        // The Team settings list every team role. Remove all of them from the
        // member, not just the category role recorded in the warning.
        const configured = (this.team?.get(guild.id)?.roleIds ?? [])
          .map(cleanId)
          .filter(Boolean);
        const candidates = configured.length
          ? configured
          : [cleanId(incident.roleId)].filter(Boolean);
        if (!candidates.length) {
          return { ok: false, message: noTeamRolesAreConfigured };
        }
        const present = candidates.filter((roleId) => member.roles?.cache?.has?.(roleId));
        if (!present.length) {
          return { ok: true, message: memberNoLongerHadATeamRole };
        }
        await member.roles.remove(present, reason);
        return {
          ok: true,
          message:
            present.length === 1
              ? removedTheTeamRole
              : `Removed ${present.length} team roles.`,
        };
      }
      if (action === 'kick') {
        if (!member.kickable) {
          return { ok: false, message: fableCannotKickThatMember };
        }
        await member.kick(reason);
        this.moderation?.recordAction?.(guild.id, 'kick');
        return { ok: true, message: kickedFromTheServer };
      }
      if (action === 'ban') {
        if (!member.bannable) {
          return { ok: false, message: fableCannotBanThatMember };
        }
        await member.ban({ reason });
        this.moderation?.recordAction?.(guild.id, 'ban');
        return { ok: true, message: bannedFromTheServer };
      }
    } catch (error) {
      return { ok: false, message: error.message || discordRejectedTheAction };
    }
    return { ok: false, message: unknownEscalationAction };
  }
  async handleAuditEntry(entry, guild) {
    if (!entry?.executorId || !guild) return null;
    const classified = classifyAuditEntry(entry);
    if (!classified) return null;
    const config = this.getConfig(guild.id);
    if (!config.enabled) return null;
    const junior = this.getJunior(guild.id, entry.executorId);
    if (!junior) return null;

    const event = this.recordEvent({
      guildId: guild.id,
      userId: entry.executorId,
      ...classified,
      auditEntryId: entry.id,
    });
    if (!event) return null;
    return this.evaluateAction(
      guild,
      junior,
      classified.action,
      config.limits[classified.action],
    );
  }

  /**
   * Fable's slash commands are executed by the bot, so Discord records Fable as
   * the audit-log executor. The command handler reports those actions directly
   * with the human moderator's id.
   */
  async recordFableAction({
    guild,
    actorId,
    action,
    targetId = '',
    targetName = '',
    channelId = '',
    auditEntryId = '',
  }) {
    if (!guild || !actorId) return null;
    const config = this.getConfig(guild.id);
    if (!config.enabled) return null;
    const meta = MONITORED_ACTIONS[action];
    if (!meta) return null;
    const junior = this.getJunior(guild.id, actorId);
    if (!junior) return null;

    const event = this.recordEvent({
      guildId: guild.id,
      userId: actorId,
      action,
      count: 1,
      targetId,
      targetName,
      channelId,
      auditEntryId,
    });
    if (!event) return null;
    return this.evaluateAction(guild, junior, action, config.limits[action]);
  }

  /**
   * Called after an application was accepted. It only creates a junior status
   * when monitoring is enabled and the server opted into automatic assignment.
   */
  async assignFromApplication({ guild, userId, roleId }) {
    if (!guild) return null;
    const config = this.getConfig(guild.id);
    if (!config.enabled || !config.autoJuniorOnAccept) return null;
    if (!guild.roles?.cache?.get(roleId)) return null;
    const junior = await this.setJunior({ guildId: guild.id, userId, roleId });
    // Keep the team directory in sync: a junior shown there is the same status.
    await this.team
      ?.setMember({
        guildId: guild.id,
        userId,
        tier: 'junior',
        setBy: 'auto',
        roleId,
        tierSince: junior.createdAt,
        teamSince: junior.createdAt,
      })
      .catch(() => {});
    return junior;
  }
  async postIncident(guild, incident, meta) {
    const config = this.getConfig(guild.id);
    if (!config.reviewChannelId || !this.client?.channels?.fetch) return incident;
    const channel = await this.client.channels
      .fetch(config.reviewChannelId)
      .catch(() => null);
    if (!channel || typeof channel.send !== 'function') return incident;

    try {
      const message = await channel.send({
        ...incidentPayload(guild, incident, meta, config.escalationAction, {
          rows: [reviewButtons(incident.id)],
        }),
        allowedMentions: { parse: [] },
      });
      if (message?.id) {
        this.setIncidentMessage(guild.id, incident.id, channel.id, message.id);
        if (typeof message.pin === 'function') {
          await message
            .pin('Junior review limit warning')
            .catch((error) => {
              console.warn(
                `[team-monitoring] Could not pin incident #${incident.id}:`,
                error.message,
              );
            });
        }
      }
    } catch (error) {
      console.warn(
        `[team-monitoring] Could not post incident #${incident.id} in ${guild.name}:`,
        error.message,
      );
    }
    return this.getIncident(guild.id, incident.id);
  }

  /** Updates the pinned warning after an escalation or a review. */
  async updateIncidentMessage(guild, incident) {
    if (!incident?.channelId || !incident?.messageId || !this.client?.channels?.fetch) {
      return incident;
    }
    const config = this.getConfig(guild.id);
    const meta = {
      ...MONITORED_ACTIONS[incident.action],
      limit: config.limits[incident.action],
    };
    try {
      const channel = await this.client.channels.fetch(incident.channelId);
      const message = await channel?.messages?.fetch?.(incident.messageId);
      if (!message) return incident;
      const closed = incident.status === 'reviewed' || incident.status === 'dismissed';
      const footer = closed
        ? `${incident.status === 'reviewed' ? 'Reviewed' : 'Dismissed'} by ${
            incident.reviewedBy ? `<@${incident.reviewedBy}>` : 'a reviewer'
          } · Incident #${incident.id}`
        : undefined;
      await message.edit(
        incidentPayload(guild, incident, meta, config.escalationAction, {
          footer,
          rows: closed ? [] : [reviewButtons(incident.id)],
        }),
      );
    } catch (error) {
      console.warn(
        `[team-monitoring] Could not update incident #${incident.id} in Discord:`,
        error.message,
      );
    }
    return incident;
  }
  async reviewIncident({
    guild,
    incidentId,
    status,
    reviewerId,
    reviewerName,
  }) {
    const incident = this.getIncident(guild.id, incidentId);
    if (!incident) throw new Error(incidentNotFound);
    if (incident.status !== 'open') return incident;

    const updated = this.setIncidentStatus(guild.id, incidentId, status, reviewerId);
    if (!updated.channelId || !updated.messageId || !this.client?.channels?.fetch) {
      return updated;
    }

    let message = null;
    try {
      const channel = await this.client.channels.fetch(updated.channelId);
      message = await channel?.messages?.fetch(updated.messageId);
      if (message) {
        const config = this.getConfig(guild.id);
        const meta = {
          ...MONITORED_ACTIONS[updated.action],
          limit: config.limits[updated.action],
        };
        await message.edit(
          incidentPayload(guild, updated, meta, config.escalationAction, {
            footer: `${status === 'reviewed' ? 'Reviewed' : 'Dismissed'} by ${
              reviewerName || 'a reviewer'
            } · Incident #${incident.id}`,
          }),
        );
      }
    } catch (error) {
      console.warn(
        `[team-monitoring] Could not update incident #${incident.id} in Discord:`,
        error.message,
      );
    }
    if (message && typeof message.unpin === 'function') {
      await message
        .unpin('Junior review warning reviewed')
        .catch((error) => {
          console.warn(
            `[team-monitoring] Could not unpin incident #${incident.id}:`,
            error.message,
          );
        });
    }
    return updated;
  }
}
