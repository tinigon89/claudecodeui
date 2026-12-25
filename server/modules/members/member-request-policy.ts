/**
 * What a member's HTTP request needs before it may run: nothing more, nothing
 * at all (`deny`), or access to the project or session it names.
 *
 * Consumed by the member guard, which resolves the named id against
 * `projectAccess`; exported through the barrel for later member-aware rules.
 */
export type MemberRequestDecision =
  | { kind: 'allow' }
  | { kind: 'deny' }
  | { kind: 'project'; projectId: string }
  | { kind: 'projectPath'; projectPath: string }
  | { kind: 'session'; sessionId: string };

type PolicyRequest = {
  method: string;
  /** Full URL path including `/api/...`, without the query string. */
  path: string;
  query: Record<string, unknown>;
  body: unknown;
};

/** One request, split the way the area rules read it. */
type AreaRequest = {
  method: string;
  /** Lower-cased segments after the area: express matches literals ignoring case. */
  route: string[];
  /** The same segments as sent, for the ids they carry. */
  raw: string[];
  query: Record<string, unknown>;
  body: Record<string, unknown>;
};

const allow: MemberRequestDecision = { kind: 'allow' };
const deny: MemberRequestDecision = { kind: 'deny' };

const allowOrDeny = (allowed: boolean): MemberRequestDecision => (allowed ? allow : deny);

function readRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
}

// A missing or non-string id (e.g. a repeated query parameter) is refused.
function needsProject(value: unknown): MemberRequestDecision {
  return typeof value === 'string' && value ? { kind: 'project', projectId: value } : deny;
}

function needsProjectPath(value: unknown): MemberRequestDecision {
  return typeof value === 'string' && value ? { kind: 'projectPath', projectPath: value } : deny;
}

function needsSession(value: unknown): MemberRequestDecision {
  return typeof value === 'string' && value ? { kind: 'session', sessionId: value } : deny;
}

// Express hands routes decoded parameters, so ids are decoded the same way.
function decodeSegment(segment: string | undefined): string {
  try {
    return decodeURIComponent(segment ?? '');
  } catch {
    return '';
  }
}

const isRead = (method: string) => method === 'GET';

function classifyUser({ method, route }: AreaRequest): MemberRequestDecision {
  // Writing it changes the git identity of the whole machine.
  return allowOrDeny(!(method === 'POST' && route.length === 1 && route[0] === 'git-config'));
}

// The rest of the members API is administration, which stays with the owner.
function classifyMembers({ method, route }: AreaRequest): MemberRequestDecision {
  return allowOrDeny(method === 'PUT' && route.join('/') === 'me/password');
}

function classifySettings({ method, route }: AreaRequest): MemberRequestDecision {
  if (route.length === 1 && route[0] === 'notification-preferences') {
    return allowOrDeny(method === 'GET' || method === 'PUT');
  }
  return allowOrDeny(route[0] === 'push' && route.length > 1);
}

// Members keep their own push endpoints. The webhook (Settings > Notifications
// > Webhook) posts events to a URL of the caller's choosing, and the UI offers
// it to the owner only.
function classifyNotifications({ route }: AreaRequest): MemberRequestDecision {
  return allowOrDeny(route[0] !== 'webhook');
}

function classifyFileTree({ method, route, raw }: AreaRequest): MemberRequestDecision {
  if (isRead(method) && route.length === 1 && route[0] === 'upload-limits') {
    return allow;
  }
  if (route[0] !== 'projects' || route.length < 3) {
    return deny;
  }
  // The one route that deletes files.
  if (method === 'DELETE' && route.length === 3 && route[2] === 'files') {
    return deny;
  }
  return needsProject(decodeSegment(raw[1]));
}

function classifyProjects({ method, route, raw }: AreaRequest): MemberRequestDecision {
  if (!isRead(method)) {
    return deny;
  }
  // These listings are narrowed to shared projects by their own routes.
  if (route.length === 0 || (route.length === 1 && route[0] === 'archived')) {
    return allow;
  }
  if (route.length === 2 && (route[1] === 'sessions' || route[1] === 'taskmaster')) {
    return needsProject(decodeSegment(raw[0]));
  }
  return deny;
}

// The first four destroy work. The last runs an agent in the project with every
// permission check skipped, which is outside what a member's own sessions may do.
const DENIED_GIT_ROUTES = new Set([
  'discard',
  'delete-untracked',
  'delete-branch',
  'revert-local-commit',
  'generate-commit-message',
]);

function classifyGit({ method, route, query, body }: AreaRequest): MemberRequestDecision {
  if (method === 'POST' && route.length === 1 && DENIED_GIT_ROUTES.has(route[0])) {
    return deny;
  }
  // Routes read one of the two; if they disagree, the checked id might not be the used one.
  if (query.project !== undefined && body.project !== undefined && query.project !== body.project) {
    return deny;
  }
  return needsProject(query.project ?? body.project);
}

const TASKMASTER_GLOBAL_READS = new Set(['installation-status', 'mcp-status', 'prd-templates']);

