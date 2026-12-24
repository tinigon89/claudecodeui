import { getConnection } from '@/modules/database/connection.js';

/**
 * Repository for `project_members`, the projects each member account may open.
 *
 * Used by the member access guard and the member administration API to scope
 * members to the projects shared with them. Rows disappear with their user or
 * project through foreign-key cascades.
 */
export const projectMembersDb = {
  /** Project ids shared with the user, in the order they were assigned. */
  listProjectIds(userId: number): string[] {
    const db = getConnection();
    const rows = db
      .prepare('SELECT project_id FROM project_members WHERE user_id = ? ORDER BY rowid')
      .all(userId) as { project_id: string }[];
    return rows.map((row) => row.project_id);
  },

  /** Replaces the user's whole set of projects atomically; unknown ids are ignored. */
  setProjectIds(userId: number, projectIds: string[]): void {
    const db = getConnection();
    const remove = db.prepare('DELETE FROM project_members WHERE user_id = ?');
    // Selecting from `projects` skips unknown ids; OR IGNORE skips repeated ones.
    const insert = db.prepare(`
      INSERT OR IGNORE INTO project_members (user_id, project_id)
      SELECT ?, project_id FROM projects WHERE project_id = ?
    `);

    db.transaction(() => {
      remove.run(userId);
      for (const projectId of projectIds) {
        insert.run(userId, projectId);
      }
    })();
  },

  /** True when the project is shared with the user. */
  hasProject(userId: number, projectId: string): boolean {
    const db = getConnection();
    return Boolean(
      db
        .prepare('SELECT 1 FROM project_members WHERE user_id = ? AND project_id = ?')
        .get(userId, projectId),
    );
  },

  /** Folder paths of the projects shared with the user. */
  listProjectPaths(userId: number): string[] {
    const db = getConnection();
    const rows = db
      .prepare(`
        SELECT projects.project_path
        FROM project_members
        JOIN projects ON projects.project_id = project_members.project_id
        WHERE project_members.user_id = ?
        ORDER BY project_members.rowid
      `)
      .all(userId) as { project_path: string }[];
    return rows.map((row) => row.project_path);
  },
};
