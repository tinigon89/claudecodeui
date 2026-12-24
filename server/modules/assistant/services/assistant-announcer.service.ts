import type { AssistantOutcome, AssistantSessionRef } from '@/shared/types.js';

/** Used by the Assistant module's service and tests: one thing worth telling the user aloud. */
export type AnnouncementEvent =
  | ({ kind: 'finished'; outcome: AssistantOutcome; summary: string | null } & AssistantSessionRef)
  | ({ kind: 'approval'; requestId: string; answerable: boolean } & AssistantSessionRef);

/** What blocks work comes first, then what went wrong, then what went well. */
function priority(event: AnnouncementEvent): number {
  if (event.kind === 'approval') return 0;
  return event.outcome === 'failed' ? 1 : 2;
}

function describe(event: AnnouncementEvent, name: string): string {
  if (event.kind === 'approval') {
    return event.answerable ? `${name} đang chờ bạn duyệt.` : `${name} đang hỏi bạn.`;
  }
  if (!event.summary) {
    return event.outcome === 'failed' ? `${name} bị lỗi.` : `${name} xong.`;
  }
  const lead = event.outcome === 'failed' ? `${name} cần bạn xem.` : `${name} xong.`;
  // Without a full stop the voice would run into the next session's sentence.
  const summary = /[.!?…]$/.test(event.summary) ? event.summary : `${event.summary}.`;
  return `${lead} ${summary}`;
}

/**
 * Used by the Assistant module for live reports and "Nghe tóm tắt": the
 * Vietnamese text for a batch of events, '' when there are none.
 */
export function composeAnnouncement(events: AnnouncementEvent[], maxItems = 3): string {
  const latestBySession = new Map<string, AnnouncementEvent>();
  for (const event of events) {
    latestBySession.delete(event.sessionId);
    latestBySession.set(event.sessionId, event);
  }

  const items = [...latestBySession.values()].sort((a, b) => priority(a) - priority(b));
  const sessionsPerProject = new Map<string, number>();
  for (const { projectName } of items) {
    sessionsPerProject.set(projectName, (sessionsPerProject.get(projectName) ?? 0) + 1);
  }

  const sentences = items.slice(0, maxItems).map((event) => describe(
    event,
    (sessionsPerProject.get(event.projectName) ?? 0) > 1 ? `${event.projectName}, ${event.sessionName}` : event.projectName,
  ));
  if (items.length > maxItems) {
    sentences.push(`Còn ${items.length - maxItems} việc khác trên bảng.`);
  }
  return sentences.join(' ');
}

/**
 * Used by the Assistant module: gathers events for one window, opened by the
 * first of them, so several sessions finishing together make one utterance.
 */
export function createAssistantAnnouncer(deps: {
  windowMs: number;
  /** False once seen, answered or being looked at. Asked when speaking, not when queued. */
  isStillNews(event: AnnouncementEvent): boolean;
  speak(text: string): void;
}): { push(event: AnnouncementEvent): void; stop(): void } {
  let pending: AnnouncementEvent[] = [];
  let timer: ReturnType<typeof setTimeout> | null = null;

  const flush = () => {
    timer = null;
    try {
      const text = composeAnnouncement(pending.filter((event) => deps.isStillNews(event)));
      pending = [];
      if (text) {
        deps.speak(text);
      }
    } catch (error) {
      // Thrown from a timer, this would end the server. The events wait for the next report.
      console.error('[Assistant] Could not speak a report', { error: error instanceof Error ? error.message : String(error) });
    }
  };

  return {
    push(event) {
      pending.push(event);
      if (!timer) {
        timer = setTimeout(flush, deps.windowMs);
        timer.unref?.();
      }
    },
    stop() {
      if (timer) clearTimeout(timer);
      timer = null;
      pending = [];
    },
  };
}
