import { Menu, Phone, Plus, Sparkles, SquarePen, Volume2, VolumeX } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';

import AssistantAgendaPanel from '@/modules/assistant/AssistantAgendaPanel';
import AssistantCallBar from '@/modules/assistant/AssistantCallBar';
import AssistantDevicePanel from '@/modules/assistant/AssistantDevicePanel';
import AssistantPauseBar from '@/modules/assistant/AssistantPauseBar';
import AssistantRememberedPanel from '@/modules/assistant/AssistantRememberedPanel';
import AssistantReminderBar from '@/modules/assistant/AssistantReminderBar';
import AssistantTabs from '@/modules/assistant/AssistantTabs';
import { useAssistant } from '@/modules/assistant/context/AssistantProvider';
import { useAssistantCall } from '@/modules/assistant/hooks/useAssistantCall';
import { toServerTimeMs } from '@/shared/serverClock';
import type { AssistantApprovalItem, AssistantChat, AssistantFinishedItem, AssistantRunningItem } from '@/shared/types';
import { Button, Card, ScrollArea } from '@/shared/ui';
import { cn } from '@/shared/utils';

const CLOCK_REFRESH_MS = 30_000;

/** How long a request must stay in its place before it can be decided. */
const DECISION_DELAY_MS = 1000;

/** Fingers need 44 px; a mouse does not. */
const ACTION_CLASS = 'h-11 sm:h-9';

type AssistantPageProps = {
  isMobile: boolean;
  onMenuClick: () => void;
  onOpenSession: (sessionId: string) => void;
  /** Draws the conversation; the chat itself belongs to the workspace, which has its connection. */
  renderChat: (chat: AssistantChat, voice: {
    onVoiceInput: () => void;
    /** What was last said in a call, to be sent once. */
    spokenMessage: { id: number; text: string } | null;
  }) => ReactNode;
};

type SessionRowProps = {
  projectName: string;
  sessionName: string;
  /** Shown after the session's name, such as how long it has been running. */
  note?: string;
  onOpen: () => void;
  children?: ReactNode;
};

/** The project first: that is how the user thinks of their work, and session names are often a whole prompt. */
function SessionRow({ projectName, sessionName, note, onOpen, children }: SessionRowProps) {
  return (
    <Card className="space-y-2 p-3 shadow-none">
      <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-0 flex-1 basis-52">
          <p className="break-words text-sm font-medium">{projectName}</p>
          <p className="line-clamp-2 break-words text-xs text-muted-foreground">{sessionName}</p>
          {note && <p className="text-xs text-muted-foreground">{note}</p>}
        </div>
        <Button variant="outline" size="sm" className={ACTION_CLASS} aria-label={`Mở ${sessionName}`} onClick={onOpen}>Mở</Button>
      </div>
      {children}
    </Card>
  );
}

function ApprovalRow({ item, position, connected, onDecide, onOpen }: {
  item: AssistantApprovalItem;
  position: number;
  connected: boolean;
  onDecide: (allow: boolean) => void;
  onOpen: () => void;
}) {
  // The request stays on the board until the server answers; a second press must not count.
  const [isDecided, setIsDecided] = useState(false);
  // Where the row last stood still. When the request above it is answered this one moves up
  // under the finger, and a second tap there must not approve what nobody read.
  const [settledPosition, setSettledPosition] = useState<number | null>(null);
  useEffect(() => {
    const timer = setTimeout(() => setSettledPosition(position), DECISION_DELAY_MS);
    return () => clearTimeout(timer);
  }, [position]);
  const isLocked = isDecided || !connected || settledPosition !== position;

  const decide = (allow: boolean) => {
    setIsDecided(true);
    onDecide(allow);
  };

  return (
    <SessionRow projectName={item.projectName} sessionName={item.sessionName} note={item.toolName} onOpen={onOpen}>
      {/* Shown whole, with the decision below it: nobody can approve a command without passing its end. */}
      <pre className="whitespace-pre-wrap break-words rounded-md bg-muted/60 p-2 font-mono text-xs [overflow-wrap:anywhere]">{item.detail}</pre>
      {item.answerable && (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" className={ACTION_CLASS} disabled={isLocked} onClick={() => decide(true)}>Cho phép</Button>
          <Button size="sm" variant="outline" className={ACTION_CLASS} disabled={isLocked} onClick={() => decide(false)}>Từ chối</Button>
        </div>
      )}
    </SessionRow>
  );
}

