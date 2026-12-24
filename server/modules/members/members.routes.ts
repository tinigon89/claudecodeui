import express from 'express';

import type { createMembersService } from '@/modules/members/members.service.js';
import type { UserRole } from '@/shared/types.js';
import { AppError, asyncHandler } from '@/shared/utils.js';

type AuthenticatedRequest = express.Request & {
  user?: { id: number; username: string; role?: UserRole };
};

function readBody(request: express.Request): Record<string, unknown> {
  return typeof request.body === 'object' && request.body !== null ? request.body : {};
}

function readString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function invalidBody(message: string): AppError {
  return new AppError(message, { code: 'INVALID_REQUEST_BODY', statusCode: 400 });
}

// Anything but a plain positive integer names no member.
function readMemberId(request: express.Request): number {
  const id = String(request.params.id);
  if (!/^\d+$/.test(id)) {
    throw new AppError('Member not found', { code: 'MEMBER_NOT_FOUND', statusCode: 404 });
  }
  return Number(id);
}

// A second check behind the member guard, so the router is safe wherever it is mounted.
const requireAdmin: express.RequestHandler = (request, _response, next) => {
  if ((request as AuthenticatedRequest).user?.role !== 'admin') {
    next(new AppError('Only the owner can manage members', { code: 'ADMIN_ONLY', statusCode: 403 }));
    return;
  }
  next();
};

/**
 * Creates the transport-only Members router; mount it behind
 * `authenticateToken` and body parsing. Used by the Members composition root.
 */
export function createMembersRouter(service: ReturnType<typeof createMembersService>): express.Router {
  const router = express.Router();

  // Declared before the `/:id` routes so `me` is never read as a member id.
  router.put('/me/password', asyncHandler(async (request, response) => {
    const { user } = request as AuthenticatedRequest;
    const body = readBody(request);
    await service.changeOwnPassword(user!, readString(body.currentPassword), readString(body.newPassword));
    response.status(204).end();
  }));

  router.use(requireAdmin);

  router.get('/', (_request, response) => {
    response.json({ members: service.listMembers() });
  });

  router.post('/', asyncHandler(async (request, response) => {
    const body = readBody(request);
    const member = await service.createMember(readString(body.username), readString(body.password));
    response.status(201).json({ member });
  }));

  router.patch('/:id', asyncHandler(async (request, response) => {
    const memberId = readMemberId(request);
    const { isActive, password } = readBody(request);
    if (isActive !== undefined && typeof isActive !== 'boolean') {
      throw invalidBody('isActive must be true or false');
    }
    if (password !== undefined && typeof password !== 'string') {
      throw invalidBody('password must be a string');
    }
    response.json({ member: await service.updateMember(memberId, { isActive, password }) });
  }));

  router.delete('/:id', (request, response) => {
    service.deleteMember(readMemberId(request));
    response.status(204).end();
  });

  router.put('/:id/projects', (request, response) => {
    const memberId = readMemberId(request);
    const { projectIds } = readBody(request);
    if (!Array.isArray(projectIds) || !projectIds.every((id) => typeof id === 'string')) {
      throw invalidBody('projectIds must be a list of project ids');
    }
    response.json({ member: service.setMemberProjects(memberId, projectIds) });
  });

  return router;
}
