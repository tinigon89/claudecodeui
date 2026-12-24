import { projectMembersDb, sessionsDb } from '@/modules/database/index.js';
import type { UserRole } from '@/shared/types.js';
import { normalizeProjectPath } from '@/shared/utils.js';

/** The parts of an HTTP or WebSocket user that decide project access. */
type AccessUser = {
  id?: string | number;
  userId?: string | number;
  role?: UserRole;
};

// HTTP users carry `id`; websocket users carry `userId`.
function readUserId(user: AccessUser): number {
  return Number(user.id ?? user.userId);
}

function listMemberPaths(user: AccessUser): Set<string> {
  return new Set(projectMembersDb.listProjectPaths(readUserId(user)).map(normalizeProjectPath));
}

/**
 * The one answer to "may this user touch this project?". Admins are never
 * limited; members reach only the projects in `project_members`, read on every
 * call so a change applies to their next request.
 *
 * Used by the member guard, and exposed to the list-filtering routes and the
 * websocket handlers so they apply the same rule as HTTP requests.
 */
export const projectAccess = {
  isMember(user: AccessUser | null | undefined): boolean {
    return user?.role === 'member';
  },

  canAccessProjectId(user: AccessUser | null | undefined, projectId: string): boolean {
    if (!user || !projectAccess.isMember(user)) {
      return true;
    }
    return projectMembersDb.hasProject(readUserId(user), projectId);
  },

  /** Matches the stored folder itself, not folders inside it. */
  canAccessProjectPath(user: AccessUser | null | undefined, projectPath: string): boolean {
    if (!user || !projectAccess.isMember(user)) {
      return true;
    }
    return listMemberPaths(user).has(normalizeProjectPath(projectPath));
  },

  canAccessSession(user: AccessUser | null | undefined, sessionId: string): boolean {
    if (!user || !projectAccess.isMember(user)) {
      return true;
    }
    const projectPath = sessionsDb.getSessionById(sessionId)?.project_path;
    return Boolean(projectPath) && projectAccess.canAccessProjectPath(user, projectPath as string);
  },

  /** Drops the items outside a member's projects, including those with no path. */
  filterByProjectPath<T>(
    user: AccessUser | null | undefined,
    items: T[],
    getPath: (item: T) => string | null | undefined,
  ): T[] {
    if (!user || !projectAccess.isMember(user)) {
      return items;
    }
    const allowedPaths = listMemberPaths(user);
    return items.filter((item) => {
      const itemPath = getPath(item);
      return Boolean(itemPath) && allowedPaths.has(normalizeProjectPath(itemPath as string));
    });
  },
};
