import { Mic, PhoneOff } from 'lucide-react';

import type { useAssistantCall } from '@/modules/assistant/hooks/useAssistantCall';
import { Button } from '@/shared/ui';
import { cn } from '@/shared/utils';

const PHASE_LABELS = {
  starting: 'Đang mở micro…',
  listening: 'Đang nghe, bạn nói đi',
  hearing: 'Đang nghe bạn nói…',
  transcribing: 'Đang chép lời…',
  thinking: 'Đang nghĩ…',
};

/** Rendered by AssistantPage under its header while a call lasts: whose turn it is, and the way out. */
export default function AssistantCallBar({ call }: { call: ReturnType<typeof useAssistantCall> }) {
  const { phase, isSpeaking, isWaitingForApproval, problem } = call;
  if (!phase) {
    return problem && <p role="alert" className="border-b border-border/50 bg-muted px-4 py-2 text-sm">{problem}</p>;
  }

  const label = isSpeaking ? 'Trợ lý đang nói…' : isWaitingForApproval ? 'Chờ bạn duyệt bên dưới' : PHASE_LABELS[phase];
  const canTakeTurn = isSpeaking || phase === 'thinking';
  return (
    <div className="flex flex-wrap items-center gap-2 border-b border-border/50 bg-primary/10 px-4 py-2">
      <Mic
        className={cn('h-4 w-4 flex-shrink-0', !canTakeTurn && 'text-primary', phase === 'hearing' && 'animate-pulse')}
        aria-hidden="true"
      />
      <div className="min-w-0 flex-1">
        <p role="status" className="text-sm font-medium">{label}</p>
        {problem && <p role="alert" className="text-xs text-muted-foreground">{problem}</p>}
      </div>
      {canTakeTurn && (
        <Button variant="outline" size="sm" className="h-11 sm:h-9" onClick={call.takeTurn}>
          {isSpeaking ? 'Ngắt lời' : 'Nói tiếp'}
        </Button>
      )}
      <Button variant="destructive" size="sm" className="h-11 sm:h-9" onClick={call.stop}><PhoneOff />Kết thúc</Button>
    </div>
  );
}
