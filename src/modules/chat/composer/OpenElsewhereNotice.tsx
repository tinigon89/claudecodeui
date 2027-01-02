import { MonitorSmartphone, X } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useOpenElsewhere } from '@/modules/chat/hooks/useOpenElsewhere';
import type { LLMProvider } from '@/shared/types';
import { Button } from '@/shared/ui';

/**
 * Rendered by ChatInterface above the message box while another program, such as
 * Claude's extension in an editor, has the same session open. Each keeps the
 * conversation in memory, so what one adds the other neither shows nor knows.
 */
export default function OpenElsewhereNotice({ sessionId, provider }: { sessionId: string | null; provider: LLMProvider }) {
  const { t } = useTranslation('chat');
  const openIn = useOpenElsewhere(sessionId, provider);
  // What the user closed: it comes back for another session, or when the other program starts or stops working.
  const [closedKey, setClosedKey] = useState<string | null>(null);
  const key = openIn && `${sessionId}:${openIn.isWorking}`;
  if (!openIn || key === closedKey) {
    return null;
  }

  const program = openIn.name ?? t(`openElsewhere.${openIn.program}`);
  return (
    <div className="chat-content-width mx-auto mb-2 flex items-center gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-2 py-2 text-sm">
      <p role="status" className="flex min-w-0 flex-1 items-center gap-2 px-2">
        <MonitorSmartphone className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden />
        <span>{t(openIn.isWorking ? 'openElsewhere.working' : 'openElsewhere.idle', { program })}</span>
      </p>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="shrink-0 px-2 text-muted-foreground"
        onClick={() => setClosedKey(key)}
        aria-label={t('openElsewhere.close')}
      >
        <X aria-hidden />
      </Button>
    </div>
  );
}
