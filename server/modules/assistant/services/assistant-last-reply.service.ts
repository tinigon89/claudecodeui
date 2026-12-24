/** The part of a chat message this reads, from a live run or a transcript. */
type ReplyMessage = { kind: string; role?: string; content?: string; parentToolUseId?: string };

/** A run that ended longer ago may not be the session's latest turn: it can go on in a terminal. */
const RECENT_RUN_MS = 10_000;
const MAX_TRANSCRIPT_READS = 8;

/**
 * Used by the Assistant module as the summary's `readLastReply`. A transcript is
 * written up to two seconds after its turn ends, and until then it ends with an
 * earlier turn, whose reply must not be reported as the new one. So a run of this
 * app is read from memory, and a transcript only once it ends with a reply.
 */
export function createLastReplyReader(deps: {
  getRun(sessionId: string): { completedAt: number | null; events: ReplyMessage[] } | undefined;
  readTranscript(sessionId: string): Promise<ReplyMessage[]>;
  now(): number;
  retryDelayMs: number;
}): (sessionId: string) => Promise<string | null> {
  const lastText = (messages: ReplyMessage[]) => messages
    .filter((message) => message.kind === 'text' && message.content && !message.parentToolUseId)
    .at(-1);

  return async (sessionId) => {
    const run = deps.getRun(sessionId);
    if (run?.completedAt && deps.now() - run.completedAt < RECENT_RUN_MS) {
      const said = lastText(run.events.filter((event) => event.role === 'assistant'));
      if (said?.content) {
        return said.content;
      }
    }

    for (let read = 1; ; read += 1) {
      const last = lastText(await deps.readTranscript(sessionId));
      if (last?.role === 'assistant' && last.content) {
        return last.content;
      }
      if (read === MAX_TRANSCRIPT_READS) {
        return null;
      }
      await new Promise((resolve) => { setTimeout(resolve, deps.retryDelayMs); });
    }
  };
}
