import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import express from 'express';

import {
  closeConnection,
  initializeDatabase,
  projectMembersDb,
  projectsDb,
  sessionsDb,
  userDb,
} from '@/modules/database/index.js';
import { memberGuard } from '@/modules/members/index.js';
import { projectModuleRoutes } from '@/modules/projects/index.js';
import { providerRoutes, sessionSynchronizerService } from '@/modules/providers/index.js';
import { chatRunRegistry } from '@/modules/websocket/index.js';
import { hashPassword } from '@/shared/utils.js';

type Call = (url: string, init?: { method: string; body: unknown }) => Promise<any>;

/** Session ids per project folder; the unshared project's rows are the newer ones. */
const SHARED = { path: '', projectId: '', live: 'a-live', old: 'a-old', gone: 'a-gone' };
const HIDDEN = { path: '', projectId: '', live: 'b-live', old: 'b-old', gone: 'b-gone' };

/**
 * An isolated database and home folder with two projects, one of them shared
 * with a member, and the project and provider routers behind the member guard.
 */
async function withListingApi(runTest: (member: Call, admin: Call) => Promise<void>): Promise<void> {
  const previousEnv = {
    DATABASE_PATH: process.env.DATABASE_PATH,
    HOME: process.env.HOME,
    USERPROFILE: process.env.USERPROFILE,
  };
  const tempDirectory = await mkdtemp(path.join(os.tmpdir(), 'member-lists-'));

  closeConnection();
  process.env.DATABASE_PATH = path.join(tempDirectory, 'auth.db');
  process.env.HOME = tempDirectory;
  process.env.USERPROFILE = tempDirectory;
  await initializeDatabase();

  // Auth reads its JWT secret from the database at import time.
  const { authenticateToken, authRoutes } = await import('@/modules/auth/index.js');

  const app = express();
  app.use('/api/auth', express.json(), authRoutes);
  app.use('/api/projects', authenticateToken, express.json(), memberGuard, projectModuleRoutes);
  app.use('/api/providers', authenticateToken, express.json(), memberGuard, providerRoutes);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    const hash = await hashPassword('secret-1');
    userDb.createUser('owner', hash);
    const guestId = Number(userDb.createUser('guest', hash, 'member').id);
    const [adminCall, memberCall] = await Promise.all(['owner', 'guest'].map(async (username): Promise<Call> => {
      const signedIn = await fetch(`${base}/api/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username, password: 'secret-1' }),
      });
      const { token } = (await signedIn.json()) as { token: string };
      return async (url, init) => {
        const response = await fetch(`${base}${url}`, {
          method: init?.method ?? 'GET',
          headers: {
            authorization: `Bearer ${token}`,
            ...(init ? { 'content-type': 'application/json' } : {}),
          },
          body: init ? JSON.stringify(init.body) : undefined,
        });
        const text = await response.text();
        assert.equal(response.status, 200, `${url}: ${text}`);
        return url.includes('/search/') ? text : JSON.parse(text);
      };
    }));

    for (const [day, project] of [[1, SHARED], [2, HIDDEN]] as const) {
      project.path = path.join(tempDirectory, `project-${day}`);
      project.projectId = projectsDb.createProjectPath(project.path).project!.project_id;
      for (const [hour, sessionId] of [project.live, project.old, project.gone].entries()) {
        const transcript = path.join(tempDirectory, `${sessionId}.jsonl`);
        await writeFile(transcript, `${JSON.stringify({
          sessionId,
          type: 'user',
          uuid: `${sessionId}-1`,
          message: { role: 'user', content: 'find the needle' },
        })}\n`);
        const at = `2026-01-0${day} 1${hour}:00:00`;
        sessionsDb.createSession(sessionId, 'claude', project.path, `title ${sessionId}`, at, at, transcript);
      }
      sessionsDb.updateSessionIsArchived(project.gone, true);
      chatRunRegistry.startRun({
        appSessionId: project.live,
        provider: 'claude',
        providerSessionId: null,
        connection: null,
        userId: null,
      });
    }
    projectMembersDb.setProjectIds(guestId, [SHARED.projectId]);

    await runTest(memberCall, adminCall);
  } finally {
    server.close();
    closeConnection();
    for (const [name, value] of Object.entries(previousEnv)) {
      if (value === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = value;
      }
    }
    await rm(tempDirectory, { recursive: true, force: true });
  }
}

const ids = (rows: Array<{ sessionId: string }>) => rows.map((row) => row.sessionId).sort();

test('members only list shared projects and their sessions; admins list everything', async (t) => {
  // The archived projects route would otherwise index transcripts from disk.
  t.mock.method(sessionSynchronizerService, 'synchronizeSessions', async () => undefined);

  await withListingApi(async (member, admin) => {
    await t.test('projects', async () => {
      const list = async (call: Call) =>
        (await call('/api/projects?skipSynchronization=1')).map((row: any) => row.projectId).sort();
      assert.deepEqual(await list(member), [SHARED.projectId]);
      assert.deepEqual(await list(admin), [SHARED.projectId, HIDDEN.projectId].sort());
    });

    await t.test('archived projects', async () => {
      projectsDb.updateProjectIsArchivedById(SHARED.projectId, true);
      projectsDb.updateProjectIsArchivedById(HIDDEN.projectId, true);
      const list = async (call: Call) =>
        (await call('/api/projects/archived')).data.projects.map((row: any) => row.projectId).sort();
      try {
        assert.deepEqual(await list(member), [SHARED.projectId]);
        assert.deepEqual(await list(admin), [SHARED.projectId, HIDDEN.projectId].sort());
      } finally {
        projectsDb.updateProjectIsArchivedById(SHARED.projectId, false);
        projectsDb.updateProjectIsArchivedById(HIDDEN.projectId, false);
      }
    });

    await t.test('running sessions', async () => {
      const list = async (call: Call) => ids((await call('/api/providers/sessions/running')).data.sessions);
      assert.deepEqual(await list(member), [SHARED.live]);
      assert.deepEqual(await list(admin), [SHARED.live, HIDDEN.live]);
    });

    await t.test('recent sessions page over the member rows, not over everyone', async () => {
      const page = async (call: Call, offset: number) =>
        (await call(`/api/providers/sessions/recent?limit=1&offset=${offset}`)).data;

      // The client asks for the next page at the number of rows it already has.
      const first = await page(member, 0);
      const second = await page(member, 1);
      assert.deepEqual(ids([...first.conversations, ...second.conversations]), [SHARED.live, SHARED.old]);
      assert.deepEqual([first.total, first.hasMore, second.hasMore], [2, true, false]);

      const all = (await admin('/api/providers/sessions/recent')).data;
      assert.deepEqual(ids(all.conversations), [SHARED.live, SHARED.old, HIDDEN.live, HIDDEN.old]);
      assert.equal(all.total, 4);
    });

    await t.test('archived sessions', async () => {
      const list = async (call: Call) => ids((await call('/api/providers/sessions/archived')).data.sessions);
      assert.deepEqual(await list(member), [SHARED.gone]);
      assert.deepEqual(await list(admin), [SHARED.gone, HIDDEN.gone]);
    });

    await t.test('pinned sessions, including pins from a project no longer shared', async () => {
      const userId = userDb.listMembers()[0].id;
      projectMembersDb.setProjectIds(userId, [SHARED.projectId, HIDDEN.projectId]);
      const pin = (sessionId: string) =>
        member(`/api/providers/sessions/${sessionId}/pin`, { method: 'PUT', body: { isPinned: true } });
      await pin(HIDDEN.old);
      projectMembersDb.setProjectIds(userId, [SHARED.projectId]);

      assert.deepEqual(ids((await pin(SHARED.old)).data.sessions), [SHARED.old]);
      assert.deepEqual(ids((await member('/api/providers/sessions/pinned')).data.sessions), [SHARED.old]);
    });

    await t.test('search', async () => {
      const search = async (call: Call, query: string, limit: number) => {
        const stream: string = await call(`/api/providers/search/sessions?q=${query}&limit=${limit}`);
        assert.match(stream, /event: done/);
        return stream;
      };
      for (const query of ['needle', 'title']) {
        const stream = await search(member, query, 50);
        assert.ok(stream.includes(SHARED.live), query);
        assert.doesNotMatch(stream, /b-(live|old)|project-2/, query);
        assert.ok((await search(admin, query, 50)).includes(HIDDEN.live), query);
      }
      // Hidden sessions must not use up the result limit.
      for (const query of ['needle', 'title']) {
        assert.ok((await search(member, query, 1)).includes('a-'), query);
      }
    });
  });
});
