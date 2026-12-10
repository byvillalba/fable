/**
 * Writes content/commands.generated.json for the public website.
 *
 * Run it after adding a command, or use npm run deploy, which does the same.
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeCommandCatalog } from './lib/core/catalog.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const result = await writeCommandCatalog({
  commandsDir: path.join(__dirname, 'commands'),
  contentPath: path.join(__dirname, '../../content/commands.json'),
  outputPath: path.join(__dirname, '../../content/commands.generated.json'),
});

console.log(`Command catalog written: ${result.count} commands.`);

if (result.missing.length) {
  console.warn(`Commands without a description: ${result.missing.join(', ')}`);
}
if (result.stale.length) {
  console.warn(`Descriptions without a command: ${result.stale.join(', ')}`);
}
if (result.missing.length || result.stale.length) process.exitCode = 1;
