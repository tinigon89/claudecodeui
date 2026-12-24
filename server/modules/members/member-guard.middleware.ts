import type { Request, RequestHandler } from 'express';

import { classifyMemberRequest } from '@/modules/members/member-request-policy.js';
import type { MemberRequestDecision } from '@/modules/members/member-request-policy.js';
import { projectAccess } from '@/modules/members/project-access.service.js';
import type { UserRole } from '@/shared/types.js';

type GuardedUser = { id?: string | number; role?: UserRole };

function isAllowed(user: GuardedUser, decision: MemberRequestDecision): boolean {
  switch (decision.kind) {
    case 'allow':
      return true;
    case 'deny':
      return false;
    case 'project':
      return projectAccess.canAccessProjectId(user, decision.projectId);
    case 'projectPath':
      return projectAccess.canAccessProjectPath(user, decision.projectPath);
    case 'session':
      return projectAccess.canAccessSession(user, decision.sessionId);
  }
}

/**
 * Limits member accounts to the member policy and their shared projects; admins
 * pass untouched. Mounted by the server entrypoint on every authenticated
 * `/api` router, after `authenticateToken` (which answers 401 itself, so a
 * request without a user is left alone) and after body parsing.
 */
export const memberGuard: RequestHandler = (req, res, next) => {
  const { user } = req as Request & { user?: GuardedUser };
  if (!user || !projectAccess.isMember(user)) {
    next();
    return;
  }

  const decision = classifyMemberRequest({
    method: req.method,
    // The guard is mounted per router, so the area prefix lives in `baseUrl`.
    path: req.baseUrl + req.path,
    query: req.query,
    body: req.body,
  });
  if (isAllowed(user, decision)) {
    next();
    return;
  }

  res.status(403).json({ error: 'This account does not have access to that.', code: 'MEMBER_FORBIDDEN' });
};
