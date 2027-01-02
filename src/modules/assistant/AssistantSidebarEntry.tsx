import { Sparkles } from 'lucide-react';

import { useAssistant } from '@/modules/assistant/context/AssistantProvider';
import { cn } from '@/shared/utils';

type AssistantSidebarEntryProps = {
  /** The sidebar is collapsed to its icon rail. */
  compact: boolean;
  /** The assistant page is open. */
  isActive: boolean;
  onOpen: () => void;
};

/** Rendered by ProjectSidebarRegion above the project list. Its number is what waits for the user: requests, and reminders not yet answered. */
export default function AssistantSidebarEntry({ compact, isActive, onOpen }: AssistantSidebarEntryProps) {
  const { state } = useAssistant();
  const ringingCount = state?.agenda?.reminders.filter((reminder) => reminder.ringingFor !== null).length ?? 0;
  const waitingCount = (state?.board.waiting.length ?? 0) + ringingCount;
  const label = waitingCount > 0 ? `Trợ lý, ${waitingCount} việc chờ bạn` : 'Trợ lý';

  return (
    <div className={cn('flex-shrink-0 border-b border-border/50', compact ? 'flex w-12 justify-center py-2' : 'p-2')}>
      <button
        type="button"
        aria-label={label}
        aria-current={isActive ? 'page' : undefined}
        title={label}
        onClick={onOpen}
        className={cn(
          'relative flex items-center rounded-lg text-sm font-medium transition-colors hover:bg-accent/80',
          compact ? 'h-8 w-8 justify-center' : 'h-11 w-full gap-2.5 px-2.5 md:h-9',
          isActive && 'bg-accent text-accent-foreground',
        )}
      >
        <Sparkles className="h-4 w-4 flex-shrink-0 text-primary" aria-hidden="true" />
        {!compact && <span>Trợ lý</span>}
        {waitingCount > 0 && (
          <span
            className={cn(
              'flex h-5 min-w-5 items-center justify-center rounded-full bg-primary px-1.5 text-xs font-semibold text-primary-foreground',
              compact ? 'absolute -right-1.5 -top-1.5' : 'ml-auto',
            )}
          >
            {waitingCount}
          </span>
        )}
      </button>
    </div>
  );
}
