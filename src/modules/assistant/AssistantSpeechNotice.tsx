import { X } from 'lucide-react';

import { useAssistant } from '@/modules/assistant/context/AssistantProvider';
import { Button } from '@/shared/ui';

/**
 * Rendered by ProjectMainRegion above every page but the assistant's own, which says
 * it beside the sound settings: a report was due here and nobody heard it.
 */
export default function AssistantSpeechNotice() {
  const { speechProblem, enableAudio, dismissSpeechProblem } = useAssistant();

  return (
    // Always present, because screen readers announce only what changes inside a status.
    <div role="status">
      {speechProblem && (
        <div className="flex items-center gap-2 border-b border-border/50 bg-muted px-4 py-1 text-sm">
          <span className="min-w-0 flex-1">
            {speechProblem === 'blocked'
              ? 'Trợ lý có báo cáo nhưng trình duyệt đang chặn âm thanh.'
              : 'Trợ lý có báo cáo nhưng thiết bị này chưa có giọng đọc tiếng Việt.'}
          </span>
          {speechProblem === 'blocked' && (
            <Button size="sm" className="h-11 sm:h-8" onClick={enableAudio}>Bật tiếng</Button>
          )}
          <Button variant="ghost" size="icon" className="h-11 w-11 sm:h-8 sm:w-8" aria-label="Đóng" title="Đóng" onClick={dismissSpeechProblem}>
            <X />
          </Button>
        </div>
      )}
    </div>
  );
}
