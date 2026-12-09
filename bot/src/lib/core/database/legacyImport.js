/**
 * The one-time import of the JSON files Fable used before SQLite. It runs
 * once per database and is a no-op afterwards (the meta marker).
 */
import path from 'node:path';
import { readJson } from '../jsonFile.js';

function insertAction(db, action) {
  if (!action || typeof action !== 'object' || !action.id || !action.name) return 0;
  const result = db
    .prepare(
      `INSERT INTO actions (
        id, guild_id, name, type, url, channel_id, mode, message_id, roles_json, message_json, position
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (id) DO NOTHING`,
    )
    .run(
      String(action.id),
      String(action.guildId ?? ''),
      String(action.name),
      String(action.type ?? 'message'),
      String(action.url ?? ''),
      String(action.channelId ?? ''),
      String(action.mode ?? ''),
      String(action.messageId ?? ''),
      JSON.stringify(Array.isArray(action.roles) ? action.roles.map(String) : []),
      JSON.stringify(action.message ?? null),
      Number.isInteger(action.position) ? action.position : 0,
    );
  return Number(result.changes ?? 0);
}

function insertDraft(db, draft, position) {
  if (!draft || typeof draft !== 'object' || !draft.id || !draft.part) return 0;
  const createdAt = typeof draft.createdAt === 'string' ? draft.createdAt : new Date().toISOString();
  const result = db
    .prepare(
      `INSERT INTO message_drafts (
        id, guild_id, channel_id, name, part_json, created_at, updated_at, position
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (id) DO NOTHING`,
    )
    .run(
      String(draft.id),
      String(draft.guildId ?? ''),
      String(draft.channelId ?? ''),
      String(draft.name ?? 'Untitled draft'),
      JSON.stringify(draft.part),
      createdAt,
      typeof draft.updatedAt === 'string' ? draft.updatedAt : createdAt,
      position,
    );
  return Number(result.changes ?? 0);
}

function insertScheduled(db, item) {
  if (!item || typeof item !== 'object' || !item.id) return 0;
  if (!Array.isArray(item.parts) || !item.parts.length) return 0;
  if (typeof item.sendAt !== 'string' || Number.isNaN(Date.parse(item.sendAt))) return 0;
  const result = db
    .prepare(
      `INSERT INTO scheduled_messages (
        id, guild_id, channel_id, parts_json, send_at, created_at, attempts, last_error
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (id) DO NOTHING`,
    )
    .run(
      String(item.id),
      String(item.guildId ?? ''),
      String(item.channelId ?? ''),
      JSON.stringify(item.parts),
      item.sendAt,
      typeof item.createdAt === 'string' ? item.createdAt : new Date().toISOString(),
      Number.isInteger(item.attempts) && item.attempts > 0 ? item.attempts : 0,
      String(item.lastError ?? '').slice(0, 300),
    );
  return Number(result.changes ?? 0);
}

/**
 * Imports the JSON files of older Fable versions exactly once. The files stay on
 * disk as a backup; after the marker is set they are no longer read or written.
 */
export async function migrateLegacyJson(db, dataDir) {
  const marker = db.prepare("SELECT value FROM meta WHERE key = 'legacy_json_imported'").get();
  if (marker) return;

  let imported = 0;

  for (const [key, file] of [
    ['presence', 'presence.json'],
    ['welcome', 'welcome.json'],
    ['settings', 'settings.json'],
    ['invites', 'invites.json'],
  ]) {
    const data = await readJson(path.join(dataDir, file), null);
    if (!data || typeof data !== 'object') continue;
    db.prepare(
      'INSERT INTO app_state (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value',
    ).run(key, JSON.stringify(data));
    imported += 1;
  }

  const actions = await readJson(path.join(dataDir, 'actions.json'), null);
  if (Array.isArray(actions?.actions)) {
    actions.actions.forEach((action, index) => {
      imported += insertAction(db, { ...action, position: index });
    });
  }

  const messages = await readJson(path.join(dataDir, 'messages.json'), null);
  if (messages && typeof messages === 'object') {
    if (Array.isArray(messages.drafts)) {
      messages.drafts.forEach((draft, index) => {
        imported += insertDraft(db, draft, index);
      });
    }
    if (Array.isArray(messages.scheduled)) {
      for (const item of messages.scheduled) {
        imported += insertScheduled(db, item);
      }
    }
  }

  const retention = await readJson(path.join(dataDir, 'guild-retention.json'), null);
  if (retention && typeof retention === 'object') {
    const statement = db.prepare(
      'INSERT INTO guild_retention (guild_id, left_at) VALUES (?, ?) ON CONFLICT (guild_id) DO NOTHING',
    );
    for (const [guildId, entry] of Object.entries(retention)) {
      const leftAt = Date.parse(entry?.leftAt ?? '');
      if (!/^\d{5,25}$/.test(guildId) || !Number.isFinite(leftAt)) continue;
      statement.run(guildId, leftAt);
      imported += 1;
    }
  }

  db.prepare(
    "INSERT INTO meta (key, value) VALUES ('legacy_json_imported', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
  ).run(String(Date.now()));

  if (imported > 0) {
    console.log(`[database] Imported ${imported} legacy JSON record(s) into SQLite.`);
  }
}

/** Runs a set of writes as one transaction, so a crash cannot leave half a save. */
