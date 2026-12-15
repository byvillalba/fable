import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { closeDatabase, openDatabase } from '../src/lib/core/database.js';
import { ActionStore } from '../src/lib/actions/index.js';

const GUILD_A = '111111111111111111';
const GUILD_B = '333333333333333333';

async function withDatabase(run) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'fable-actions-'));
  const db = await openDatabase(dir);
  try {
    await run(db);
  } finally {
    closeDatabase(db);
    await rm(dir, { recursive: true, force: true });
  }
}

test('an action can reference a stored action message', async () => {
  await withDatabase(async (db) => {
    const store = new ActionStore(db);
    await store.load();

    const action = await store.create(GUILD_A, {
      name: 'Show rules',
      type: 'message',
      messageId: 'template-1',
    });

    assert.equal(action.messageId, 'template-1');
    assert.equal(action.message, null);
    assert.deepEqual(
      store.list(GUILD_B).map((entry) => entry.id),
      [],
    );

    const reopened = new ActionStore(db);
    await reopened.load();
    assert.equal(reopened.get(action.id)?.messageId, 'template-1');
    assert.equal(reopened.get(action.id)?.message, null);
  });
});

test('an edit action keeps the message it replaces with', async () => {
  await withDatabase(async (db) => {
    const store = new ActionStore(db);
    await store.load();

    const action = await store.create(GUILD_A, {
      name: 'Switch to the rules',
      type: 'edit',
      messageId: 'template-2',
    });

    assert.equal(action.type, 'edit');
    assert.equal(action.messageId, 'template-2');
    assert.equal(action.channelId, '');
  });
});

test('adds the message_id column to an existing actions table', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'fable-actions-'));
  const file = path.join(dir, 'fable.sqlite');

  const legacy = new DatabaseSync(file);
  legacy.exec(
    'CREATE TABLE actions (' +
      "id TEXT PRIMARY KEY, guild_id TEXT NOT NULL DEFAULT '', name TEXT NOT NULL, " +
      "type TEXT NOT NULL, url TEXT NOT NULL DEFAULT '', channel_id TEXT NOT NULL DEFAULT '', " +
      "mode TEXT NOT NULL DEFAULT '', roles_json TEXT NOT NULL DEFAULT '[]', " +
      "message_json TEXT NOT NULL DEFAULT 'null', position INTEGER NOT NULL DEFAULT 0)",
  );
  legacy
    .prepare(
      'INSERT INTO actions (id, guild_id, name, type, message_json, position) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .run('legacy-action', GUILD_A, 'Legacy action', 'message', JSON.stringify({
      content: 'Hello',
      embed: null,
    }), 0);
  legacy.close();

  const db = await openDatabase(dir);
  try {
    const columns = db
      .prepare('PRAGMA table_info(actions)')
      .all()
      .map((column) => column.name);
    assert.ok(columns.includes('message_id'));

    const store = new ActionStore(db);
    await store.load();
    assert.equal(store.get('legacy-action')?.messageId, '');
    assert.equal(store.get('legacy-action')?.message?.content, 'Hello');
  } finally {
    closeDatabase(db);
    await rm(dir, { recursive: true, force: true });
  }
});