function classifyTaskmaster({ method, route, raw }: AreaRequest): MemberRequestDecision {
  if (isRead(method) && route.length === 1 && TASKMASTER_GLOBAL_READS.has(route[0])) {
    return allow;
  }
  return needsProject(decodeSegment(raw[1]));
}

function classifyCommands({ method, route, body }: AreaRequest): MemberRequestDecision {
  if (method !== 'POST' || route.length !== 1) {
    return deny;
  }
  if (route[0] === 'list') {
    return needsProjectPath(body.projectPath);
  }
  if (route[0] === 'execute') {
    return needsProjectPath(readRecord(body.context).projectPath);
  }
  return deny;
}

const SESSION_LISTINGS = new Set(['running', 'recent', 'archived', 'pinned']);
const SESSION_ACTIONS = new Set(['messages', 'provider-id', 'token-usage', 'pin', 'clear-context', 'fork']);

/** `/api/providers/sessions/...`, the session gateway. */
function classifyProviderSessions({ method, route, raw, body }: AreaRequest): MemberRequestDecision {
  if (route.length === 1) {
    // Members may only start Claude sessions.
    return method === 'POST' && body.provider === 'claude' ? needsProjectPath(body.projectPath) : deny;
  }
  if (isRead(method) && route.length === 2 && SESSION_LISTINGS.has(route[1])) {
    return allow;
  }

  const action = route[2];
  const isSessionRoute =
    (route.length === 2 && (method === 'GET' || method === 'PUT'))
    || (route.length === 3 && SESSION_ACTIONS.has(action))
    || (route.length === 4 && action === 'side-questions')
    || (route.length > 3 && action === 'workflows');
  return isSessionRoute ? needsSession(decodeSegment(raw[1])) : deny;
}

function classifyProviders(request: AreaRequest): MemberRequestDecision {
  const { method, route, raw, query } = request;
  if (route[0] === 'sessions') {
    return classifyProviderSessions(request);
  }

  const path = route.join('/');
  if (isRead(method) && (path === 'search/sessions' || path === 'capabilities' || path === 'claude/settings-permissions')) {
    return allow;
  }

  // Everything left is `/:provider/...`.
  const [, resource, third, fourth] = route;
  if (route.length === 2) {
    if (isRead(method) && (resource === 'models' || resource === 'capabilities')) {
      return allow;
    }
    if (isRead(method) && (resource === 'skills' || resource === 'project-selection')) {
      return needsProjectPath(query.workspacePath);
    }
    return deny;
  }
  if (route.length === 3) {
    return allowOrDeny(isRead(method) && resource === 'auth' && third === 'status');
  }
  if (route.length === 4 && resource === 'sessions') {
    const isModelRoute = fourth === 'active-model' && (method === 'GET' || method === 'POST');
    const isEffortRoute = fourth === 'active-effort' && method === 'POST';
    return isModelRoute || isEffortRoute ? needsSession(decodeSegment(raw[2])) : deny;
  }
  return deny;
}

function classifyScheduledMessages({ method, route, query, body }: AreaRequest): MemberRequestDecision {
  // Cancelling is limited to the caller's own messages by the route itself.
  if (route.length === 1) {
    return allowOrDeny(method === 'DELETE');
  }
  if (route.length === 0 && method === 'GET') {
    // Without a session the route lists only the caller's own pending messages.
    return query.sessionId === undefined ? allow : needsSession(query.sessionId);
  }
  if (route.length === 0 && method === 'POST') {
    return needsSession(body.sessionId);
  }
  return deny;
}

/** The member policy, one rule per `/api/<area>`. An area that is not here is refused. */
const AREA_RULES = new Map<string, (request: AreaRequest) => MemberRequestDecision>([
  ['user', classifyUser],
  ['members', classifyMembers],
  ['notifications', classifyNotifications],
  ['voice', () => allow],
  ['assets', () => allow],
  ['settings', classifySettings],
  ['file-tree', classifyFileTree],
  ['projects', classifyProjects],
  ['git', classifyGit],
  ['taskmaster', classifyTaskmaster],
  ['commands', classifyCommands],
  ['providers', classifyProviders],
  ['scheduled-messages', classifyScheduledMessages],
]);

/**
 * Decides what a member's request needs, without touching the database. Admins
 * are never classified. Consumed by the member guard.
 */
export function classifyMemberRequest({ method, path, query, body }: PolicyRequest): MemberRequestDecision {
  const segments = path.split('/').slice(1);
  // Express accepts one trailing slash on any route.
  if (segments[segments.length - 1] === '') {
    segments.pop();
  }
  const [root, area = '', ...raw] = segments;
  const rule = root?.toLowerCase() === 'api' ? AREA_RULES.get(area.toLowerCase()) : undefined;
  if (!rule) {
    return deny;
  }

  return rule({
    method: method.toUpperCase(),
    route: raw.map((segment) => segment.toLowerCase()),
    raw,
    query,
    body: readRecord(body),
  });
}
