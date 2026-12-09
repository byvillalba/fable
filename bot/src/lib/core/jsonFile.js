/**
 * Reads the JSON files of older Fable versions.
 *
 * Only the one-time import in core/database/legacyImport.js uses it.
 */

import { readFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * Reads a JSON file from older Fable versions. Only used by the one-time
 * migration into SQLite; the bot itself no longer reads these files.
 */
export async function readJson(file, fallback) {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') {
      console.warn(`[database] Could not read ${path.basename(file)}:`, error.message);
    }
    return fallback;
  }
}
