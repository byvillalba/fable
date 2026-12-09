import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { COLORS, TONES, toneColor } from '../src/lib/shared/colors.js';

/**
 * Every answer Fable sends is a private Components V2 container with an accent
 * colour. These checks keep a new reply from falling back to plain text.
 *
 * The allowlist holds the files that send messages a server admin wrote in the
 * dashboard. Those keep the content and the colour the admin picked.
 */
const ADMIN_CONTENT_FILES = new Set([
  'bot/components.js',
  'bot/events/guildMemberAdd.js',
  'bot/welcomeMessage.js',
  'messages/compose.js',
]);

const srcDir = fileURLToPath(new URL('../src/', import.meta.url));

async function walk(dir, out = []) {
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) await walk(full, out);
    else if (entry.name.endsWith('.js')) out.push(full);
  }
  return out;
}

const relative = (file) => path.relative(srcDir, file).split(path.sep).join('/');

test('every reply is a container, never an embed or plain text', async () => {
  const problems = [];
  for (const file of await walk(srcDir)) {
    const rel = relative(file);
    const source = await readFile(file, 'utf8');

    if (source.includes('embeds:')) problems.push(`${rel}: sends an embed`);

    if (ADMIN_CONTENT_FILES.has(rel)) continue;
    if (/\b(reply|editReply|followUp)\(\s*['"`]/.test(source)) {
      problems.push(`${rel}: plain text reply`);
    }
    if (/\b(reply|editReply|followUp)\(\s*\{\s*content:/.test(source)) {
      problems.push(`${rel}: reply with plain content`);
    }
  }
  assert.deepEqual(problems, []);
});

test('the palette has one tone for every case', () => {
  assert.deepEqual(TONES, ['default', 'info', 'warning', 'success', 'error']);
  for (const tone of TONES) {
    assert.equal(typeof COLORS[tone], 'number');
  }
  assert.equal(toneColor('error'), COLORS.error);
  assert.equal(toneColor('unknown'), COLORS.default);
});
