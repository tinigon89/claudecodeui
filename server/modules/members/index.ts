// memberGuard: mounted by the server entrypoint on every authenticated API router.
export { memberGuard } from './member-guard.middleware.js';
// classifyMemberRequest: the member policy behind the guard, shared so other transports can apply the same rules.
export { classifyMemberRequest } from './member-request-policy.js';
export type { MemberRequestDecision } from './member-request-policy.js';
// projectAccess: used by list-returning routes, websocket handlers, and member administration to scope members.
export { projectAccess } from './project-access.service.js';
// membersRoutes: used by the server entrypoint to mount member administration and own-password change.
export { membersRoutes } from './members.module.js';
