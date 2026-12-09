/**
 * Opens data/fable.sqlite: schema, column migrations and the legacy import.
 *
 * Every store receives this handle; none opens its own database.
 */

import { chmod, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { migrateLegacyJson } from './database/legacyImport.js';
import { SCHEMA, migrateColumns } from './database/schema.js';

export const DATABASE_FILE = 'fable.sqlite';

/**
 * Opens data/fable.sqlite, creates the schema, applies column migrations and
 * imports the legacy JSON files on first start. Every store receives this
 * handle, so the schema lives in `database/schema.js` and the old import in
 * `database/legacyImport.js`.
 */
export async function openDatabase(dataDir) {
  await mkdir(dataDir, { recursive: true });
  const file = path.join(dataDir, DATABASE_FILE);
  const db = new DatabaseSync(file);

  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec('PRAGMA synchronous = NORMAL;');
  db.exec(SCHEMA);
  migrateColumns(db);

  await chmod(file, 0o600).catch(() => {
    // Windows does not use POSIX permissions; the data directory stays private.
  });

  await migrateLegacyJson(db, dataDir);
  return db;
}

export function transaction(db, work) {
  db.exec('BEGIN');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

/** Reads one stored singleton (presence, welcome, settings, invites). */
function storedJson(db, key) {
  const row = db.prepare('SELECT value FROM app_state WHERE key = ?').get(key);
  if (!row || typeof row.value !== 'string') return null;
  try {
    return JSON.parse(row.value);
  } catch {
    return null;
  }
}

export function readAppState(db, key) {
  return storedJson(db, key);
}

/** Writes one stored singleton. */
export function writeAppState(db, key, value) {
  db.prepare(
    'INSERT INTO app_state (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value',
  ).run(key, JSON.stringify(value));
}

export function closeDatabase(db) {
  try {
    db.close();
  } catch {
    // The process is already shutting down.
  }
}
