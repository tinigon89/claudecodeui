import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  closeConnection,
  getConnection,
  initializeDatabase,
  projectMembersDb,
  projectsDb,
  userDb,
} from '@/modules/database/index.js';

async function withIsolatedDatabase(runTest: () => void | Promise<void>): Promise<void> {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const tempDirectory = await mkdtemp(path.join(os.tmpdir(), 'project-members-db-'));

  closeConnection();
  process.env.DATABASE_PATH = path.join(tempDirectory, 'auth.db');
  await initializeDatabase();

  try {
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

function createUser(username: string, role?: 'admin' | 'member'): number {
  return Number(userDb.createUser(username, 'unused-test-hash', role).id);
}

function createProject(projectPath: string): { id: string; path: string } {
  const { project } = projectsDb.createProjectPath(projectPath);
  assert.ok(project);
  return { id: project.project_id, path: project.project_path };
}

test('existing users become admins after migration', { concurrency: false }, async () => {
  await withIsolatedDatabase(async () => {
    // Recreate the pre-role table so the migration, not the fresh schema, is exercised.
    getConnection().exec('ALTER TABLE users DROP COLUMN role');
    const userId = Number(
      getConnection()
        .prepare('INSERT INTO users (username, password_hash) VALUES (?, ?)')
        .run('owner', 'unused-test-hash').lastInsertRowid,
    );

    await initializeDatabase();

    assert.equal(userDb.getUserById(userId)?.role, 'admin');
    assert.equal(userDb.getFirstUser()?.role, 'admin');
  });
});

test('members are listed separately from admins', { concurrency: false }, async () => {
  await withIsolatedDatabase(() => {
    const adminId = createUser('owner');
    const memberId = createUser('guest', 'member');

    assert.equal(userDb.getUserById(adminId)?.role, 'admin');
    assert.equal(userDb.getUserById(memberId)?.role, 'member');
    assert.deepEqual(
      userDb.listMembers().map((member) => [member.id, member.username, member.is_active]),
      [[memberId, 'guest', true]],
    );
    assert.equal(userDb.getMemberById(memberId)?.username, 'guest');
    assert.equal(userDb.getMemberById(adminId), undefined);
  });
});

test('the first user is the admin even when a member was created earlier', { concurrency: false }, async () => {
  await withIsolatedDatabase(() => {
    createUser('guest', 'member');
    const adminId = createUser('owner');

    assert.equal(userDb.getFirstUser()?.id, adminId);
  });
});

test('member mutations never touch an admin row', { concurrency: false }, async () => {
  await withIsolatedDatabase(() => {
    const adminId = createUser('owner');

    assert.equal(userDb.setMemberActive(adminId, false), false);
    assert.equal(userDb.setMemberPassword(adminId, 'other-hash'), false);
    assert.equal(userDb.deleteMember(adminId), false);

    assert.equal(userDb.getUserById(adminId)?.username, 'owner');
    assert.equal(userDb.getUserByUsername('owner')?.password_hash, 'unused-test-hash');
  });
});

test('a locked member is no longer returned by getUserById', { concurrency: false }, async () => {
  await withIsolatedDatabase(() => {
    const memberId = createUser('guest', 'member');

    assert.equal(userDb.setMemberActive(memberId, false), true);
    assert.equal(userDb.getUserById(memberId), undefined);
    assert.equal(userDb.getMemberById(memberId)?.is_active, false);
    assert.equal(userDb.listMembers()[0]?.is_active, false);

    assert.equal(userDb.setMemberActive(memberId, true), true);
    assert.equal(userDb.getUserById(memberId)?.username, 'guest');
  });
});

test('passwords can be replaced for members and by id', { concurrency: false }, async () => {
  await withIsolatedDatabase(() => {
    const adminId = createUser('owner');
    const memberId = createUser('guest', 'member');

    assert.equal(userDb.setMemberPassword(memberId, 'member-hash'), true);
    userDb.setPasswordHash(adminId, 'admin-hash');

    assert.equal(userDb.getUserByUsername('guest')?.password_hash, 'member-hash');
    assert.equal(userDb.getUserByUsername('owner')?.password_hash, 'admin-hash');
  });
});

test('project membership is replaced as a set and follows project deletion', { concurrency: false }, async () => {
  await withIsolatedDatabase(() => {
    const memberId = createUser('guest', 'member');
    const projectA = createProject('/tmp/shared-project-a');
    const projectB = createProject('/tmp/shared-project-b');

    projectMembersDb.setProjectIds(memberId, [projectA.id, projectB.id, 'unknown']);
    assert.deepEqual(projectMembersDb.listProjectIds(memberId), [projectA.id, projectB.id]);

    projectMembersDb.setProjectIds(memberId, [projectB.id]);
    assert.deepEqual(projectMembersDb.listProjectIds(memberId), [projectB.id]);
    assert.equal(projectMembersDb.hasProject(memberId, projectA.id), false);
    assert.equal(projectMembersDb.hasProject(memberId, projectB.id), true);
    assert.deepEqual(projectMembersDb.listProjectPaths(memberId), [projectB.path]);

    projectsDb.deleteProjectById(projectB.id);
    assert.deepEqual(projectMembersDb.listProjectIds(memberId), []);
    assert.deepEqual(projectMembersDb.listProjectPaths(memberId), []);
    assert.equal(projectMembersDb.hasProject(memberId, projectB.id), false);
  });
});

test('deleting a member removes their memberships', { concurrency: false }, async () => {
  await withIsolatedDatabase(() => {
    const memberId = createUser('guest', 'member');
    const project = createProject('/tmp/shared-project');
    projectMembersDb.setProjectIds(memberId, [project.id]);

    assert.equal(userDb.deleteMember(memberId), true);
    assert.deepEqual(projectMembersDb.listProjectIds(memberId), []);
    assert.equal(userDb.getMemberById(memberId), undefined);
  });
});
