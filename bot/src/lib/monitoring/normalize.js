import { coerceText } from '../shared/text.js';
import {
  DEFAULT_ESCALATION_ACTION,
  DEFAULT_MONITORING_LIMITS,
  ESCALATION_ACTIONS,
  MAX_MONITORING_LIMIT,
  MONITORED_ACTIONS,
} from './constants.js';
import { monitoringLimitsMustBeAnObject } from './messages.js';

/** Validates the configured escalation and falls back to no automatic action. */
export function normalizeEscalationAction(value, fallback = DEFAULT_ESCALATION_ACTION) {
  if (value === undefined || value === null || value === '') return fallback;
  const action = String(value).trim();
  // Timeout was retired as an escalation action. Configurations that still
  // store it fall back to no automatic action instead of failing to load.
  if (action === 'timeout') return fallback;
  if (!Object.prototype.hasOwnProperty.call(ESCALATION_ACTIONS, action)) {
    throw new Error(`Unknown escalation action "${action}".`);
  }
  return action;
}

/** Merges stored limits over the defaults and validates every value. */
export function normalizeMonitoringLimits(
  input,
  base = DEFAULT_MONITORING_LIMITS,
) {
  const next = { ...base };
  if (input === undefined || input === null) return next;
  if (typeof input !== 'object' || Array.isArray(input)) {
    throw new Error(monitoringLimitsMustBeAnObject);
  }
  for (const [action, value] of Object.entries(input)) {
    const meta = MONITORED_ACTIONS[action];
    if (!meta) throw new Error(`Unknown monitoring action "${action}".`);
    const limit = Number(value);
    if (!Number.isInteger(limit) || limit < 0 || limit > MAX_MONITORING_LIMIT) {
      throw new Error(
        `The limit for ${meta.label} must be an integer between 0 and ${MAX_MONITORING_LIMIT}.`,
      );
    }
    next[action] = limit;
  }
  return next;
}

export function auditChange(entry, key) {
  return (Array.isArray(entry?.changes) ? entry.changes : []).find(
    (change) => change?.key === key,
  );
}

export function targetName(entry) {
  const target = entry?.target;
  return coerceText(
    target?.name ??
      target?.username ??
      target?.displayName ??
      auditChange(entry, 'name')?.old ??
      auditChange(entry, 'name')?.new ??
      '',
  );
}

export function channelType(entry) {
  const direct = Number(entry?.target?.type);
  if (Number.isFinite(direct)) return direct;
  const change = auditChange(entry, 'type');
  const value = Number(change?.old ?? change?.new);
  return Number.isFinite(value) ? value : null;
}
