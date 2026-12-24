import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

// Platform mode is fixed when the shared utilities are first imported, so it
// gets its own test file (and therefore its own process), and every server
// module is imported only after the environment is set.
test('platform mode websockets carry the admin role', async () => {
  const tempDirectory = await mkdtemp(path.join(os.tmpdir(), 'auth-role-platform-'));
  process.env.DATABASE_PATH = path.join(tempDirectory, 'auth.db');
  process.env.VITE_IS_PLATFORM = 'true';
  const { closeConnection, initializeDatabase, userDb } = await import('@/modules/database/index.js');
  await initializeDatabase();

  try {
    const { authenticateWebSocket } = await import('../auth.middleware.js');
    const id = Number(userDb.createUser('owner', 'unused-test-hash').id);

    assert.deepEqual(authenticateWebSocket(null), {
      id,
      userId: id,
      username: 'owner',
      role: 'admin',
    });
  } finally {
    closeConnection();
    await rm(tempDirectory, { recursive: true, force: true });
  }
});
