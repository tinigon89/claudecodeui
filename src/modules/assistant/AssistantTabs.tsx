import { Loader2, Plus, X } from 'lucide-react';

import { useAssistant } from '@/modules/assistant/context/AssistantProvider';
import { Button } from '@/shared/ui';
import { cn } from '@/shared/utils';

/** As many as the server allows. */
const MAX_ASSISTANTS = 4;

/**
 * Rendered by AssistantPage once there are several assistants: one tab for each,
 * with what it is doing. `isLocked` keeps the user on the one they are calling.
 */
export default function AssistantTabs({ isLocked, onSelect }: { isLocked: boolean; onSelect: () => void }) {
  const { state, connected, chat: selected, unseenChatNumbers, selectChat, addChat, closeChat } = useAssistant();
  const chats = state?.chats ?? [];
  if (chats.length < 2) {
    return null;
  }

  return (
    <div className="flex items-center gap-1 overflow-x-auto border-b border-border/50 px-2 py-1 sm:px-4">
      <div role="tablist" aria-label="Các trợ lý" className="flex items-center gap-1">
        {chats.map((chat) => {
          const isSelected = chat.number === selected?.number;
          const isWaiting = state?.board.waiting.some((item) => item.sessionId === chat.sessionId);
          const status = isWaiting ? 'chờ bạn duyệt' : chat.isRunning ? 'đang làm' : unseenChatNumbers.includes(chat.number) ? 'vừa xong' : null;
          return (
            <Button
              key={chat.number}
              role="tab"
              variant={isSelected ? 'secondary' : 'ghost'}
              size="sm"
              className="h-11 flex-shrink-0 sm:h-8"
              aria-selected={isSelected}
              aria-label={status ? `${chat.name}: ${status}` : chat.name}
              title={status ? `${chat.name}: ${status}` : chat.name}
              disabled={isLocked && !isSelected}
              onClick={() => {
                selectChat(chat.number);
                onSelect();
              }}
            >
              {chat.name}
              {status === 'đang làm'
                ? <Loader2 className="animate-spin text-muted-foreground" aria-hidden="true" />
                : status && <span className={cn('h-2 w-2 rounded-full', isWaiting ? 'bg-amber-500' : 'bg-green-500')} aria-hidden="true" />}
            </Button>
          );
        })}
      </div>
      {chats.length < MAX_ASSISTANTS && (
        <Button
          variant="ghost"
          size="icon"
          className="h-11 w-11 flex-shrink-0 sm:h-8 sm:w-8"
          aria-label="Thêm trợ lý"
          title="Thêm trợ lý"
          disabled={!connected || isLocked}
          onClick={addChat}
        >
          <Plus />
        </Button>
      )}
      {selected && (
        <Button
          variant="ghost"
          size="icon"
          className="ml-auto h-11 w-11 flex-shrink-0 sm:h-8 sm:w-8"
          aria-label={`Đóng ${selected.name}`}
          title={selected.isRunning ? 'Đang làm việc, chưa đóng được' : `Đóng ${selected.name}. Cuộc trò chuyện vẫn còn trong dự án.`}
          disabled={!connected || isLocked || selected.isRunning}
          onClick={() => closeChat(selected.sessionId)}
        >
          <X />
        </Button>
      )}
    </div>
  );
}
