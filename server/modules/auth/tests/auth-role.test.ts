import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import express from 'express';

import { closeConnection, initializeDatabase, userDb } from '@/modules/database/index.js';

// The middleware reads its JWT secret from the database at import time, so the
// Auth modules are imported only after the isolated database is in place.
async function withAuthModules(
  runTest: (modules: {
    middleware: typeof import('../auth.middleware.js');
    authRoutes: express.Router;
  }) => void | Promise<void>,
): Promise<void> {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const tempDirectory = await mkdtemp(path.join(os.tmpdir(), 'auth-role-'));

  closeConnection();
  process.env.DATABASE_PATH = path.join(tempDirectory, 'auth.db');
  await initializeDatabase();

  try {
    const middleware = await import('../auth.middleware.js');
    const { authRoutes } = await import('../auth.module.js');
    await runTest({ middleware, authRoutes });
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

function createMember(): { id: number; username: string } {
  const { id, username } = userDb.createUser('guest', 'unused-test-hash', 'member');
  return { id: Number(id), username };
}

test('a websocket token resolves to the user with their role', { concurrency: false }, async () => {
  await withAuthModules(({ middleware }) => {
    const member = createMember();
    const token = middleware.generateToken(member);

    assert.deepEqual(middleware.authenticateWebSocket(token), {
      userId: member.id,
      username: 'guest',
      role: 'member',
    });
  });
});

test('a locked member cannot open a websocket', { concurrency: false }, async () => {
  await withAuthModules(({ middleware }) => {
    const member = createMember();
    const token = middleware.generateToken(member);
    userDb.setMemberActive(member.id, false);

    assert.equal(middleware.authenticateWebSocket(token), null);
  });
});

test('GET /user reports the role of the signed-in member', { concurrency: false }, async () => {
  await withAuthModules(async ({ middleware, authRoutes }) => {
    const member = createMember();
    const app = express();
    app.use('/api/auth', authRoutes);
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');

    try {
      const { port } = server.address() as AddressInfo;
      const response = await fetch(`http://127.0.0.1:${port}/api/auth/user`, {
        headers: { authorization: `Bearer ${middleware.generateToken(member)}` },
      });
      const body = (await response.json()) as { user: { id: number; role: string } };

      assert.equal(response.status, 200);
      assert.equal(body.user.id, member.id);
      assert.equal(body.user.role, 'member');
    } finally {
      server.close();
    }
  });
});
