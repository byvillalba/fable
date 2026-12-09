/**
 * The pending choice of one member in /setup.
 *
 * Discord sends one component interaction at a time and keeps no state, so the
 * panel remembers what the member picked until they press Apply. The memory is
 * small and lives only in the process: a restart simply shows the saved values
 * again.
 */

/** A forgotten panel expires, so the map cannot grow without limit. */
export const SETUP_SESSION_TTL_MS = 30 * 60 * 1000;

/** @type {Map<string, {module: string, values: object, at: number}>} */
const sessions = new Map();

function keyOf(guildId, userId) {
  return `${String(guildId ?? '')}:${String(userId ?? '')}`;
}

function prune(now) {
  for (const [key, entry] of sessions) {
    if (now - entry.at > SETUP_SESSION_TTL_MS) sessions.delete(key);
  }
}

/** The open module and its picks, or null. */
export function readSetupState(guildId, userId, now = Date.now()) {
  prune(now);
  const entry = sessions.get(keyOf(guildId, userId));
  return entry ? { module: entry.module, values: { ...entry.values } } : null;
}

/** Saves the open module and its picks. */
export function writeSetupState(guildId, userId, state, now = Date.now()) {
  sessions.set(keyOf(guildId, userId), {
    module: String(state?.module ?? ''),
    values: { ...(state?.values ?? {}) },
    at: now,
  });
}

/** Forgets the open panel. */
export function clearSetupState(guildId, userId) {
  sessions.delete(keyOf(guildId, userId));
}

/** Empties the map; the tests call this between cases. */
export function resetSetupSessions() {
  sessions.clear();
}
