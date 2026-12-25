import { useState } from 'react';
import type { FormEvent } from 'react';
import { useTranslation } from 'react-i18next';

import { api, readApiJson } from '@/shared/api';
import { MIN_PASSWORD_LENGTH } from '@/shared/constants';
import { Button, Input } from '@/shared/ui';

/** Rendered by AppearanceSettingsTab, which every account can open, to change the signed-in user's own password. */
export default function ChangePasswordCard() {
  const { t } = useTranslation('settings');
  // What the user is typing; cleared once the password has changed.
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  // Blocks a second submit while the first is being checked.
  const [isSaving, setIsSaving] = useState(false);
  // How the last attempt ended; null before one and while one is running.
  const [result, setResult] = useState<{ error: string | null } | null>(null);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (newPassword.length < MIN_PASSWORD_LENGTH) {
      setResult({ error: t('members.errors.passwordTooShort', { count: MIN_PASSWORD_LENGTH }) });
      return;
    }

    setResult(null);
    setIsSaving(true);
    try {
      const response = await api.members.changeOwnPassword(currentPassword, newPassword);
      // Success is an empty 204, so only a failure has a body to read.
      if (!response.ok) {
        await readApiJson(response);
      }
      setCurrentPassword('');
      setNewPassword('');
      setResult({ error: null });
    } catch (failure) {
      setResult({ error: (failure as Error).message });
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-3 p-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="space-y-1.5 text-sm font-medium text-foreground">
          <span>{t('changePassword.current')}</span>
          <Input
            type="password"
            value={currentPassword}
            onChange={(event) => setCurrentPassword(event.target.value)}
            autoComplete="current-password"
          />
        </label>
        <label className="space-y-1.5 text-sm font-medium text-foreground">
          <span>{t('changePassword.new')}</span>
          <Input
            type="password"
            value={newPassword}
            onChange={(event) => setNewPassword(event.target.value)}
            autoComplete="new-password"
          />
        </label>
      </div>
      {result?.error && <p role="alert" className="text-sm text-red-600 dark:text-red-400">{result.error}</p>}
      {result && !result.error && (
        <p className="text-sm text-green-600 dark:text-green-400">{t('changePassword.done')}</p>
      )}
      <Button type="submit" size="sm" disabled={isSaving || !currentPassword || !newPassword}>
        {t('changePassword.submit')}
      </Button>
    </form>
  );
}
