import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { assistantDb, closeConnection, initializeDatabase, sessionsDb } from '@/modules/database/index.js';

async function withIsolatedDatabase(runTest: () => void | Promise<void>): Promise<void> {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const tempDirectory = await mkdtemp(path.join(tmpdir(), 'assistant-db-'));

  closeConnection();
  process.env.DATABASE_PATH = path.join(tempDirectory, 'auth.db');
  await initializeDatabase();

  try {
    sessionsDb.createAppSession('s1', 'claude', tempDirectory, 'First session');
    sessionsDb.createAppSession('s2', 'claude', tempDirectory, 'Second session');
    await runTest();
  } finally {
    closeConnection();
    if (previousDatabasePath === undefined) {
      delete process.env.DATABASE_PATH;
    } else {
      process.env.DATABASE_PATH = previousDatabasePath;
    }
    await rm(tempDirectory, { recursive: true, force: true });
  }
}

test('a session keeps one row, and finishing again makes it unseen', { concurrency: false }, async () => {
  await withIsolatedDatabase(() => {
    assistantDb.recordFinished({ sessionId: 's1', outcome: 'completed', finishedAt: 1 });
    assistantDb.setSummary({ sessionId: 's1', finishedAt: 1, summary: 'Xong.', outcome: 'completed' });
    assert.deepEqual(assistantDb.listUnseen(), [
      { sessionId: 's1', outcome: 'completed', summary: 'Xong.', finishedAt: 1 },
    ]);

    assistantDb.markSeen('s1', 5);
    assert.deepEqual(assistantDb.listUnseen(), []);

    assistantDb.recordFinished({ sessionId: 's1', outcome: 'failed', finishedAt: 2 });
    assert.deepEqual(assistantDb.listUnseen(), [
      { sessionId: 's1', outcome: 'failed', summary: null, finishedAt: 2 },
    ]);
  });
});

test('a late summary does not land on a newer finish', { concurrency: false }, async () => {
  await withIsolatedDatabase(() => {
    assistantDb.recordFinished({ sessionId: 's1', outcome: 'completed', finishedAt: 1 });
    assistantDb.recordFinished({ sessionId: 's1', outcome: 'completed', finishedAt: 2 });
    assistantDb.setSummary({ sessionId: 's1', finishedAt: 1, summary: 'Cũ.', outcome: 'failed' });

    assert.deepEqual(assistantDb.listUnseen(), [
      { sessionId: 's1', outcome: 'completed', summary: null, finishedAt: 2 },
    ]);
  });
});

test('unseen rows come newest first, and marking all clears every one', { concurrency: false }, async () => {
  await withIsolatedDatabase(() => {
    assistantDb.recordFinished({ sessionId: 's1', outcome: 'completed', finishedAt: 1 });
    assistantDb.recordFinished({ sessionId: 's2', outcome: 'completed', finishedAt: 2 });
    assert.deepEqual(assistantDb.listUnseen().map((row) => row.sessionId), ['s2', 's1']);

    assistantDb.markSeen(null, 3);
    assert.deepEqual(assistantDb.listUnseen(), []);
  });
});

test('unseen rows survive reopening the database', { concurrency: false }, async () => {
  await withIsolatedDatabase(async () => {
    assistantDb.recordFinished({ sessionId: 's1', outcome: 'completed', finishedAt: 1 });
    closeConnection();
    await initializeDatabase();
    assert.equal(assistantDb.listUnseen().length, 1);
  });
});

test('deleting the session removes its row', { concurrency: false }, async () => {
  await withIsolatedDatabase(() => {
    assistantDb.recordFinished({ sessionId: 's1', outcome: 'completed', finishedAt: 1 });
    sessionsDb.deleteSessionById('s1');
    assert.deepEqual(assistantDb.listUnseen(), []);
  });
});

test('reconnecting a device keeps its name and selection', { concurrency: false }, async () => {
  await withIsolatedDatabase(() => {
    assistantDb.upsertDevice('d1', 'Máy tính');
    assert.deepEqual(assistantDb.listDevices(), [{ deviceId: 'd1', name: 'Máy tính', selected: false }]);

    assistantDb.renameDevice('d1', 'PC');
    assistantDb.setDeviceSelected('d1', true);
    assistantDb.upsertDevice('d1', 'Máy tính');
    assert.deepEqual(assistantDb.listDevices(), [{ deviceId: 'd1', name: 'PC', selected: true }]);
  });
});

test('a deleted device leaves the list, and comes back as a new one', { concurrency: false }, async () => {
  await withIsolatedDatabase(() => {
    assistantDb.upsertDevice('d1', 'Máy tính');
    assistantDb.setDeviceSelected('d1', true);
    assistantDb.upsertDevice('d2', 'Điện thoại');
    assistantDb.deleteDevice('d1');
    assert.deepEqual(assistantDb.listDevices().map((device) => device.deviceId), ['d2']);
    assistantDb.upsertDevice('d1', 'Máy tính');
    assert.deepEqual(assistantDb.listDevices().at(-1), { deviceId: 'd1', name: 'Máy tính', selected: false });
  });
});
