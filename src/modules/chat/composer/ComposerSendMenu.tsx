import { useCallback, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { ChevronUpIcon } from 'lucide-react';

import { useComposerMenuAnchor } from '@/modules/chat/hooks/useComposerMenuAnchor';
import { Button } from '@/shared/ui/Button';
import {
  ComposerMenuItem,
  ComposerMenuSeparator,
  ComposerMenuSurface,
} from '@/modules/chat/composer/ComposerMenuPrimitives';

const isApplePlatform = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

// Same symbol the OS shows on its own menus; no textual word to translate, so
// this stays out of i18n (unlike the row's label and description).
const SIDE_QUESTION_SHORTCUT = isApplePlatform ? '⌥↵' : 'Alt+↵';

export type ComposerSendMenuChoice = 'queue' | 'steer' | 'sideQuestion' | 'stop';

type ComposerSendMenuProps = {
  /** Queue needs text or an attachment; Stop never does. */
  hasInput: boolean;
  /** Side question cannot carry attachments, so it needs non-whitespace text on its own; defaults to `hasInput` so existing callers and tests, which never had attachment-only input, keep working. */
  hasText?: boolean;
  /** Whether the viewed session can currently be interrupted; gates the Stop row. Defaults to true so existing callers and tests, which never had a non-interruptible turn, keep working. */
  canAbortSession?: boolean;
  /** False until the capability matrix has loaded, or for a provider it does not list; the side-question row is left out rather than offered and then refused. */
  supportsSideQuestions?: boolean;
  /** Same gate for the Steer row: whether the provider can take a message into the turn being written. */
  supportsSteering?: boolean;
  /** Mirrors the composer's "send with Ctrl+Enter" setting, so Queue's hint names the key that actually sends; defaults to false, Enter-to-send, like the composer's own default. */
  sendByCtrlEnter?: boolean;
  /** The "Enter steers" preference: the send key's hint moves from Queue to Steer, where that key now sends. Only takes effect where the Steer row shows. */
  steerByDefault?: boolean;
  onSelect: (choice: ComposerSendMenuChoice) => void;
};

/**
 * One `<kbd>` styling, shared by every row's hint instead of repeated three
 * times: hidden unless the pointer is fine and can hover, same as the
 * side-question hint had before the other rows got one.
 */
function ShortcutHint({ children }: { children: string }) {
  return (
    <kbd className="hidden rounded border border-border/60 px-1 text-[10px] text-muted-foreground/70 [@media(hover:hover)_and_(pointer:fine)]:inline-block">
      {children}
    </kbd>
  );
}

/**
 * Rendered by chat's ChatComposer in place of the send button while a turn is
 * written. The destructive choice (Stop) is last and red, so a tap on the
 * first row can never stop anything.
 */
export default function ComposerSendMenu({ hasInput, hasText = hasInput, supportsSideQuestions = false, supportsSteering = false, canAbortSession = true, sendByCtrlEnter = false, steerByDefault = false, onSelect }: ComposerSendMenuProps) {
  const { t } = useTranslation('chat');
  const [isOpen, setIsOpen] = useState(false);
  const close = useCallback(() => setIsOpen(false), []);
  const { triggerRef, menuRef, anchor, updateAnchor } = useComposerMenuAnchor(isOpen, close);

  const triggerLabel = t('sendMenu.trigger', { defaultValue: 'Send options' });
  const select = (choice: ComposerSendMenuChoice) => {
    setIsOpen(false);
    onSelect(choice);
  };

  const sendKeyShortcut = sendByCtrlEnter ? (isApplePlatform ? '⌘↵' : 'Ctrl+↵') : '↵';
  // With "Enter steers" on, the send key steers wherever the Steer row shows,
  // so its hint sits on that row instead of on Queue.
  const sendKeySteers = steerByDefault && supportsSteering;
  const queueShortcut = sendKeySteers ? null : sendKeyShortcut;
  const steerShortcut = sendKeySteers ? sendKeyShortcut : null;

  return (
    <>
      <Button
        ref={triggerRef}
        type="button"
        variant="default"
        size="icon"
        onClick={() => {
          updateAnchor();
          setIsOpen((current) => !current);
        }}
        aria-haspopup="menu"
        aria-expanded={isOpen}
        aria-label={triggerLabel}
        title={triggerLabel}
        className="h-10 w-10 shrink-0 rounded-lg"
      >
        <ChevronUpIcon className="h-5 w-5" />
      </Button>

      {isOpen && anchor && createPortal(
        <ComposerMenuSurface anchor={anchor} menuRef={menuRef} ariaLabel={triggerLabel}>
          <ComposerMenuItem
            disabled={!hasInput}
            isSelected={false}
            role="menuitem"
            label={t('sendMenu.queue.label', { defaultValue: 'Queue' })}
            description={t('sendMenu.queue.descriptionResponding', { defaultValue: 'Send when this turn ends' })}
            trailing={queueShortcut ? <ShortcutHint>{queueShortcut}</ShortcutHint> : undefined}
            onSelect={() => select('queue')}
          />
          {supportsSteering && (
            // Right under Queue: both send the message to this session, and
            // differ only in when it is read. The first row stays Queue, so a
            // tap that lands early still does the safe thing.
            <ComposerMenuItem
              disabled={!hasInput}
              isSelected={false}
              role="menuitem"
              label={t('sendMenu.steer.label', { defaultValue: 'Steer' })}
              description={t('sendMenu.steer.description', { defaultValue: 'Send into this turn; read at the next tool call' })}
              trailing={steerShortcut ? <ShortcutHint>{steerShortcut}</ShortcutHint> : undefined}
              onSelect={() => select('steer')}
            />
          )}
          {supportsSideQuestions && (
            <ComposerMenuItem
              disabled={!hasText}
              isSelected={false}
              role="menuitem"
              label={t('sendMenu.sideQuestion.label', { defaultValue: 'Side question' })}
              description={t('sendMenu.sideQuestion.description', { defaultValue: 'Ask on the side now; the session never sees it' })}
              trailing={<ShortcutHint>{SIDE_QUESTION_SHORTCUT}</ShortcutHint>}
              onSelect={() => select('sideQuestion')}
            />
          )}
          <ComposerMenuSeparator />
          <ComposerMenuItem
            // Matches the activity indicator's own Stop button, which hides
            // for the same `canInterrupt: false` case.
            disabled={!canAbortSession}
            isSelected={false}
            role="menuitem"
            label={t('sendMenu.stop.label', { defaultValue: 'Stop' })}
            description={t('sendMenu.stop.description', { defaultValue: 'End the response being written' })}
            trailing={<ShortcutHint>esc</ShortcutHint>}
            onSelect={() => select('stop')}
            destructive
          />
        </ComposerMenuSurface>,
        document.body,
      )}
    </>
  );
}
