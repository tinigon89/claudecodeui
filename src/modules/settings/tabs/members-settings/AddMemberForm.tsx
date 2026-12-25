import { useState } from 'react';
import type { FormEvent } from 'react';
import { useTranslation } from 'react-i18next';

import { MIN_PASSWORD_LENGTH, MIN_USERNAME_LENGTH } from '@/shared/constants';
import { Button, Input } from '@/shared/ui';

type AddMemberFormProps = {
  onAdd: (username: string, password: string) => Promise<void>;
};

/** Rendered by MembersSettingsTab to create a member account. */
export default function AddMemberForm({ onAdd }: AddMemberFormProps) {
  const { t } = useTranslation('settings');
  // What the admin is typing for the new account; cleared once it exists.
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  // Why the last attempt was refused, by the check here or by the server.
  const [error, setError] = useState<string | null>(null);
  // Blocks a second submit while the account is being created.
  const [isSaving, setIsSaving] = useState(false);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    // Sign-in trims the username, so a padded one could never be typed back.
    const name = username.trim();
    if (name.length < MIN_USERNAME_LENGTH) {
      setError(t('members.errors.usernameTooShort', { count: MIN_USERNAME_LENGTH }));
      return;
    }
    if (password.length < MIN_PASSWORD_LENGTH) {
      setError(t('members.errors.passwordTooShort', { count: MIN_PASSWORD_LENGTH }));
      return;
    }

    setError(null);
    setIsSaving(true);
    try {
      await onAdd(name, password);
      setUsername('');
      setPassword('');
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <form aria-label={t('members.add.title')} onSubmit={handleSubmit} className="space-y-3 p-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="space-y-1.5 text-sm font-medium text-foreground">
          <span>{t('members.add.username')}</span>
          <Input
            value={username}
            onChange={(event) => setUsername(event.target.value)}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
          />
        </label>
        <label className="space-y-1.5 text-sm font-medium text-foreground">
          <span>{t('members.add.password')}</span>
          <Input
            type="password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            autoComplete="new-password"
          />
        </label>
      </div>
      {error && <p role="alert" className="text-sm text-red-600 dark:text-red-400">{error}</p>}
      <Button type="submit" size="sm" disabled={isSaving}>{t('members.add.submit')}</Button>
    </form>
  );
}
