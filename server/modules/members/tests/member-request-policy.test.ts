import assert from 'node:assert/strict';
import test from 'node:test';

import { classifyMemberRequest } from '@/modules/members/member-request-policy.js';
import type { MemberRequestDecision } from '@/modules/members/member-request-policy.js';

type Row = [string, string, Record<string, unknown>, unknown, MemberRequestDecision];

const allow: MemberRequestDecision = { kind: 'allow' };
const deny: MemberRequestDecision = { kind: 'deny' };
const project: MemberRequestDecision = { kind: 'project', projectId: 'p1' };
const projectPath: MemberRequestDecision = { kind: 'projectPath', projectPath: '/x' };
const session: MemberRequestDecision = { kind: 'session', sessionId: 's1' };

const rows: Row[] = [
  // user
  ['GET', '/api/user/preferences', {}, {}, allow],
  ['PATCH', '/api/user/preferences', {}, {}, allow],
  ['GET', '/api/user/git-config', {}, {}, allow],
  ['POST', '/api/user/git-config', {}, {}, deny],
  ['POST', '/api/user/Git-Config/', {}, {}, deny],
  // settings
  ['GET', '/api/settings/notification-preferences', {}, {}, allow],
  ['PUT', '/api/settings/notification-preferences', {}, {}, allow],
  ['DELETE', '/api/settings/notification-preferences', {}, {}, deny],
  ['POST', '/api/settings/push/subscribe', {}, {}, allow],
  ['GET', '/api/settings/api-keys', {}, {}, deny],
  ['POST', '/api/settings/credentials', {}, {}, deny],
  // notifications, voice, assets
  ['GET', '/api/notifications/anything', {}, {}, allow],
  ['GET', '/api/notifications/endpoints', {}, {}, allow],
  ['POST', '/api/notifications/endpoints/current', {}, {}, allow],
  ['PATCH', '/api/notifications/endpoints/push/e1', {}, {}, allow],
  // The webhook sends the owner's events to an outside URL; members have no card for it.
  ['GET', '/api/notifications/webhook', {}, {}, deny],
  ['PUT', '/api/notifications/webhook', {}, {}, deny],
  ['DELETE', '/api/notifications/Webhook/', {}, {}, deny],
  ['POST', '/api/notifications/webhook/secret', {}, {}, deny],
  ['DELETE', '/api/notifications/webhook/secret', {}, {}, deny],
  ['POST', '/api/notifications/webhook/test', {}, {}, deny],
  ['POST', '/api/voice/transcribe', {}, {}, allow],
  ['POST', '/api/assets/files', {}, {}, allow],
  // file tree
  ['GET', '/api/file-tree/upload-limits', {}, {}, allow],
  ['GET', '/api/file-tree/projects/p1/files', {}, {}, project],
  ['GET', '/api/file-tree/projects/p1/files/children', {}, {}, project],
  ['GET', '/api/file-tree/projects/p1/files/search', {}, {}, project],
  ['PUT', '/api/file-tree/projects/p1/file', {}, {}, project],
  ['POST', '/api/file-tree/projects/p1/files/upload', {}, {}, project],
  ['DELETE', '/api/file-tree/projects/p1/files', {}, {}, deny],
  ['GET', '/api/file-tree/browse-filesystem', {}, {}, deny],
  ['POST', '/api/file-tree/create-folder', {}, {}, deny],
  // projects
  ['GET', '/api/projects', {}, {}, allow],
  ['GET', '/api/projects/', {}, {}, allow],
  ['GET', '/api/projects/archived', {}, {}, allow],
  ['GET', '/api/projects/p1/sessions', {}, {}, project],
  ['GET', '/api/projects/p1/taskmaster', {}, {}, project],
  ['POST', '/api/projects/create-project', {}, {}, deny],
  ['GET', '/api/projects/clone-progress', {}, {}, deny],
  ['DELETE', '/api/projects/p1', {}, {}, deny],
  ['PUT', '/api/projects/p1/rename', {}, {}, deny],
  // git
  ['GET', '/api/git/status', { project: 'p1' }, {}, project],
  ['POST', '/api/git/commit', {}, { project: 'p1' }, project],
  ['GET', '/api/git/status', {}, {}, deny],
  ['GET', '/api/git/status', { project: ['p1', 'p2'] }, {}, deny],
  // The route reads the body here, so a second id in the query must not decide.
  ['POST', '/api/git/commit', { project: 'p1' }, { project: 'p2' }, deny],
  ['POST', '/api/git/discard', {}, { project: 'p1' }, deny],
  ['POST', '/api/git/delete-untracked', {}, { project: 'p1' }, deny],
  ['POST', '/api/git/delete-branch', {}, { project: 'p1' }, deny],
  ['POST', '/api/git/revert-local-commit', {}, { project: 'p1' }, deny],
  ['POST', '/api/git/generate-commit-message', {}, { project: 'p1' }, deny],
  // Express routes ignore case and a trailing slash, so the deny rules must too.
  ['POST', '/api/git/Discard/', {}, { project: 'p1' }, deny],
  ['DELETE', '/API/File-Tree/Projects/p1/Files/', {}, {}, deny],
  // taskmaster
  ['GET', '/api/taskmaster/installation-status', {}, {}, allow],
  ['GET', '/api/taskmaster/mcp-status', {}, {}, allow],
  ['GET', '/api/taskmaster/prd-templates', {}, {}, allow],
  ['GET', '/api/taskmaster/tasks/p1', {}, {}, project],
  ['PUT', '/api/taskmaster/update-task/p1/3', {}, {}, project],
  ['GET', '/api/taskmaster/tasks', {}, {}, deny],
  // commands
  ['POST', '/api/commands/list', {}, { projectPath: '/x' }, projectPath],
  ['POST', '/api/commands/execute', {}, { context: { projectPath: '/x' } }, projectPath],
  ['POST', '/api/commands/list', {}, {}, deny],
  ['POST', '/api/commands/execute', {}, {}, deny],
  // providers: listings and catalogs
  ['GET', '/api/providers/sessions/running', {}, {}, allow],
  ['GET', '/api/providers/sessions/recent', {}, {}, allow],
  ['GET', '/api/providers/sessions/archived', {}, {}, allow],
  ['GET', '/api/providers/sessions/pinned', {}, {}, allow],
  ['GET', '/api/providers/search/sessions', { q: 'a' }, {}, allow],
  ['GET', '/api/providers/claude/models', {}, {}, allow],
  ['GET', '/api/providers/capabilities', {}, {}, allow],
  ['GET', '/api/providers/claude/capabilities', {}, {}, allow],
  ['GET', '/api/providers/claude/auth/status', {}, {}, allow],
  ['GET', '/api/providers/claude/settings-permissions', {}, {}, allow],
  // providers: session and project scoped
  ['POST', '/api/providers/sessions', {}, { projectPath: '/x', provider: 'claude' }, projectPath],
  ['POST', '/api/providers/sessions', {}, { projectPath: '/x', provider: 'codex' }, deny],
  ['POST', '/api/providers/sessions', {}, { provider: 'claude' }, deny],
  ['GET', '/api/providers/sessions/s1', {}, {}, session],
  ['PUT', '/api/providers/sessions/s1', {}, {}, session],
  ['GET', '/api/providers/sessions/s1/messages', {}, {}, session],
  ['GET', '/api/providers/sessions/s1/provider-id', {}, {}, session],
  ['GET', '/api/providers/sessions/s1/token-usage', {}, {}, session],
  ['PUT', '/api/providers/sessions/s1/pin', {}, {}, session],
  ['DELETE', '/api/providers/sessions/s1/side-questions/q1', {}, {}, session],
  ['POST', '/api/providers/sessions/s1/clear-context', {}, {}, session],
  ['POST', '/api/providers/sessions/s1/fork', {}, {}, session],
  ['GET', '/api/providers/sessions/s1/workflows/r1/agents/a1', {}, {}, session],
  ['GET', '/api/providers/claude/sessions/s1/active-model', {}, {}, session],
  ['POST', '/api/providers/claude/sessions/s1/active-model', {}, {}, session],
  ['POST', '/api/providers/claude/sessions/s1/active-effort', {}, {}, session],
  ['GET', '/api/providers/claude/skills', { workspacePath: '/x' }, {}, projectPath],
  ['GET', '/api/providers/claude/project-selection', { workspacePath: '/x' }, {}, projectPath],
  ['GET', '/api/providers/claude/skills', {}, {}, deny],
  // providers: denied
  ['DELETE', '/api/providers/sessions/s1', {}, {}, deny],
  ['POST', '/api/providers/sessions/s1/restore', {}, {}, deny],
  ['POST', '/api/providers/claude/sessions/s1/active-permission-mode', {}, {}, deny],
  ['GET', '/api/providers/claude/cli', {}, {}, deny],
  ['POST', '/api/providers/claude/cli/update', {}, {}, deny],
  ['POST', '/api/providers/claude/models', {}, {}, deny],
  ['PUT', '/api/providers/claude/models/custom-only', {}, {}, deny],
  ['POST', '/api/providers/claude/skills', { workspacePath: '/x' }, {}, deny],
  ['DELETE', '/api/providers/claude/skills/demo', {}, {}, deny],
  ['GET', '/api/providers/claude/mcp/servers', {}, {}, deny],
  ['POST', '/api/providers/mcp/servers/global', {}, {}, deny],
  // scheduled messages
  ['DELETE', '/api/scheduled-messages/m1', {}, {}, allow],
  ['GET', '/api/scheduled-messages', { sessionId: 's1' }, {}, session],
  // Without a session the route lists only the caller's own pending messages.
  ['GET', '/api/scheduled-messages', {}, {}, allow],
  ['GET', '/api/scheduled-messages', { sessionId: ['s1', 's2'] }, {}, deny],
  ['POST', '/api/scheduled-messages', {}, { sessionId: 's1' }, session],
  ['POST', '/api/scheduled-messages', {}, undefined, deny],
  // everything else
  ['GET', '/api/system/keep-awake', {}, {}, deny],
  ['GET', '/api/plugins', {}, {}, deny],
  ['GET', '/api/browser-use/sessions', {}, {}, deny],
  ['GET', '/api/worktrees', {}, {}, deny],
  ['GET', '/api/members', {}, {}, deny],
  ['PUT', '/api/members/me/password', {}, {}, allow],
  ['PUT', '/API/members/Me/Password/', {}, {}, allow],
  ['POST', '/api/members/me/password', {}, {}, deny],
  ['PUT', '/api/members/1/password', {}, {}, deny],
  ['PUT', '/api/members/1/projects', {}, {}, deny],
  ['GET', '/api/unknown', {}, {}, deny],
];

test('member requests are classified as the policy table says', () => {
  for (const [method, path, query, body, expected] of rows) {
    assert.deepEqual(
      classifyMemberRequest({ method, path, query, body }),
      expected,
      `${method} ${path} ${JSON.stringify(query)} ${JSON.stringify(body)}`,
    );
  }
});
