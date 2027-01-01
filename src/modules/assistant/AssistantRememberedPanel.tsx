import { Trash2 } from 'lucide-react';

import { useAssistant } from '@/modules/assistant/context/AssistantProvider';
import { Button } from '@/shared/ui';

/** Rendered by AssistantPage: how much the assistant asks, and what it no longer asks about, each of which can be taken back. */
export default function AssistantRememberedPanel() {
  const { state, connected, forgetRemembered, pauseAsking } = useAssistant();
  if (!state) {
    return null;
  }

  return (
    <section className="space-y-2">
      <h2 className="text-sm font-semibold">Hỏi trước khi làm</h2>
      {!state.askPausedUntil && (
        <Button variant="outline" size="sm" className="h-11 sm:h-9" disabled={!connected} onClick={pauseAsking}>
          Không hỏi trong 30 phút
        </Button>
      )}
      <p className="text-xs text-muted-foreground">
        Trong lúc đó vẫn hỏi khi xóa hẳn, gửi mail, push, deploy, hoặc đọc file bí mật. Muốn ít hỏi
        lâu dài thì đổi chế độ ở khung chat; nút này dành cho Default Mode và Accept Edits.
      </p>
      {state.remembered.length > 0 && <h3 className="pt-2 text-sm font-medium">{`Không cần hỏi lại (${state.remembered.length})`}</h3>}
      <ul className="space-y-1">
        {state.remembered.map((entry) => (
          <li key={entry.id} className="flex items-start gap-2">
            <span className="min-w-0 flex-1 py-1.5 text-xs text-muted-foreground [overflow-wrap:anywhere]">{entry.label}</span>
            <Button
              variant="ghost"
              size="icon"
              className="h-11 w-11 flex-shrink-0 sm:h-8 sm:w-8"
              aria-label={`Hỏi lại từ lần sau: ${entry.label}`}
              title="Hỏi lại từ lần sau"
              disabled={!connected}
              onClick={() => forgetRemembered(entry.id)}
            >
              <Trash2 />
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}
