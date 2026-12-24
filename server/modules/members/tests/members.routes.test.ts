import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import express, { type NextFunction, type Request, type Response } from 'express';

import { closeConnection, initializeDatabase, projectsDb, userDb } from '@/modules/database/index.js';
import { memberGuard, membersRoutes } from '@/modules/members/index.js';
import { AppError, hashPassword } from '@/shared/utils.js';

type ApiResponse = { status: number; body: any };

type Fixture = {
  admin: { id: number; token: string };
  projectIds: [string, string];
  /** Calls the members API the way the server entrypoint mounts it. */
  call(method: string, url: string, token: string, body?: unknown): Promise<ApiResponse>;
  /** Calls the router without the member guard, to reach its own admin check. */
  callUnguarded(method: string, url: string, token: string): Promise<ApiResponse>;
  createMember(username?: string): Promise<{ id: number; token: string }>;
  login(username: string, password: string): Promise<boolean>;
};

/** An isolated database with one admin, two projects and a running members API. */
async function withMembersApi(runTest: (fixture: Fixture) => Promise<void>): Promise<void> {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const tempDirectory = await mkdtemp(path.join(os.tmpdir(), 'members-routes-'));

  closeConnection();
  process.env.DATABASE_PATH = path.join(tempDirectory, 'auth.db');
  await initializeDatabase();

  // Auth reads its JWT secret from the database at import time.
  const { authenticateToken, authRoutes } = await import('@/modules/auth/index.js');

  const app = express();
  app.use('/api/auth', express.json(), authRoutes);
  app.use('/api/members', authenticateToken, express.json(), memberGuard, membersRoutes);
  app.use('/unguarded', authenticateToken, express.json(), membersRoutes);
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const appError = err instanceof AppError ? err : new AppError(String(err));
    res.status(appError.statusCode).json({ error: { code: appError.code, message: appError.message } });
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const request = async (method: string, url: string, token?: string, body?: unknown): Promise<ApiResponse> => {
    const response = await fetch(`${base}${url}`, {
      method,
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null };
  };

  const signIn = (username: string, password: string) =>
    request('POST', '/api/auth/login', undefined, { username, password });

  try {
    // Seeded rather than registered: the Auth composition root keeps the first
    // test's connection for its registration transaction.
    const { id } = userDb.createUser('owner', await hashPassword('owner-secret'));
    const admin = { id: Number(id), token: (await signIn('owner', 'owner-secret')).body.token as string };
    const projectIds: [string, string] = [
      projectsDb.createProjectPath(path.join(tempDirectory, 'project-a')).project!.project_id,
      projectsDb.createProjectPath(path.join(tempDirectory, 'project-b')).project!.project_id,
    ];
    const call: Fixture['call'] = (method, url, token, body) => request(method, `/api/members${url}`, token, body);

    await runTest({
      admin,
      projectIds,
      call,
      callUnguarded: (method, url, token) => request(method, `/unguarded${url}`, token),
      async createMember(username = 'guest') {
        const created = await call('POST', '', admin.token, { username, password: 'secret-1' });
        assert.equal(created.status, 201);
        const { token } = (await signIn(username, 'secret-1')).body;
        return { id: created.body.member.id as number, token: token as string };
      },
      async login(username, password) {
        return (await signIn(username, password)).status === 200;
      },
    });
  } finally {
    server.close();
    closeConnection();
    if (previousDatabasePath === undefined) {
      delete process.env.DATABASE_PATH;
    } else {
      process.env.DATABASE_PATH = previousDatabasePath;
    }
    await rm(tempDirectory, { recursive: true, force: true });
  }
}

test('a created member can sign in and is listed with no projects', { concurrency: false }, async () => {
  await withMembersApi(async ({ admin, call, login }) => {
    const created = await call('POST', '', admin.token, { username: 'guest', password: 'secret-1' });
    assert.equal(created.status, 201);
    const { member } = created.body;
    assert.deepEqual(Object.keys(member).sort(), ['createdAt', 'id', 'isActive', 'lastLogin', 'projectIds', 'username']);
    assert.equal(member.username, 'guest');
    assert.equal(member.isActive, true);
    assert.equal(member.lastLogin, null);
    assert.deepEqual(member.projectIds, []);

    const listed = await call('GET', '', admin.token);
    assert.equal(listed.status, 200);
    // The admin is never listed.
    assert.deepEqual(listed.body, { members: [member] });
    assert.equal(await login('guest', 'secret-1'), true);
  });
});

test('creating a member rejects taken names and short or missing credentials', { concurrency: false }, async () => {
  await withMembersApi(async ({ admin, call, createMember }) => {
    await createMember();

    for (const username of ['guest', 'owner']) {
      const duplicate = await call('POST', '', admin.token, { username, password: 'secret-1' });
      assert.equal(duplicate.status, 409);
      assert.equal(duplicate.body.error.code, 'USERNAME_TAKEN');
    }
    for (const body of [
      { username: 'ab', password: 'secret-1' },
      { username: 'other', password: '12345' },
      { username: 'other' },
      { username: 123, password: 'secret-1' },
    ]) {
      assert.equal((await call('POST', '', admin.token, body)).status, 400, JSON.stringify(body));
    }
    assert.equal(userDb.listMembers().length, 1);
  });
});

test('locking a member refuses their existing token until unlocked', { concurrency: false }, async () => {
  await withMembersApi(async ({ admin, call, createMember }) => {
    const member = await createMember();
    assert.equal((await call('GET', '', member.token)).status, 403);

    const locked = await call('PATCH', `/${member.id}`, admin.token, { isActive: false });
    assert.equal(locked.status, 200);
    assert.equal(locked.body.member.isActive, false);
    assert.equal((await call('GET', '', member.token)).status, 401);

    await call('PATCH', `/${member.id}`, admin.token, { isActive: true });
    assert.equal((await call('GET', '', member.token)).status, 403);
  });
});

test('an admin resets a member password, and a bad patch changes nothing', { concurrency: false }, async () => {
  await withMembersApi(async ({ admin, call, createMember, login }) => {
    const member = await createMember();

    for (const body of [{ password: '12345' }, { isActive: 'no' }, { isActive: false, password: 1234567 }]) {
      assert.equal((await call('PATCH', `/${member.id}`, admin.token, body)).status, 400, JSON.stringify(body));
    }
    assert.equal(await login('guest', 'secret-1'), true);

    assert.equal((await call('PATCH', `/${member.id}`, admin.token, { password: 'secret-2' })).status, 200);
    assert.equal(await login('guest', 'secret-1'), false);
    assert.equal(await login('guest', 'secret-2'), true);
  });
});

test('the admin account and unknown ids cannot be managed as members', { concurrency: false }, async () => {
  await withMembersApi(async ({ admin, call, login, projectIds }) => {
    for (const id of [admin.id, 999, 'abc']) {
      const responses = [
        await call('PATCH', `/${id}`, admin.token, { isActive: false, password: 'secret-9' }),
        await call('DELETE', `/${id}`, admin.token),
        await call('PUT', `/${id}/projects`, admin.token, { projectIds }),
      ];
      for (const response of responses) {
        assert.equal(response.status, 404);
        assert.equal(response.body.error.code, 'MEMBER_NOT_FOUND');
      }
    }
    assert.equal((await call('GET', '', admin.token)).status, 200);
    assert.equal(await login('owner', 'owner-secret'), true);
  });
});

test('assigning projects replaces the set and drops unknown ids', { concurrency: false }, async () => {
  await withMembersApi(async ({ admin, call, createMember, projectIds: [first, second] }) => {
    const member = await createMember();
    const assign = (body: unknown) => call('PUT', `/${member.id}/projects`, admin.token, body);

    assert.deepEqual((await assign({ projectIds: [first, 'no-such-project'] })).body.member.projectIds, [first]);
    assert.deepEqual((await assign({ projectIds: [second] })).body.member.projectIds, [second]);
    for (const body of [{}, { projectIds: first }, { projectIds: [1] }]) {
      assert.equal((await assign(body)).status, 400, JSON.stringify(body));
    }
    assert.deepEqual((await call('GET', '', admin.token)).body.members[0].projectIds, [second]);
  });
});

test('deleting a member removes the account and its token', { concurrency: false }, async () => {
  await withMembersApi(async ({ admin, call, createMember, projectIds }) => {
    const member = await createMember();
    await call('PUT', `/${member.id}/projects`, admin.token, { projectIds });

    assert.equal((await call('DELETE', `/${member.id}`, admin.token)).status, 204);
    assert.deepEqual((await call('GET', '', admin.token)).body, { members: [] });
    assert.equal((await call('GET', '', member.token)).status, 401);
  });
});

test('members are refused the admin endpoints, by the guard and by the router', { concurrency: false }, async () => {
  await withMembersApi(async ({ call, callUnguarded, createMember }) => {
    const member = await createMember();
    const endpoints = [
      ['GET', ''],
      ['POST', ''],
      ['PATCH', `/${member.id}`],
      ['DELETE', `/${member.id}`],
      ['PUT', `/${member.id}/projects`],
    ];

    for (const [method, url] of endpoints) {
      const guarded = await call(method, url, member.token);
      assert.equal(guarded.status, 403, `${method} ${url}`);
      assert.equal(guarded.body.code, 'MEMBER_FORBIDDEN');

      const unguarded = await callUnguarded(method, url, member.token);
      assert.equal(unguarded.status, 403, `${method} ${url}`);
      assert.equal(unguarded.body.error.code, 'ADMIN_ONLY');
    }
    assert.equal(userDb.listMembers().length, 1);
  });
});

test('any signed-in user changes their own password', { concurrency: false }, async () => {
  await withMembersApi(async ({ admin, call, createMember, login }) => {
    const member = await createMember();
    const change = (token: string, body: unknown) => call('PUT', '/me/password', token, body);

    const wrong = await change(member.token, { currentPassword: 'nope-nope', newPassword: 'secret-2' });
    assert.equal(wrong.status, 400);
    assert.equal(wrong.body.error.code, 'CURRENT_PASSWORD_INCORRECT');
    assert.equal((await change(member.token, { currentPassword: 'secret-1', newPassword: '123' })).status, 400);
    assert.equal((await change(member.token, {})).status, 400);
    assert.equal(await login('guest', 'secret-1'), true);

    assert.equal((await change(member.token, { currentPassword: 'secret-1', newPassword: 'secret-2' })).status, 204);
    assert.equal(await login('guest', 'secret-2'), true);

    // The admin reaches the same route and is not treated as a member id.
    await call('PATCH', `/${member.id}`, admin.token, {});
    const adminWrong = await change(admin.token, { currentPassword: 'nope-nope', newPassword: 'secret-3' });
    assert.equal(adminWrong.body.error.code, 'CURRENT_PASSWORD_INCORRECT');
  });
});
