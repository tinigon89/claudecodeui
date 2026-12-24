/** A transcript is written up to two seconds after its turn ends. */
const MAX_READS = 5;

/**
 * Used by the Assistant module as the monitor's `readOutsideEnding`: how a turn
 * the app did not drive ended. One that never gets its reply was cut short, by a
 * crash or a closed terminal, and must not be reported as done.
 */
export function createOutsideEndingReader(deps: {
  /** Null when the session has no transcript to judge by. */
  readTurnEnding(sessionId: string): Promise<'replied' | 'failed' | 'interrupted' | 'unfinished' | null>;
  retryDelayMs: number;
}): (sessionId: string) => Promise<'completed' | 'failed' | 'stopped'> {
  return async (sessionId) => {
    for (let read = 1; ; read += 1) {
      const ending = await deps.readTurnEnding(sessionId);
      if (ending === null || ending === 'replied') return 'completed';
      if (ending === 'interrupted') return 'stopped';
      if (ending === 'failed' || read === MAX_READS) return 'failed';
      await new Promise((resolve) => { setTimeout(resolve, deps.retryDelayMs); });
    }
  };
}