/** "4 phút", "2 giờ 5 phút": exact seconds would only be noise. */
const formatElapsed = (elapsedMs: number): string => {
  const minutes = Math.floor(elapsedMs / 60_000);
  if (minutes < 1) {
    return 'dưới 1 phút';
  }
  const hours = Math.floor(minutes / 60);
  if (hours === 0) {
    return `${minutes} phút`;
  }
  return minutes % 60 === 0 ? `${hours} giờ` : `${hours} giờ ${minutes % 60} phút`;
};

function RunningRows({ items, onOpen }: { items: AssistantRunningItem[]; onOpen: (sessionId: string) => void }) {
  // The server only pushes changes, so the page moves the elapsed times on by itself.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), CLOCK_REFRESH_MS);
    return () => clearInterval(timer);
  }, []);

  return items.map((item) => {
    const elapsed = formatElapsed(toServerTimeMs(now) - item.startedAt);
    return (
      <SessionRow
        key={item.sessionId}
        projectName={item.projectName}
        sessionName={item.sessionName}
        note={item.background ? `Đang chạy nền · ${elapsed}` : elapsed}
        onOpen={() => onOpen(item.sessionId)}
      />
    );
  });
}

function BoardSection({ title, count, action, children }: { title: string; count: number; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="space-y-2">
      <div className="flex min-h-9 items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">{`${title} (${count})`}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

/**
 * Rendered by ProjectMainRegion on `/assistant`: the conversation with the assistant, beside
 * what every session is doing and what waits for the user. A narrow screen shows one of the two.
 */
export default function AssistantPage({ isMobile, onMenuClick, onOpenSession, renderChat }: AssistantPageProps) {
  const {
    state, connected, markSeen, resolveApproval, setVoiceEnabled, readSummary, openChat, startNewChat, speakNextReply,
    chat, selectChat, addChat,
  } = useAssistant();
  // Which half a narrow screen shows; a wide one has room for both.
  const [isBoardShown, setIsBoardShown] = useState(false);
  // The requests of the assistant in view are answered in the conversation, on this same page.
  const board = state && { ...state.board, waiting: state.board.waiting.filter((item) => item.sessionId !== chat?.sessionId) };

  const requestId = state?.board.waiting.find((item) => item.sessionId === chat?.sessionId)?.requestId ?? null;
  const call = useAssistantCall(requestId);

  // They are about the reports, and a phone has no room for them beside the chat's buttons.
  const reportButtonClass = cn(ACTION_CLASS, !isBoardShown && 'hidden sm:inline-flex');

  const needsChat = connected && state !== null && chat === null;
  useEffect(() => {
    if (needsChat) {
      openChat();
    }
  }, [needsChat, openChat]);

  const openSession = (sessionId: string) => {
    const assistant = state?.chats.find((entry) => entry.sessionId === sessionId);
    if (!assistant) {
      onOpenSession(sessionId);
    } else if (!call.phase) {
      selectChat(assistant.number);
      setIsBoardShown(false);
    }
  };

  const isEmpty = board && Object.values(board).every((items) => items.length === 0);

  const finishedRows = (items: AssistantFinishedItem[]) => items.map((item) => (
    <SessionRow key={item.sessionId} projectName={item.projectName} sessionName={item.sessionName} onOpen={() => openSession(item.sessionId)}>
      {item.summary && <p className="break-words text-sm">{item.summary}</p>}
    </SessionRow>
  ));
  const seenButton = (
    <Button variant="ghost" size="sm" className={ACTION_CLASS} disabled={!connected} onClick={() => markSeen()}>Đã xem</Button>
  );

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="pwa-header-safe flex flex-shrink-0 flex-wrap items-center gap-2 border-b border-border/50 bg-background/80 p-2 backdrop-blur-sm sm:px-4 sm:py-3">
        {isMobile && (
          <Button variant="ghost" size="icon" className="h-11 w-11" aria-label="Mở menu" onClick={onMenuClick}><Menu /></Button>
        )}
        <Sparkles className="hidden h-4 w-4 text-primary sm:block" aria-hidden="true" />
        <h1 className="flex-1 whitespace-nowrap text-base font-semibold">Trợ lý</h1>
        {state && (
          <>
            <Button
              variant="outline"
              size="sm"
              className={cn(ACTION_CLASS, 'xl:hidden')}
              aria-pressed={isBoardShown}
              onClick={() => setIsBoardShown((isShown) => !isShown)}
            >
              {isBoardShown ? 'Trò chuyện' : `Bảng việc${board && board.waiting.length > 0 ? ` (${board.waiting.length})` : ''}`}
            </Button>
            <Button
              variant="outline"
              size="sm"
              className={ACTION_CLASS}
              aria-label="Cuộc trò chuyện mới"
              title="Cuộc trò chuyện mới"
              disabled={!connected || !chat}
              onClick={startNewChat}
            >
              <SquarePen />
            </Button>
            {state.chats.length === 1 && (
              <Button
                variant="outline"
                size="sm"
                className={ACTION_CLASS}
                aria-label="Thêm trợ lý"
                title="Thêm trợ lý: dùng khi trợ lý này đang bận"
                disabled={!connected || Boolean(call.phase)}
                onClick={() => {
                  setIsBoardShown(false);
                  addChat();
                }}
              >
                <Plus />
              </Button>
            )}
            {!call.phase && (
              <Button
                variant="outline"
                size="sm"
                className={ACTION_CLASS}
                aria-label="Gọi trợ lý"
                title="Gọi trợ lý: nói chuyện rảnh tay"
                disabled={!connected || !chat}
                onClick={() => {
                  setIsBoardShown(false);
                  void call.start();
                }}
              >
                <Phone />
              </Button>
            )}
            <Button variant="outline" size="sm" className={reportButtonClass} disabled={!connected} onClick={readSummary}>Nghe tóm tắt</Button>
            <Button
              variant="outline"
              size="sm"
              className={reportButtonClass}
              role="switch"
              aria-checked={state.voiceEnabled}
              aria-label="Đọc báo cáo"
              title="Đọc báo cáo"
              disabled={!connected}
              onClick={() => setVoiceEnabled(!state.voiceEnabled)}
            >
              {state.voiceEnabled ? <Volume2 /> : <VolumeX />}
              {state.voiceEnabled ? 'Bật' : 'Tắt'}
            </Button>
          </>
        )}
      </header>

      <AssistantReminderBar />
      <AssistantTabs isLocked={Boolean(call.phase)} onSelect={() => setIsBoardShown(false)} />
      <AssistantCallBar call={call} />
      <AssistantPauseBar />

      <div role="status">
        {!connected && (
          <p className="border-b border-border/50 bg-muted px-4 py-2 text-sm text-muted-foreground">
            {state ? 'Mất kết nối, đang nối lại…' : 'Đang kết nối…'}
          </p>
        )}
      </div>

      <div className="flex min-h-0 flex-1">
        <section aria-label="Trò chuyện" className={cn('min-h-0 min-w-0 flex-1 xl:block', isBoardShown && 'hidden')}>
          {chat
            ? renderChat(chat, { onVoiceInput: speakNextReply, spokenMessage: call.spokenMessage })
            : <p className="p-8 text-center text-sm text-muted-foreground">Đang mở cuộc trò chuyện…</p>}
        </section>
        <ScrollArea
          className={cn('min-h-0 flex-1 xl:block xl:w-96 xl:flex-none xl:border-l xl:border-border/50', !isBoardShown && 'hidden')}
        >
          {state && board && (
            <div className="mx-auto max-w-3xl space-y-6 p-3 sm:p-6 xl:p-4">
              {isEmpty && <p className="py-8 text-center text-sm text-muted-foreground">Chưa có gì cần bạn xem.</p>}
              {board.waiting.length > 0 && (
                <BoardSection title="Chờ bạn" count={board.waiting.length}>
                  {board.waiting.map((item, position) => (
                    <ApprovalRow
                      // A decision lost with the connection can be made again.
                      key={`${item.requestId}:${connected}`}
                      item={item}
                      position={position}
                      connected={connected}
                      onDecide={(allow) => resolveApproval(item.requestId, allow)}
                      onOpen={() => openSession(item.sessionId)}
                    />
                  ))}
                </BoardSection>
              )}
              <AssistantAgendaPanel />
              {board.running.length > 0 && (
                <BoardSection title="Đang chạy" count={board.running.length}>
                  <RunningRows items={board.running} onOpen={openSession} />
                </BoardSection>
              )}
              {board.failed.length > 0 && (
                <BoardSection title="Lỗi" count={board.failed.length} action={board.finished.length === 0 && seenButton}>
                  {finishedRows(board.failed)}
                </BoardSection>
              )}
              {board.finished.length > 0 && (
                <BoardSection title="Vừa xong" count={board.finished.length} action={seenButton}>
                  {finishedRows(board.finished)}
                </BoardSection>
              )}
              <AssistantRememberedPanel />
              <AssistantDevicePanel />
            </div>
          )}
        </ScrollArea>
      </div>
    </div>
  );
}
