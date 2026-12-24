import path from 'node:path';

import { projectsDb, sessionsDb } from '@/modules/database/index.js';
import { projectAccess } from '@/modules/members/index.js';
import { generateDisplayName } from '@/modules/projects/index.js';
import {
  broadcastToConnectedClients,
  connectedClientUsers,
} from '@/modules/websocket/services/websocket-state.service.js';
import type { RealtimeClientConnection, SessionUpsertedEvent } from '@/shared/types.js';

/**
 * The single producer of the `session_upserted` delta.
 *
 * The event carries everything a sidebar needs to upsert a session in place
 * (its summary plus the owning project's metadata), so clients never refetch
 * the whole project list because one transcript changed on disk.
 *
 * It used to be built in two places — the on-disk sessions watcher and the
 * chat run registry — and only the registry's copy set `providerSessionId`.
 * That field is how the client notices a row it is showing has been merged
 * into its canonical app-session row, so a merge announced by any other path
 * left a stale duplicate in the sidebar. One builder, one shape.
 */
async function buildSessionUpsertedEvent(
  sessionIdOrProviderSessionId: string,
): Promise<SessionUpsertedEvent | null> {
  // Resolving by provider id first covers the watcher, which only ever sees
  // the id written in the transcript. For a row where the two ids are equal
  // — legacy rows, and any session indexed from disk before its mapping
  // existed — both lookups land on the same row anyway.
  const row = sessionsDb.getSessionByProviderSessionId(sessionIdOrProviderSessionId)
    ?? sessionsDb.getSessionById(sessionIdOrProviderSessionId);
  if (!row || row.isArchived) {
    return null;
  }

  const projectPath = row.project_path;
  const project = projectPath ? projectsDb.getProjectPath(projectPath) : null;
  const displayName = project?.custom_project_name?.trim()
    ? project.custom_project_name
    : await generateDisplayName(path.basename(projectPath ?? '') || (projectPath ?? ''), projectPath);

  return {
    kind: 'session_upserted',
    sessionId: row.session_id,
    providerSessionId: row.provider_session_id ?? null,
    // The column is a plain TEXT and typed as `string` on the row, but only
    // provider adapters ever write it.
    provider: row.provider as SessionUpsertedEvent['provider'],
    session: {
      id: row.session_id,
      summary: row.custom_name || '',
      messageCount: 0,
      lastActivity: row.updated_at ?? row.created_at ?? new Date().toISOString(),
      forkedFromSessionId: row.forked_from_session_id ?? null,
      forkAncestors: row.forked_from_session_id ? sessionsDb.getForkAncestors(row.session_id) : [],
    },
    project: project
      ? {
        projectId: project.project_id,
        path: project.project_path,
        fullPath: project.project_path,
        displayName,
        isStarred: Boolean(project.isStarred),
      }
      : null,
    timestamp: new Date().toISOString(),
  };
}

/**
 * Which sockets may hear about a session of `projectPath`: every admin, and
 * the members the project is shared with. An event with no project reaches
 * admins only.
 */
function canReceiveProjectEvent(projectPath: string | null) {
  return (client: RealtimeClientConnection): boolean => {
    const user = connectedClientUsers.get(client);
    if (!projectAccess.isMember(user)) {
      return true;
    }
    return projectPath !== null && projectAccess.canAccessProjectPath(user, projectPath);
  };
}

/** Announces one session. Used by the chat run registry when a run reports its provider-native id. */
export async function broadcastSessionUpserted(sessionIdOrProviderSessionId: string): Promise<void> {
  const event = await buildSessionUpsertedEvent(sessionIdOrProviderSessionId);
  if (event) {
    broadcastToConnectedClients(JSON.stringify(event), canReceiveProjectEvent(event.project?.path ?? null));
  }
}

/**
 * Announces a batch of sessions. Used by the providers module's sessions
 * watcher, whose debounced flush can carry dozens of ids at once — the client
 * set is walked once per project in the batch rather than once per session.
 */
export async function broadcastSessionUpsertedBatch(
  sessionIds: Iterable<string>,
): Promise<void> {
  // Grouped by project so each group goes only to the sockets allowed to see
  // it; the client set is walked once per project in the batch.
  const payloadsByProject = new Map<string | null, string[]>();
  for (const sessionId of sessionIds) {
    const event = await buildSessionUpsertedEvent(sessionId);
    if (event) {
      const projectPath = event.project?.path ?? null;
      const group = payloadsByProject.get(projectPath) ?? [];
      group.push(JSON.stringify(event));
      payloadsByProject.set(projectPath, group);
    }
  }

  for (const [projectPath, payloads] of payloadsByProject) {
    broadcastToConnectedClients(payloads, canReceiveProjectEvent(projectPath));
  }
}

/** @internal Exported for the broadcast tests, which assert the payload shape directly. */
export { buildSessionUpsertedEvent };
