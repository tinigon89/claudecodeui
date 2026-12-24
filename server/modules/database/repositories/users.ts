/**
 * User repository.
 *
 * Provides typed CRUD operations for the `users` table.
 * The installation has one owner (`admin`) plus any number of `member`
 * accounts the owner created to share projects with.
 */

import { getConnection } from '@/modules/database/connection.js';
import type { UserRole } from '@/shared/types.js';

type UserRow = {
  id: number;
  username: string;
  password_hash: string;
  created_at: string;
  last_login: string | null;
  is_active: number;
  git_name: string | null;
  git_email: string | null;
  has_completed_onboarding: number;
  role: UserRole;
};

type UserPublicRow = Pick<UserRow, 'id' | 'username' | 'created_at' | 'last_login' | 'role'>;

type MemberRow = Pick<UserRow, 'id' | 'username' | 'created_at' | 'last_login' | 'is_active'>;

type Member = Omit<MemberRow, 'is_active'> & { is_active: boolean };

type UserGitConfig = {
  git_name: string | null;
  git_email: string | null;
};

type CreateUserResult = {
  id: number | bigint;
  username: string;
};

const MEMBER_SELECT_SQL = `
  SELECT id, username, created_at, last_login, is_active FROM users WHERE role = 'member'
`;

function toMember(row: MemberRow): Member {
  return { ...row, is_active: row.is_active === 1 };
}

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

export const userDb = {
  /** Returns true if at least one user exists in the database. */
  hasUsers(): boolean {
    const db = getConnection();
    const row = db.prepare('SELECT COUNT(*) as count FROM users').get() as {
      count: number;
    };
    return row.count > 0;
  },

  /** Inserts a new user and returns the created ID + username. */
  createUser(username: string, passwordHash: string, role: UserRole = 'admin'): CreateUserResult {
    const db = getConnection();
    const result = db
      .prepare('INSERT INTO users (username, password_hash, role) VALUES (?, ?, ?)')
      .run(username, passwordHash, role);
    return { id: result.lastInsertRowid, username };
  },

  /**
   * Looks up an active user by username.
   * Returns the full row (including password hash) for auth verification.
   */
  getUserByUsername(username: string): UserRow | undefined {
    const db = getConnection();
    return db
      .prepare('SELECT * FROM users WHERE username = ? AND is_active = 1')
      .get(username) as UserRow | undefined;
  },

  /** Updates the last_login timestamp. Non-fatal — logs but does not throw. */
  updateLastLogin(userId: number): void {
    try {
      const db = getConnection();
      db.prepare(
        'UPDATE users SET last_login = CURRENT_TIMESTAMP WHERE id = ?'
      ).run(userId);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error('Failed to update last login', { error: message });
    }
  },

  /** Returns public user fields by ID (no password hash). */
  getUserById(userId: number): UserPublicRow | undefined {
    const db = getConnection();
    return db
      .prepare(
        'SELECT id, username, created_at, last_login, role FROM users WHERE id = ? AND is_active = 1'
      )
      .get(userId) as UserPublicRow | undefined;
  },

  /**
   * Returns the first active admin, never a member. Platform-mode auth and the
   * agent API act as this user, so it must be the owner.
   */
  getFirstUser(): UserPublicRow | undefined {
    const db = getConnection();
    return db
      .prepare(
        'SELECT id, username, created_at, last_login, role FROM users WHERE is_active = 1 AND role = \'admin\' ORDER BY id LIMIT 1'
      )
      .get() as UserPublicRow | undefined;
  },

  /** Returns every member account, locked ones included. Admins are never listed. */
  listMembers(): Member[] {
    const db = getConnection();
    const rows = db.prepare(`${MEMBER_SELECT_SQL} ORDER BY id`).all() as MemberRow[];
    return rows.map(toMember);
  },

  /** Returns one member account, active or locked; undefined for admins and unknown ids. */
  getMemberById(userId: number): Member | undefined {
    const db = getConnection();
    const row = db.prepare(`${MEMBER_SELECT_SQL} AND id = ?`).get(userId) as MemberRow | undefined;
    return row ? toMember(row) : undefined;
  },

  /** Locks or unlocks a member. Returns false (and changes nothing) for non-members. */
  setMemberActive(userId: number, active: boolean): boolean {
    const db = getConnection();
    const result = db
      .prepare("UPDATE users SET is_active = ? WHERE id = ? AND role = 'member'")
      .run(active ? 1 : 0, userId);
    return result.changes > 0;
  },

  /** Replaces a member's password hash. Returns false for non-members. */
  setMemberPassword(userId: number, passwordHash: string): boolean {
    const db = getConnection();
    const result = db
      .prepare("UPDATE users SET password_hash = ? WHERE id = ? AND role = 'member'")
      .run(passwordHash, userId);
    return result.changes > 0;
  },

  /** Deletes a member; their memberships and other rows cascade. Returns false for non-members. */
  deleteMember(userId: number): boolean {
    const db = getConnection();
    const result = db.prepare("DELETE FROM users WHERE id = ? AND role = 'member'").run(userId);
    return result.changes > 0;
  },

  /** Replaces the password hash of any account, whatever its role. */
  setPasswordHash(userId: number, passwordHash: string): void {
    const db = getConnection();
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(passwordHash, userId);
  },

  /** Stores the user's preferred git name and email. */
  updateGitConfig(
    userId: number,
    gitName: string,
    gitEmail: string
  ): void {
    const db = getConnection();
    db.prepare('UPDATE users SET git_name = ?, git_email = ? WHERE id = ?').run(
      gitName,
      gitEmail,
      userId
    );
  },

  /** Retrieves the user's git identity (name + email). */
  getGitConfig(userId: number): UserGitConfig | undefined {
    const db = getConnection();
    return db
      .prepare('SELECT git_name, git_email FROM users WHERE id = ?')
      .get(userId) as UserGitConfig | undefined;
  },

  /** Marks onboarding as complete for the given user. */
  completeOnboarding(userId: number): void {
    const db = getConnection();
    db.prepare(
      'UPDATE users SET has_completed_onboarding = 1 WHERE id = ?'
    ).run(userId);
  },

  /** Returns true if the user has finished the onboarding flow. */
  hasCompletedOnboarding(userId: number): boolean {
    const db = getConnection();
    const row = db
      .prepare('SELECT has_completed_onboarding FROM users WHERE id = ?')
      .get(userId) as { has_completed_onboarding: number } | undefined;
    return row?.has_completed_onboarding === 1;
  },
};
