import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import express, { type Request, type Response } from 'express';

import {
  closeConnection,
  initializeDatabase,
  projectMembersDb,
  projectsDb,
  sessionsDb,
  userDb,
} from '@/modules/database/index.js';
import { memberGuard, projectAccess } from '@/modules/members/index.js';
import type { UserRole } from '@/shared/types.js';

type Fixture = {
  member: { id: number; role: UserRole };
  sharedId: string;
  otherId: string;
  sharedPath: string;
  otherPath: string;
};

/** An isolated database holding one member who shares project A but not project B. */
async function withMemberFixture(runTest: (fixture: Fixture) => void | Promise<void>): Promise<void> {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const tempDirectory = await mkdtemp(path.join(os.tmpdir(), 'member-guard-'));

  closeConnection();
  process.env.DATABASE_PATH = path.join(tempDirectory, 'auth.db');
  await initializeDatabase();

  try {
    const sharedPath = path.join(tempDirectory, 'project-a');
    const otherPath = path.join(tempDirectory, 'project-b');
    const sharedId = projectsDb.createProjectPath(sharedPath).project!.project_id;
    const otherId = projectsDb.createProjectPath(otherPath).project!.project_id;
    const memberId = Number(userDb.createUser('guest', 'unused-test-hash', 'member').id);
    projectMembersDb.setProjectIds(memberId, [sharedId]);
    sessionsDb.createAppSession('shared-session', 'claude', sharedPath);
    sessionsDb.createAppSession('other-session', 'claude', otherPath);

    await runTest({ member: { id: memberId, role: 'member' }, sharedId, otherId, sharedPath, otherPath });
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

function runGuard(
  user: { id: number; role: UserRole } | undefined,
  method: string,
  fullPath: string,
  input: { query?: Record<string, unknown>; body?: unknown } = {},
) {
  const outcome = { passed: false, status: 0, payload: undefined as unknown };
  const req = { user, method, baseUrl: '', path: fullPath, query: input.query ?? {}, body: input.body ?? {} };
  const res = {
    status(code: number) {
      outcome.status = code;
      return this;
    },
    json(payload: unknown) {
      outcome.payload = payload;
      return this;
    },
  };

  memberGuard(req as unknown as Request, res as unknown as Response, () => {
    outcome.passed = true;
  });
  return outcome;
}

function assertRefused(outcome: ReturnType<typeof runGuard>): void {
  assert.equal(outcome.passed, false);
  assert.equal(outcome.status, 403);
  assert.equal((outcome.payload as { code: string }).code, 'MEMBER_FORBIDDEN');
}

test('an admin passes every request untouched', { concurrency: false }, async () => {
  await withMemberFixture(({ otherId }) => {
    const admin = { id: 999, role: 'admin' as const };

    assert.equal(runGuard(admin, 'DELETE', `/api/projects/${otherId}`).passed, true);
    assert.equal(runGuard(admin, 'GET', '/api/system/keep-awake').passed, true);
  });
});

test('a member reaches a shared project', { concurrency: false }, async () => {
  await withMemberFixture(({ member, sharedId, sharedPath }) => {
    assert.equal(runGuard(member, 'GET', `/api/file-tree/projects/${sharedId}/files`).passed, true);
    assert.equal(runGuard(member, 'GET', '/api/git/status', { query: { project: sharedId } }).passed, true);
    assert.equal(
      runGuard(member, 'POST', '/api/commands/list', { body: { projectPath: `${sharedPath}${path.sep}` } }).passed,
      true,
    );
    assert.equal(runGuard(member, 'GET', '/api/providers/sessions/shared-session/messages').passed, true);
  });
});

test('a member is refused an unshared project with MEMBER_FORBIDDEN', { concurrency: false }, async () => {
  await withMemberFixture(({ member, otherId, sharedPath, otherPath }) => {
    assertRefused(runGuard(member, 'GET', `/api/file-tree/projects/${otherId}/files`));
    assertRefused(runGuard(member, 'GET', '/api/git/status', { query: { project: otherId } }));
    assertRefused(runGuard(member, 'POST', '/api/commands/list', { body: { projectPath: otherPath } }));
    // Dot segments must not climb out of a shared folder.
    assertRefused(runGuard(member, 'POST', '/api/commands/list', {
      body: { projectPath: `${sharedPath}${path.sep}..${path.sep}project-b` },
    }));
    assertRefused(runGuard(member, 'GET', '/api/system/keep-awake'));
  });
});

test('a member is refused a session of an unshared project, and an unknown session', { concurrency: false }, async () => {
  await withMemberFixture(({ member }) => {
    assertRefused(runGuard(member, 'GET', '/api/providers/sessions/other-session/messages'));
    assertRefused(runGuard(member, 'GET', '/api/providers/sessions/no-such-session/messages'));
  });
});

test('guard passes a request without a user through untouched', () => {
  const outcome = runGuard(undefined, 'DELETE', '/api/projects/anything');

  assert.equal(outcome.passed, true);
  assert.equal(outcome.status, 0);
});

test('the guard judges the mounted path the way express routes it', { concurrency: false }, async () => {
  await withMemberFixture(async ({ member, sharedId }) => {
    const app = express();
    const router = express.Router();
    router.get('/status', (_req, res) => res.json({ ok: true }));
    router.post('/discard', (_req, res) => res.json({ ok: true }));
    app.use('/api/git', (req, _res, next) => {
      (req as Request & { user?: unknown }).user = member;
      next();
    }, express.json(), memberGuard, router);

    const server = app.listen(0);
    await once(server, 'listening');
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      assert.equal((await fetch(`${base}/api/git/status?project=${sharedId}`)).status, 200);
      const discard = await fetch(`${base}/API/git/DISCARD/`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ project: sharedId }),
      });
      assert.equal(discard.status, 403);
    } finally {
      server.close();
    }
  });
});

test('projectAccess narrows lists for members only', { concurrency: false }, async () => {
  await withMemberFixture(({ member, sharedPath, otherPath }) => {
    const items = [{ path: sharedPath }, { path: otherPath }, { path: null }];
    const getPath = (item: { path: string | null }) => item.path;

    assert.deepEqual(projectAccess.filterByProjectPath(member, items, getPath), [items[0]]);
    assert.equal(projectAccess.filterByProjectPath({ id: 1, role: 'admin' }, items, getPath), items);
    assert.equal(projectAccess.isMember(undefined), false);
  });
});
