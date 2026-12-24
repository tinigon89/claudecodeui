import type { AssistantOutcome } from '@/shared/types.js';

/** Used by the Assistant module's service and tests: one approval request as a provider runtime lists it. */
export type MonitorPendingApproval = {
  requestId: string;
  toolName: string;
  input: unknown;
  receivedAt: number;
};

type RunningEntry = { sessionId: string; startedAt: number; background?: boolean; tasks?: Array<{ taskType: string }> };

type MonitorDependencies = {
  listRunning(): Promise<RunningEntry[]>;
  listPendingApprovals(sessionId: string): MonitorPendingApproval[];
  /** How the session's last app-driven turn ended; null when the app drove none. */
  readRunResult(sessionId: string): { exitCode: number; aborted: boolean; completedAt: number } | null;
  /** Whether a session working outside the app left the list without being idle, e.g. to ask for approval. */
  isStillOpenElsewhere(sessionId: string): Promise<boolean>;
  /** How a turn the app did not drive ended; `stopped` by the user. */
  readOutsideEnding(sessionId: string): Promise<AssistantOutcome | 'stopped'>;
  isIgnored(sessionId: string): boolean;
  onFinished(event: { sessionId: string; outcome: AssistantOutcome }): void;
  onApprovalRequested(event: { sessionId: string } & MonitorPendingApproval): void;
  onChange(): void;
};

type MonitorSnapshot = {
  running: Array<{ sessionId: string; startedAt: number; background: boolean }>;
  waiting: Array<{ sessionId: string } & MonitorPendingApproval>;
};

/** One stretch of work. `seenAt` separates its own run result from an older run's. */
type Activity = { startedAt: number; background: boolean; seenAt: number };

/**
 * Whether a session's turn is over and only commands it started, such as a dev
 * server, are left. It waits for the user like any finished session, and the
 * command may never end. One that does report back shows as a turn of its own.
 */
function hasOnlyCommandsLeft(entry: RunningEntry): boolean {
  return entry.background === true
    && Boolean(entry.tasks?.length)
    && entry.tasks!.every((task) => task.taskType === 'local_bash');
}

/** A subscriber's failure must not cost the other sessions their report. */
function notify(callback: () => void): void {
  try {
    callback();
  } catch (error) {
    console.error('[Assistant] Monitor subscriber failed', { error: error instanceof Error ? error.message : String(error) });
  }
}

/**
 * Used by the Assistant module: compares the running sessions with the previous
 * look to notice what finished and what newly asks for approval. Polling is the
 * only way to see sessions that work outside the app; `settle` adds the runs
 * the app drives, however short.
 */
export function createAssistantMonitor(deps: MonitorDependencies) {
  const active = new Map<string, Activity>();
  // Kept until a listing succeeds, so a settle during a failed one is not lost.
  const settled = new Set<string>();
  const announcedApprovals = new Set<string>();
  let waiting: MonitorSnapshot['waiting'] = [];
  let lastPublished = '';
  let currentTick: Promise<void> | null = null;
  let nextTick: Promise<void> | null = null;

  const snapshot = (): MonitorSnapshot => ({
    running: Array.from(active, ([sessionId, { startedAt, background }]) => ({ sessionId, startedAt, background })),
    waiting: [...waiting],
  });

  /** Reports a session that left the running list, or keeps it when it only paused. */
  const closeActivity = async (sessionId: string): Promise<void> => {
    const activity = active.get(sessionId);
    const latest = deps.readRunResult(sessionId);
    const result = latest && (!activity || latest.completedAt >= activity.seenAt) ? latest : null;

    let ending: AssistantOutcome | 'stopped';
    if (result) {
      ending = result.aborted ? 'stopped' : result.exitCode === 0 ? 'completed' : 'failed';
    } else {
      if (await deps.isStillOpenElsewhere(sessionId)) {
        return;
      }
      ending = await deps.readOutsideEnding(sessionId);
    }
    active.delete(sessionId);
    if (ending !== 'stopped') {
      notify(() => deps.onFinished({ sessionId, outcome: ending }));
    }
  };

  const look = async (): Promise<void> => {
    let listed: RunningEntry[];
    try {
      listed = await deps.listRunning();
    } catch (error) {
      // An empty list would read as "everything finished", so keep the last state.
      console.warn('[Assistant] Could not list running sessions', { error: error instanceof Error ? error.message : String(error) });
      return;
    }

    const now = Date.now();
    const running = new Map(listed
      .filter((entry) => !deps.isIgnored(entry.sessionId) && !hasOnlyCommandsLeft(entry))
      .map((entry) => [entry.sessionId, entry]));
    const settledNow = [...settled];
    settled.clear();

    for (const [sessionId, entry] of running) {
      const known = active.get(sessionId);
      if (known) {
        known.background = entry.background === true;
        continue;
      }
      // First seen after its run already completed (a lingering process, or work
      // it left behind): count from that completion so the result still applies.
      const completedAt = settledNow.includes(sessionId) ? deps.readRunResult(sessionId)?.completedAt : undefined;
      active.set(sessionId, {
        startedAt: entry.startedAt,
        background: entry.background === true,
        seenAt: Math.min(now, completedAt ?? now),
      });
    }

    const candidates = new Set([...active.keys(), ...settledNow]);
    for (const sessionId of candidates) {
      if (running.has(sessionId)) {
        continue;
      }
      if (deps.isIgnored(sessionId)) {
        active.delete(sessionId);
        continue;
      }
      try {
        await closeActivity(sessionId);
      } catch (error) {
        // Unknown is not finished: an active session is looked at again next tick.
        console.warn('[Assistant] Could not check a session', { sessionId, error: error instanceof Error ? error.message : String(error) });
      }
    }

    waiting = Array.from(active.keys()).flatMap((sessionId) =>
      deps.listPendingApprovals(sessionId).map((request) => ({ sessionId, ...request })));
    const pendingIds = new Set(waiting.map((request) => request.requestId));
    for (const requestId of announcedApprovals) {
      if (!pendingIds.has(requestId)) {
        announcedApprovals.delete(requestId);
      }
    }
    for (const request of waiting) {
      if (!announcedApprovals.has(request.requestId)) {
        announcedApprovals.add(request.requestId);
        notify(() => deps.onApprovalRequested(request));
      }
    }

    const published = JSON.stringify([
      Array.from(active, ([sessionId, { startedAt, background }]) => [sessionId, startedAt, background]),
      [...pendingIds],
    ]);
    if (published !== lastPublished) {
      lastPublished = published;
      notify(deps.onChange);
    }
  };

  /** Ticks never overlap; calls made during one share the tick that follows it. */
  const tick = (): Promise<void> => {
    if (!currentTick) {
      currentTick = look()
        // Nobody awaits a tick, and an unhandled rejection would end the server.
        .catch((error: unknown) => {
          console.error('[Assistant] Could not look at the sessions', { error: error instanceof Error ? error.message : String(error) });
        })
        .finally(() => { currentTick = null; });
      return currentTick;
    }
    nextTick ??= currentTick.then(() => {
      nextTick = null;
      return tick();
    });
    return nextTick;
  };

  return {
    tick,
    /** Called when an app-driven run ends: looks at once, even when no tick ever saw the run. */
    settle(sessionId: string): Promise<void> {
      settled.add(sessionId);
      return tick();
    },
    snapshot,
  };
}
