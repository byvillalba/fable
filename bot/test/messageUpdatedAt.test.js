import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { closeDatabase, openDatabase } from '../src/lib/core/database.js';
import { InviteStore } from '../src/lib/invites/index.js';
import { WelcomeStore } from '../src/lib/welcome/index.js';

const GUILD = '111111111111111111';

async function withDatabase(run) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'fable-message-updated-'));
  const db = await openDatabase(dir);
  try {
    await run(db);
  } finally {
    closeDatabase(db);
    await rm(dir, { recursive: true, force: true });
  }
}

/** Keeps two saved timestamps in different milliseconds. */
const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

test('the welcome message stores when it was last updated', async () => {
  await withDatabase(async (db) => {
    const store = await new WelcomeStore(db).load();
    assert.equal(store.get(GUILD).updatedAt, null);

    const saved = await store.update(GUILD, {
      mode: 'embed',
      message: 'Hi {user}',
      embed: null,
    });
    assert.ok(saved.updatedAt);
    assert.ok(!Number.isNaN(Date.parse(saved.updatedAt)));

    await tick();
    // Switching the module on or off does not change the message itself.
    await store.update(GUILD, { enabled: false });
    assert.equal(store.get(GUILD).updatedAt, saved.updatedAt);

    await tick();
    await store.update(GUILD, { message: 'Hello {user}' });
    const changed = store.get(GUILD).updatedAt;
    assert.notEqual(changed, saved.updatedAt);

    const reloaded = await new WelcomeStore(db).load();
    assert.equal(reloaded.get(GUILD).updatedAt, changed);

    await store.clear(GUILD);
    assert.equal(store.get(GUILD).updatedAt, null);
  });
});

test('the invite message keeps its update time when only settings change', async () => {
  await withDatabase(async (db) => {
    const store = await new InviteStore(db).load();
    assert.equal(store.get(GUILD).updatedAt, null);

    const saved = await store.update(GUILD, {
      channelId: '222222222222222222',
      mode: 'embed',
      message: 'Welcome {user}',
      embed: null,
    });
    assert.ok(saved.updatedAt);

    await tick();
    const settings = await store.update(GUILD, { retentionDays: 90 });
    assert.equal(settings.updatedAt, saved.updatedAt);

    await tick();
    const message = await store.update(GUILD, { message: 'Hello {user}' });
    assert.notEqual(message.updatedAt, saved.updatedAt);

    const reloaded = await new InviteStore(db).load();
    assert.equal(reloaded.get(GUILD).updatedAt, message.updatedAt);

    await store.clearMessage(GUILD);
    assert.equal(store.get(GUILD).updatedAt, null);
  });
});
