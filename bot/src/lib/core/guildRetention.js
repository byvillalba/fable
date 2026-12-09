/**
 * Retention after Fable leaves a server: the 30-day window and the store.
 *
 * RETENTION_MS is the only place the number lives; the cleanup in bot/jobs.js
 * reads it, and GuildRetentionStore tracks when a server was left.
 */

/** How long server data is kept after the bot leaves a server. */
export const RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

const GUILD_ID = /^\d{5,25}$/;

/**
 * Remembers when the bot left a server. The leave date lives in SQLite, so a
 * restart does not lose it and the dashboard can read it.
 *
 * Settings stay in their normal tables until the retention period is over; this
 * marker only controls the cleanup. A rejoin removes the marker, which is what
 * makes rejoining restore the existing settings.
 */
export class GuildRetentionStore {
  constructor(db) {
    this.db = db;
  }

  async load() {
    return this;
  }

  async save() {
    // Writes happen immediately in markLeft and markJoined.
  }

  /** Records the first time a missing server was seen. */
  async markLeft(guildId) {
    const id = String(guildId ?? '');
    if (!GUILD_ID.test(id)) return false;
    const result = this.db
      .prepare(
        `INSERT INTO guild_retention (guild_id, left_at) VALUES (?, ?)
         ON CONFLICT (guild_id) DO NOTHING`,
      )
      .run(id, Date.now());
    return Boolean(result.changes);
  }

  /** A rejoin cancels the pending cleanup and keeps the saved settings. */
  async markJoined(guildId) {
    const id = String(guildId ?? '');
    const row = this.db
      .prepare('SELECT left_at FROM guild_retention WHERE guild_id = ?')
      .get(id);
    if (!row) return false;
    // Do not hide an overdue marker: its data must still be deleted first.
    if (Date.now() - row.left_at >= RETENTION_MS) return false;
    this.db.prepare('DELETE FROM guild_retention WHERE guild_id = ?').run(id);
    return true;
  }

  /**
   * Reconciles the persisted state with the servers Discord reports after a
   * restart. This also catches a leave that happened while the bot was offline.
   */
  async reconcile(activeGuildIds, knownGuildIds = []) {
    const active = new Set([...activeGuildIds].map(String));
    const known = new Set([...knownGuildIds].map(String).filter((id) => GUILD_ID.test(id)));
    const now = Date.now();

    const markers = new Map(
      this.db
        .prepare('SELECT guild_id, left_at FROM guild_retention')
        .all()
        .map((row) => [row.guild_id, row.left_at]),
    );

    let changed = false;
    const insert = this.db.prepare(
      'INSERT INTO guild_retention (guild_id, left_at) VALUES (?, ?) ON CONFLICT (guild_id) DO NOTHING',
    );

    for (const guildId of known) {
      if (!active.has(guildId) && !markers.has(guildId)) {
        insert.run(guildId, now);
        changed = true;
      }
    }

    for (const guildId of active) {
      const leftAt = markers.get(guildId);
      // Keep an expired marker so a failed cleanup is retried by the next sweep.
      if (leftAt !== undefined && now - leftAt < RETENTION_MS) {
        this.db.prepare('DELETE FROM guild_retention WHERE guild_id = ?').run(guildId);
        changed = true;
      }
    }

    return changed;
  }

  /**
   * Deletes data for markers older than 30 days. A failed deletion keeps the
   * marker so the next daily sweep can retry it.
   */
  async purgeExpired(deleteGuildData, now = Date.now()) {
    const rows = this.db
      .prepare('SELECT guild_id, left_at FROM guild_retention WHERE left_at <= ?')
      .all(now - RETENTION_MS);
    let removed = 0;

    for (const row of rows) {
      try {
        await deleteGuildData(row.guild_id);
        this.db.prepare('DELETE FROM guild_retention WHERE guild_id = ?').run(row.guild_id);
        removed += 1;
        console.log(`[retention] Deleted server data for ${row.guild_id} after 30 days.`);
      } catch (error) {
        console.warn(
          `[retention] Could not delete server data for ${row.guild_id}; retrying tomorrow:`,
          error.message,
        );
      }
    }

    return removed;
  }
}
