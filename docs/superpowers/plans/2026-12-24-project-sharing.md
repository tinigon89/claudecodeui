# Project Sharing for Member Accounts — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let the admin create member accounts and share chosen projects with them; members can only see and change those projects, and their Claude sessions cannot write outside the project folder with file tools.

**Architecture:** A `role` column on `users` plus a `project_members` table. One pure request-policy function classifies every member HTTP request (default deny) and an Express guard enforces it; list endpoints filter their own results. WebSocket channels refuse members where needed, the chat path forces member run options, and the Claude runtime turns those options into SDK settings. The frontend reads `role` from `/api/auth/user` to hide what members cannot use and adds an admin-only Members settings tab.

**Tech Stack:** Node 22, Express, better-sqlite3, `node:test` via tsx (server), React + Vite + vitest (client), Claude Agent SDK.

**Spec:** `docs/superpowers/specs/2026-12-24-project-sharing-design.md`

## Global Constraints

- Backend code follows `.agents/skills/backend-module-standards/SKILL.md`; frontend code follows `.agents/skills/frontend-module-standards/SKILL.md` (read both before the first task of each side).
- Existing accounts become `admin`; nothing changes for admins.
- `users.role` values: `'admin' | 'member'`; default `'admin'`.
- Member Claude sessions: `cwd = session.project_path`, permission mode `acceptEdits`, `settings.permissions.blockWritesOutsideWorkingDirectories = true`, no `--chrome`, client `toolsSettings` ignored, provider `claude` only.
- Member Claude sessions keep `settingSources = ['project', 'user', 'local']` and the admin's MCP config (admin's decision).
- Password rules for members match registration: username ≥ 3 chars, password ≥ 6 chars.
- Members get 403 with `code: 'MEMBER_FORBIDDEN'` for anything the policy does not allow.
- The app has no Vietnamese locale; new strings go in `src/modules/i18n/locales/en/*.json` only (fallback for other locales).
- Server tests: `npx tsx --tsconfig server/tsconfig.json --test <file>`. Client tests: `npx vitest run <file>`. Known pre-existing failures/hangs on this Windows machine (agent-run-registration, agent.routes, projects.db.integration createProjectPath, file-tree.service temp dir, git-branch-diff untracked, project-management conflict, opencode-*, provider-abort-notifications, file-tree.upload-limits) are not caused by this work.
- Commit after every task with a conventional message ending in `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. A member's JWT stays valid after the admin locks or deletes them: the next request must be refused (lookup is per request, `is_active = 1`).
2. A project shared with a member is later deleted or its path changes: member must simply lose it, no crash (`ON DELETE CASCADE`, filters tolerate missing rows).
3. A member opens a session URL of an unshared project directly (deep link, old tab): chat frames and history must be refused, not partially shown.
4. A member sends `options.cwd`, `permissionMode: 'bypassPermissions'` or `toolsSettings.skipPermissions` crafted by hand: server ignores them.
5. The admin deletes their own account or demotes the last admin: must be impossible (the members API only manages `role = 'member'` rows).

Tests for these lines are in Tasks 1, 3, 4 and 6.

---

### Task 1: Data model — roles and project membership

**Files:**
- Modify: `server/modules/database/schema.ts` (users table gets `role`; new `PROJECT_MEMBERS_TABLE_SCHEMA_SQL`)
- Modify: `server/modules/database/migrations.ts` (`runMigrations`: add `role` column, create `project_members` after projects/sessions rebuilds)
- Modify: `server/modules/database/repositories/users.ts`
- Create: `server/modules/database/repositories/project-members.db.ts`
- Modify: `server/modules/database/index.ts` (export `projectMembersDb` with consumer comment)
- Modify: `server/shared/types.ts` (add `UserRole`)
- Test: `server/modules/database/tests/project-members.db.integration.test.ts`

**Interfaces:**
- Produces:
  - `export type UserRole = 'admin' | 'member'` in `server/shared/types.ts`
  - `userDb.getUserById(id)` and `getFirstUser()` now also return `role: UserRole`
  - `userDb.createUser(username, passwordHash, role?: UserRole)` (default `'admin'`)
  - `userDb.listMembers(): Array<{ id; username; created_at; last_login; is_active: boolean }>` (only `role = 'member'`)
  - `userDb.getMemberById(id)` (any `is_active`, only members) → same shape or `undefined`
  - `userDb.setMemberActive(id, active: boolean): boolean`, `userDb.setMemberPassword(id, hash): boolean`, `userDb.deleteMember(id): boolean`, `userDb.setPasswordHash(id, hash): void` — the `*Member*` methods touch only `role = 'member'` rows and return whether a row changed
  - `projectMembersDb.listProjectIds(userId): string[]`, `projectMembersDb.setProjectIds(userId, projectIds: string[]): void` (replace in one transaction, ignore unknown ids), `projectMembersDb.hasProject(userId, projectId): boolean`, `projectMembersDb.listProjectPaths(userId): string[]` (join `projects`)

- [ ] **Step 1: Write the failing tests** (use the `withIsolatedDatabase` pattern from `server/modules/providers/tests/sessions.service.test.ts:14`)
  - `existing users become admins after migration`: create a user with the old 2-arg `createUser`, assert `getUserById(id).role === 'admin'`.
  - `members are listed separately from admins`: create admin + member, assert `listMembers()` has only the member.
  - `member mutations never touch an admin row`: `setMemberActive(adminId,false)`, `deleteMember(adminId)` return `false`; admin still active.
  - `a locked member is no longer returned by getUserById`: `setMemberActive(memberId,false)` → `getUserById(memberId) === undefined`.
  - `project membership is replaced as a set and follows project deletion`: create projects A,B via `projectsDb.createProjectPath`; `setProjectIds(m,[A,B,'unknown'])` → `listProjectIds` = [A,B]; `setProjectIds(m,[B])` → [B]; delete project B row → `listProjectIds(m)` = []; `hasProject` matches; `listProjectPaths` returns B's path while it exists.
  - `deleting a member removes their memberships` (FK cascade).
- [ ] **Step 2: Run, expect FAIL** — `npx tsx --tsconfig server/tsconfig.json --test server/modules/database/tests/project-members.db.integration.test.ts` → fails (no `projectMembersDb`, no `role`).
- [ ] **Step 3: Implement.** Schema: `role TEXT NOT NULL DEFAULT 'admin'` in the users DDL; migration `addColumnToTableIfNotExists(db,'users',userColumnNames,'role',"TEXT NOT NULL DEFAULT 'admin'")`. `project_members(user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE, created_at DATETIME DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY(user_id, project_id))` plus index on `project_id`. Check `getConnection()` enables `foreign_keys`; if not, delete memberships explicitly in `deleteMember` and in the project delete path used by `projectsDb`.
- [ ] **Step 4: Run, expect PASS**, plus `server/modules/database/tests/*.ts` still green (except the known `createProjectPath` failure).
- [ ] **Step 5: Commit** `feat(database): user roles and project membership`.

### Task 2: Role on the authenticated user

**Files:**
- Modify: `server/modules/auth/auth.middleware.ts` (`authenticateWebSocket` returns `role`)
- Modify: `server/modules/websocket/services/websocket-auth.service.ts` (keep `role` on `request.user`)
- Modify: the `AuthenticatedWebSocketRequest` type (find with `grep -rn "AuthenticatedWebSocketRequest =" server`) to include `role?: UserRole`
- Test: `server/modules/auth/tests/` (add to the existing auth test file, or create `auth-role.test.ts`)

**Interfaces:**
- Consumes: Task 1 `getUserById` with `role`.
- Produces: HTTP `req.user.role: UserRole`; WebSocket `request.user = { userId, username, role }`; `GET /api/auth/user` returns `{ user: { id, username, created_at, last_login, role } }`.

- [ ] **Step 1: Failing tests**: `authenticateWebSocket(validMemberToken)` deep-equals `{ userId, username, role: 'member' }`; a token for a locked member returns `null`; `GET /api/auth/user` with a member token includes `role: 'member'` (use the route-test style already in `server/modules/auth/tests`).
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement** (HTTP side needs no code beyond Task 1's query change; add `role` to the WebSocket return and to platform-mode objects).
- [ ] **Step 4: Run, expect PASS.**
- [ ] **Step 5: Commit** `feat(auth): carry the user's role on requests and sockets`.

### Task 3: Member access policy and guard

**Files:**
- Create: `server/modules/members/project-access.service.ts`
- Create: `server/modules/members/member-request-policy.ts`
- Create: `server/modules/members/member-guard.middleware.ts`
- Create: `server/modules/members/index.ts`
- Modify: `server/index.ts:173-220` (insert `memberGuard` after `parseAuthenticatedBody` on every authenticated `/api/*` mount)
- Test: `server/modules/members/tests/member-request-policy.test.ts`, `server/modules/members/tests/member-guard.test.ts`

**Interfaces:**
- Consumes: `req.user.role`, `projectMembersDb`, `projectsDb`, `sessionsDb`.
- Produces (barrel exports, each with a consumer comment):
  - `projectAccess.isMember(user: { role?: UserRole } | null | undefined): boolean`
  - `projectAccess.canAccessProjectId(user, projectId: string): boolean`
  - `projectAccess.canAccessProjectPath(user, projectPath: string): boolean` (compare with the same normalization `projectsDb` uses for `project_path`)
  - `projectAccess.canAccessSession(user, sessionId: string): boolean` (via `sessionsDb.getSessionById(id)?.project_path`; unknown session → `false` for members)
  - `projectAccess.filterByProjectPath<T>(user, items: T[], getPath: (item: T) => string | null | undefined): T[]` (admins get `items` unchanged)
  - `type MemberRequestDecision = { kind: 'allow' } | { kind: 'deny' } | { kind: 'project'; projectId: string } | { kind: 'projectPath'; projectPath: string } | { kind: 'session'; sessionId: string }`
  - `classifyMemberRequest(req: { method: string; path: string; query: Record<string, unknown>; body: unknown }): MemberRequestDecision` — `path` is the full URL path including `/api/...`, no query string
  - `memberGuard: RequestHandler` — admins → `next()`; members → classify, resolve, `next()` or `403 { error, code: 'MEMBER_FORBIDDEN' }`

Policy table for members (everything not listed → `deny`; a decision that needs an id that is missing → `deny`):

| Prefix | Allow | Project / session scoped | Deny explicitly |
|---|---|---|---|
| `/api/user/*` | all | | |
| `/api/settings` | `notification-preferences` GET/PUT, `push/*` | | `api-keys*`, `credentials*` |
| `/api/notifications/*`, `/api/voice/*`, `/api/assets/*` | all | | |
| `/api/file-tree` | GET `/upload-limits` | `/projects/:projectId/*` → project | DELETE `/projects/:projectId/files`, `/browse-filesystem`, `/create-folder` |
| `/api/projects` | GET `/`, GET `/archived` (route filters) | GET `/:projectId/sessions`, GET `/:projectId/taskmaster` → project | everything else |
| `/api/git` | | all others → project from `query.project ?? body.project` | POST `/discard`, `/delete-untracked`, `/delete-branch`, `/revert-local-commit` |
| `/api/taskmaster` | GET `/installation-status`, `/mcp-status`, `/prd-templates` | other paths → project = 2nd path segment | |
| `/api/commands` | | POST `/list` → projectPath `body.projectPath`; POST `/execute` → projectPath `body.context.projectPath` | |
| `/api/providers` | GET `/sessions/running`, `/sessions/recent`, `/sessions/archived`, `/sessions/pinned`, `/search/sessions` (routes filter); GET `/:provider/models`, `/capabilities`, `/:provider/capabilities`, `/:provider/auth/status`, `/claude/settings-permissions` | POST `/sessions` → projectPath `body.projectPath` **and** `body.provider === 'claude'` (else deny); `/sessions/:sessionId` GET/PUT and its sub-paths `messages`, `provider-id`, `token-usage`, `pin`, `side-questions/*`, `clear-context`, `fork`, `workflows/*` → session; `/:provider/sessions/:sessionId/active-model` GET/POST and `active-effort` POST → session; GET `/:provider/skills`, `/:provider/project-selection` → projectPath `query.workspacePath` | DELETE `/sessions/:sessionId`, POST `/sessions/:sessionId/restore`, POST `.../active-permission-mode`, `cli*`, models writes, skills writes, `mcp*` |
| `/api/scheduled-messages` | DELETE `/:id` | GET → session `query.sessionId`; POST → session `body.sessionId` | |
| `/api/system`, `/api/plugins`, `/api/browser-use`, `/api/worktrees`, `/api/members` (except Task 4's `/me/password`) | | | all |

- [ ] **Step 1: Failing policy tests** — one table-driven test, `member requests are classified as the policy table says`, with at least one row per table line above (e.g. `['DELETE','/api/file-tree/projects/p1/files',{}, {}, {kind:'deny'}]`, `['GET','/api/git/status',{project:'p1'},{}, {kind:'project',projectId:'p1'}]`, `['POST','/api/providers/sessions',{}, {projectPath:'/x',provider:'codex'}, {kind:'deny'}]`, `['GET','/api/system/keep-awake',{},{}, {kind:'deny'}]`, `['GET','/api/unknown',{},{}, {kind:'deny'}]`).
- [ ] **Step 2: Failing guard tests** (isolated DB; member shares project A only): `an admin passes every request untouched`; `a member reaches a shared project` (200 via a stub `next`); `a member is refused an unshared project with MEMBER_FORBIDDEN`; `a member is refused a session of an unshared project, and an unknown session`; `a member locked after login is refused` is covered by Task 2's lookup — assert here that `req.user` missing → 401 is left to `authenticateToken` (guard only runs after it).
- [ ] **Step 3: Run both, expect FAIL.**
- [ ] **Step 4: Implement** the three files and mount `memberGuard` in `server/index.ts` on every `app.use('/api/<x>', authenticateToken, parseAuthenticatedBody, ...)` line (not on `/api/auth`, `/api/browser-use-mcp`, `/api/agent`).
- [ ] **Step 5: Run, expect PASS.**
- [ ] **Step 6: Commit** `feat(members): request policy and guard for member accounts`.

### Task 4: Members admin API and own-password change

**Files:**
- Create: `server/modules/members/members.service.ts`, `server/modules/members/members.routes.ts`, `server/modules/members/members.module.ts` (follow `server/modules/voice/voice.module.ts` shape)
- Modify: `server/modules/members/index.ts`, `server/index.ts` (mount `/api/members` with `authenticateToken, parseAuthenticatedBody, memberGuard`)
- Modify: `server/modules/members/member-request-policy.ts` (allow PUT `/api/members/me/password`)
- Test: `server/modules/members/tests/members.routes.test.ts`

**Interfaces:**
- Consumes: Task 1 `userDb.*Member*`, `projectMembersDb`; bcrypt usage as in `server/modules/auth/auth.service.ts`.
- Produces endpoints (admin only unless noted; route returns 403 `ADMIN_ONLY` for a non-admin as a second check):
  - `GET /api/members` → `{ members: Array<{ id, username, isActive, createdAt, lastLogin, projectIds: string[] }> }`
  - `POST /api/members` `{ username, password }` → 201 `{ member }`; 400 on short credentials; 409 `USERNAME_TAKEN`
  - `PATCH /api/members/:id` `{ isActive?: boolean, password?: string }` → `{ member }`; 404 if not a member
  - `DELETE /api/members/:id` → 204; 404 if not a member
  - `PUT /api/members/:id/projects` `{ projectIds: string[] }` → `{ member }` (unknown ids dropped)
  - `PUT /api/members/me/password` `{ currentPassword, newPassword }` (any signed-in user) → 204; 400 wrong current password or short new one

- [ ] **Step 1: Failing route tests**: create → list shows it with `projectIds: []`; duplicate username → 409; short password → 400; `PATCH isActive:false` then the member's token is refused by `authenticateToken` (Review Focus 1); `PATCH/DELETE` on the admin's own id → 404 (Review Focus 5); `PUT projects` sets and replaces; a member token calling `GET /api/members` → 403; `me/password` works for a member and rejects a wrong current password.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement** (route parses/validates, service does the work).
- [ ] **Step 4: Run, expect PASS.**
- [ ] **Step 5: Commit** `feat(members): admin API to manage members and their projects`.

### Task 5: Filter lists for members

**Files:**
- Modify: `server/modules/projects/projects.routes.ts:61-85` (GET `/`, GET `/archived`)
- Modify: `server/modules/providers/provider.routes.ts:989-1015, 1172` (running, recent, archived, pinned, search)
- Test: `server/modules/members/tests/member-list-filtering.test.ts` (route-level, isolated DB)

**Interfaces:**
- Consumes: `projectAccess.filterByProjectPath`, `sessionsDb.getSessionById`.
- Produces: the same response shapes, with only rows whose project the member can access. For entries that only carry `sessionId` (running sessions), resolve the path with `sessionsDb.getSessionById(entry.sessionId)?.project_path`.

- [ ] **Step 1: Failing tests**: with projects A (shared) and B (not), sessions in both: member `GET /api/projects` returns only A; `GET /api/providers/sessions/recent` returns only A's sessions; `running` hides B's; `search/sessions` hides B's; admin sees both everywhere.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement** by calling `projectAccess.filterByProjectPath(req.user, ...)` in each route before responding (paginated endpoints: filter the page; totals for members may be approximate — note it in a comment).
- [ ] **Step 4: Run, expect PASS.**
- [ ] **Step 5: Commit** `feat(members): members only see shared projects and their sessions`.

### Task 6: WebSocket rules for members

**Files:**
- Modify: `server/modules/websocket/services/websocket-server.service.ts:96-128` (refuse `/shell`, `/assistant-ws`, `/plugin-ws/*` for members: `ws.close(4403, 'member-forbidden')`)
- Modify: `server/modules/websocket/services/websocket-state.service.ts` (`connectedClientUsers: WeakMap<WebSocket, { userId; role }>`; `broadcastToConnectedClients(payload, canReceive?: (client: WebSocket) => boolean)`)
- Modify: `server/modules/websocket/services/chat-websocket.service.ts` (`handleChatConnection` records the user; frames carrying `sessionId` from a member go through `projectAccess.canAccessSession`, else `sendProtocolError(ws,'MEMBER_FORBIDDEN',...)`; the run builder applies member overrides)
- Modify: `server/modules/websocket/services/session-upsert-broadcast.service.ts` (pass a `canReceive` that lets members get only events of accessible projects)
- Test: `server/modules/websocket/tests/member-websocket.test.ts`

**Interfaces:**
- Consumes: `request.user.role` (Task 2), `projectAccess` (Task 3).
- Produces: `applyMemberRunOptions(runtimeOptions: AnyRecord, session: { project_path: string | null }): AnyRecord` (module-private in `chat-websocket.service.ts`): sets `cwd` and `projectPath` to `session.project_path`, `permissionMode: 'acceptEdits'`, deletes `toolsSettings`, `skipPermissions`, sets `memberRestricted: true`. Also: a member's run on a session whose `provider !== 'claude'` is refused with `MEMBER_FORBIDDEN`. Applies to `chat.send`, `chat.edit-send` and `runDetachedChatTurn` when the run's `userId` is a member.

- [ ] **Step 1: Failing tests**: `applyMemberRunOptions` ignores client `cwd: 'C:/'`, `permissionMode: 'bypassPermissions'`, `toolsSettings.skipPermissions: true` (Review Focus 4); a member `chat.subscribe` / `chat.send` on an unshared session gets `MEMBER_FORBIDDEN` (Review Focus 3); a member connection to `/shell` is closed with 4403; an admin's chat options pass through untouched; session-upsert for project B is not delivered to a member socket but is to an admin socket.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run, expect PASS**, and rerun `server/modules/websocket/tests/*.ts`.
- [ ] **Step 5: Commit** `feat(members): websocket rules and forced run options for members`.

### Task 7: Claude runtime honours `memberRestricted`

**Files:**
- Modify: `server/modules/providers/list/claude/claude-runtime.provider.ts` (`mapCliOptionsToSDK`, around the `CLAUDE_IN_CHROME` block added in commit `58a0980f`)
- Test: `server/modules/providers/tests/claude-sdk-env.test.ts`

**Interfaces:**
- Consumes: `options.memberRestricted === true` from Task 6.
- Produces: when set — `sdkOptions.permissionMode = 'acceptEdits'` (even if `toolsSettings` or `permissionMode` say otherwise), `sdkOptions.settings.permissions.blockWritesOutsideWorkingDirectories = true` (merged with any existing `settings`, e.g. ultracode), no `chrome` in `extraArgs` even with `CLAUDE_IN_CHROME=1`; `settingSources` unchanged.

- [ ] **Step 1: Failing tests**: `member sessions block writes outside the project and run in acceptEdits` (`mapCliOptionsToSDK({ memberRestricted: true, permissionMode: 'bypassPermissions', toolsSettings: { skipPermissions: true } })`); `member sessions never get Claude in Chrome` (with `CLAUDE_IN_CHROME=1`); `member settings keep ultracode settings` (with effort that triggers ultracode, both keys present); `admin sessions are unchanged` (no `permissions` key added).
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run, expect PASS.**
- [ ] **Step 5: Commit** `feat(claude): restrict member sessions to their project folder`.

### Task 8: Frontend — hide what members cannot use

**Files:**
- Modify: `src/modules/auth/context/AuthContext.tsx` (`AuthUser.role?: 'admin' | 'member'`), `src/modules/auth/index.ts` (export `useIsMember`)
- Create: `src/modules/auth/hooks/useIsMember.ts`
- Modify: `src/modules/project-workspace/WorkspaceTabs.tsx` (no `shell`, no `browser` for members)
- Modify: `src/modules/settings/SettingsSidebar.tsx` (members see `appearance`, `git`, `voice`, `notifications`, `about`)
- Modify: `src/modules/sidebar/SidebarProjectItem.tsx`, `src/modules/sidebar/hooks/useSidebarController.ts`, `src/modules/sidebar/SidebarModals.tsx` (no create/delete/archive/rename/star for members)
- Modify: `src/modules/file-tree/hooks/useFileTreeOperations.ts` and the menu that calls delete (no delete for members)
- Modify: `src/modules/git-panel/changes/ChangesView.tsx`, `FileChangeItem.tsx`, `GitPanel.tsx`, `GitViewTabs.tsx` (no discard, delete-untracked, delete-branch, revert, worktrees tab for members)
- Modify: `src/modules/chat/composer/ComposerPermissionMenu.tsx` (members: only `acceptEdits`, menu disabled)
- Modify: provider selection (`src/modules/chat/transcript/ProviderSelectionEmptyState.tsx` and where the provider list is built) to offer only Claude to members
- Modify: `src/shared/api.ts:244` caller — skip `migrate-legacy-stars` for members
- Test: `src/modules/auth/hooks/useIsMember.test.ts`, plus one render test per touched component that already has a test file (e.g. WorkspaceTabs, SettingsSidebar): member does not see the hidden entries, admin does

**Interfaces:**
- Consumes: `GET /api/auth/user` `role` (Task 2).
- Produces: `useIsMember(): boolean` (false while user is loading or role is missing).

- [ ] **Step 1: Failing tests** (`useIsMember` true only for `role: 'member'`; WorkspaceTabs hides shell/browser for a member; SettingsSidebar shows exactly the five member items).
- [ ] **Step 2: Run, expect FAIL** — `npx vitest run src/modules/auth src/modules/project-workspace src/modules/settings`.
- [ ] **Step 3: Implement** the gating at each listed point.
- [ ] **Step 4: Run, expect PASS**, then `npm run typecheck` and `npx oxlint src/`.
- [ ] **Step 5: Commit** `feat(members): hide admin-only controls from members`.

### Task 9: Frontend — Members settings tab and own password

**Files:**
- Create: `src/modules/settings/tabs/members-settings/MembersSettingsTab.tsx` (+ small components/hook in the same folder as needed)
- Modify: `src/modules/settings/SettingsSidebar.tsx`, `src/modules/settings/Settings.tsx`, `src/modules/settings/hooks/useSettingsController.ts` (`members` tab, admin only)
- Modify: `src/shared/api.ts` (members endpoints + `me/password`)
- Modify: `src/modules/i18n/locales/en/settings.json`
- Modify: an existing personal tab (Appearance or About) to add "Change password" for every user
- Test: `src/modules/settings/tabs/members-settings/MembersSettingsTab.test.tsx`

**Interfaces:**
- Consumes: Task 4 endpoints; project list from the existing projects API.
- Produces: admin UI — list (username, active badge, last login), add form (username, password), per member: lock/unlock, reset password, delete (with confirm in-app, not `window.confirm`), project checkboxes saved with `PUT /api/members/:id/projects`.

- [ ] **Step 1: Failing test**: renders members from a mocked API, adding a member calls `POST /api/members`, toggling a project calls `PUT /api/members/:id/projects` with the new set.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run, expect PASS**, `npm run typecheck`, `npx oxlint src/`.
- [ ] **Step 5: Commit** `feat(settings): members tab to share projects`.

### Task 10: Claude-specific permission mode descriptions

**Files:**
- Modify: `src/modules/chat/composer/ComposerPermissionMenu.tsx:164`
- Modify: `src/modules/i18n/locales/en/chat.json` (new `claude.descriptions.*`)
- Test: existing or new `ComposerPermissionMenu` test

**Interfaces:**
- Consumes: the menu's `providerLabel`/provider prop (add a `provider` prop if only the label is available).
- Produces: for Claude, descriptions — `default`: "Asks before editing files or running commands."; `acceptEdits`: "Edits files in this project without asking. Commands still ask first. No sandbox on Windows."; `auto`: "A classifier approves or denies each action."; `bypassPermissions`: "Runs everything without asking, anywhere on this computer. Use with caution."; `plan`: "Plans only; makes no changes." Codex keeps `codex.descriptions.*`.

- [ ] **Step 1: Failing test**: the Claude menu shows the Claude `acceptEdits` text, the Codex menu the Codex one.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run, expect PASS.**
- [ ] **Step 5: Commit** `fix(chat): describe Claude's permission modes, not Codex's`.

### Task 11: End-to-end check and build

- [ ] **Step 1:** `npm run typecheck`, `npx oxlint src/ server/`, server tests in chunks (`git ls-files 'server/**/*.test.ts' | grep -v -e provider-abort-notifications -e file-tree.upload-limits | xargs -n 25 npx tsx --tsconfig server/tsconfig.json --test --test-timeout=60000`), `npx vitest run`. Only the known pre-existing failures may remain.
- [ ] **Step 2:** `npm run build`.
- [ ] **Step 3: Manual check** (a dev server on another port, e.g. `SERVER_PORT=3011 VITE_PORT=5183 npm run dev` with a throwaway `DATABASE_PATH`, so the user's running CloudCLI is untouched): admin creates member `test-member`, shares one project; in a second browser profile/incognito the member sees only that project, has no Shell/Browser/admin settings, can chat; asking Claude to create a file outside the project is refused; file delete and git discard are absent; locking the member logs them out on the next request.
- [ ] **Step 4:** Commit any fixes; report results.
