/**
 * The join-role recheck schedule.
 *
 * The jobs timer looks for due servers once a minute; the small overlap makes
 * sure a member skipped by a rule's wait is seen again.
 */

/** The scheduler looks for due servers once a minute. */
export const RECHECK_TICK_MS = 60_000;

/** A small overlap so a member skipped by a rule's wait is seen again next time. */
const RECHECK_OVERLAP_MS = 60_000;

/** After a long outage, older joins are not back-filled forever. */
export const MAX_RECHECK_LOOKBACK_MS = 7 * 24 * 60 * 60 * 1000;

function recheckIntervalMs(state) {
  const minutes = Number(state?.recheck?.intervalMinutes);
  return (Number.isFinite(minutes) && minutes > 0 ? minutes : 5) * 60_000;
}

function lastRecheckMs(state) {
  const last = Date.parse(state?.recheck?.lastRecheckAt ?? '');
  return Number.isFinite(last) ? last : null;
}

/** Whether a server is ready for its next missed-join check. */
export function isJoinRoleRecheckDue(state, now = Date.now()) {
  if (!state?.enabled || !state.recheck?.enabled) return false;
  if (!state.rules?.some((rule) => rule.enabled && rule.roleIds.length)) return false;

  const last = lastRecheckMs(state);
  if (last === null) return true;
  return now - last >= recheckIntervalMs(state);
}

/**
 * How far back a check looks. Normally this is the gap since the last check,
 * so a restart longer than the interval still covers the whole outage.
 */
export function joinRoleRecheckLookbackMs(state, now = Date.now()) {
  const intervalMs = recheckIntervalMs(state);
  const last = lastRecheckMs(state);
  const gap = last === null ? intervalMs : Math.max(intervalMs, now - last);
  return Math.min(MAX_RECHECK_LOOKBACK_MS, gap + RECHECK_OVERLAP_MS);
}

/**
 * The roles a recent member is missing. Only active rules count, their wait
 * must have passed, and a member who has not passed membership screening yet
 * is left for Discord/the regular join flow.
 */
export function missingJoinRoleIds(
  member,
  state,
  now = Date.now(),
  { screeningEnabled = true } = {},
) {
  if (!member || member.user?.bot) return [];
  if (state?.waitForScreening && screeningEnabled && member.pending !== false) return [];

  const joinedAt = Number(member.joinedTimestamp);
  if (!Number.isFinite(joinedAt)) return [];

  const missing = new Set();
  for (const rule of state?.rules ?? []) {
    if (!rule.enabled || !rule.roleIds?.length) continue;
    const waitMs = Math.max(0, Number(rule.waitSeconds) || 0) * 1000;
    if (now - joinedAt < waitMs) continue;
    for (const roleId of rule.roleIds) {
      if (!member.roles?.cache?.has(roleId)) missing.add(roleId);
    }
  }
  return [...missing];
}

/**
 * Picks the recently joined members that still miss at least one role.
 * `members` is a plain iterable, so the caller can pass the fetched collection.
 */
export function recentJoinRoleCandidates(
  members,
  state,
  now = Date.now(),
  { screeningEnabled = true, since } = {},
) {
  const cutoff = since ?? now - joinRoleRecheckLookbackMs(state, now);
  const candidates = [];

  for (const member of members) {
    const joinedAt = Number(member?.joinedTimestamp);
    if (!Number.isFinite(joinedAt) || joinedAt < cutoff) continue;

    const roleIds = missingJoinRoleIds(member, state, now, { screeningEnabled });
    if (roleIds.length) candidates.push({ member, roleIds });
  }

  return candidates;
}
