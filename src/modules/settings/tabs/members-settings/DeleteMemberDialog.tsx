import { useTranslation } from 'react-i18next';

import { Button, Dialog, DialogContent, DialogTitle } from '@/shared/ui';

type DeleteMemberDialogProps = {
  open: boolean;
  username: string;
  onCancel: () => void;
  onConfirm: () => void;
};

/** Rendered by MemberCard to confirm deleting a member account. */
export default function DeleteMemberDialog({ open, username, onCancel, onConfirm }: DeleteMemberDialogProps) {
  const { t } = useTranslation('settings');

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onCancel()}>
      {/* Above the settings dialog, which sits at z-[9999]. */}
      <DialogContent wrapperClassName="z-[10000]" className="max-w-md space-y-4 p-5">
        <DialogTitle className="not-sr-only text-lg font-semibold text-foreground">
          {t('members.delete.title', { username })}
        </DialogTitle>
        <p className="text-sm text-muted-foreground">{t('members.delete.description')}</p>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onCancel}>{t('members.cancel')}</Button>
          <Button type="button" variant="destructive" onClick={onConfirm}>{t('members.delete.confirm')}</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
