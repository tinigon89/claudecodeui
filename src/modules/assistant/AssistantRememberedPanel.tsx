import { Trash2 } from 'lucide-react';

import { useAssistant } from '@/modules/assistant/context/AssistantProvider';
import { Button } from '@/shared/ui';

/** Rendered by AssistantPage: what the user told the assistant not to ask about again, each of which can be taken back. */
export default function AssistantRememberedPanel() {
  const { state, connected, forgetRemembered } = useAssistant();
  if (!state || state.remembered.length === 0) {
    return null;
  }

  return (
    <section className="space-y-2">
      <h2 className="text-sm font-semibold">{`Không cần hỏi lại (${state.remembered.length})`}</h2>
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
