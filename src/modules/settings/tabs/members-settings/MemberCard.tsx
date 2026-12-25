import { useState } from 'react';
import type { FormEvent } from 'react';
import { useTranslation } from 'react-i18next';

import SettingsCard from '@/modules/settings/SettingsCard';
import DeleteMemberDialog from '@/modules/settings/tabs/members-settings/DeleteMemberDialog';
import { MIN_PASSWORD_LENGTH } from '@/shared/constants';
import type { Member, Project } from '@/shared/types';
import { Badge, Button, Input } from '@/shared/ui';

type MemberCardProps = {
  member: Member;
  projects: Project[] | null;
  onUpdate: (memberId: number, changes: { isActive?: boolean; password?: string }) => Promise<void>;
  onSetProjects: (memberId: number, projectIds: string[]) => Promise<void>;
  onDelete: (memberId: number) => Promise<void>;
};

// SQLite stores UTC as "YYYY-MM-DD HH:MM:SS", which Date would read as local time.
function formatLastLogin(timestamp: string, language: string): string {
  const date = new Date(`${timestamp.replace(' ', 'T')}Z`);
  return Number.isNaN(date.getTime())
    ? timestamp
    : date.toLocaleString(language, { dateStyle: 'medium', timeStyle: 'short' });
}

/** Rendered by MembersSettingsTab, one per member: account actions and shared-project checkboxes. */
export default function MemberCard({ member, projects, onUpdate, onSetProjects, onDelete }: MemberCardProps) {
  const { t, i18n } = useTranslation('settings');
  // One write at a time per member: each project save sends the whole set, so
  // overlapping ones would drop each other's changes.
  const [isBusy, setIsBusy] = useState(false);
  // The server's reason for refusing this member's last write.
  const [error, setError] = useState<string | null>(null);
  // The replacement password being typed; null while that form is closed.
  const [newPassword, setNewPassword] = useState<string | null>(null);
  // Confirms a reset, which otherwise changes nothing visible.
  const [passwordSaved, setPasswordSaved] = useState(false);
  // Whether the delete confirmation is open.
  const [isConfirmingDelete, setIsConfirmingDelete] = useState(false);

  /** Runs one write, reporting whether it succeeded. */
  const run = async (action: () => Promise<void>): Promise<boolean> => {
    setIsBusy(true);
    setError(null);
    setPasswordSaved(false);
    try {
      await action();
      return true;
    } catch (failure) {
      setError((failure as Error).message);
      return false;
    } finally {
      setIsBusy(false);
    }
  };

  const savePassword = async (event: FormEvent) => {
    event.preventDefault();
    if (newPassword === null) {
      return;
    }
    if (newPassword.length < MIN_PASSWORD_LENGTH) {
      setError(t('members.errors.passwordTooShort', { count: MIN_PASSWORD_LENGTH }));
      return;
    }
    if (await run(() => onUpdate(member.id, { password: newPassword }))) {
      setNewPassword(null);
      setPasswordSaved(true);
    }
  };

  // Built from the member's own ids, so shared projects missing from the list
  // (archived ones) stay shared.
  const toggleProject = (projectId: string, shared: boolean) => {
    const projectIds = shared
      ? [...member.projectIds, projectId]
      : member.projectIds.filter((id) => id !== projectId);
    void run(() => onSetProjects(member.id, projectIds));
  };

  return (
    <SettingsCard className="space-y-4 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="truncate text-sm font-medium text-foreground">{member.username}</span>
            <Badge variant={member.isActive ? 'secondary' : 'destructive'}>
              {member.isActive ? t('members.status.active') : t('members.status.locked')}
            </Badge>
          </div>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {member.lastLogin
              ? t('members.lastLogin', { time: formatLastLogin(member.lastLogin, i18n.language) })
              : t('members.neverSignedIn')}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={isBusy}
            onClick={() => void run(() => onUpdate(member.id, { isActive: !member.isActive }))}
          >
            {member.isActive ? t('members.lock') : t('members.unlock')}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={isBusy}
            onClick={() => {
              setError(null);
              setPasswordSaved(false);
              setNewPassword('');
            }}
          >
            {t('members.resetPassword.button')}
          </Button>
          <Button type="button" size="sm" variant="ghost" disabled={isBusy} onClick={() => setIsConfirmingDelete(true)}>
            {t('members.delete.button')}
          </Button>
        </div>
      </div>

      {newPassword !== null && (
        <form onSubmit={savePassword} className="flex flex-wrap items-center gap-2">
          <Input
            type="password"
            className="w-full sm:w-64"
            aria-label={t('members.resetPassword.label', { username: member.username })}
            placeholder={t('members.resetPassword.label', { username: member.username })}
            autoComplete="new-password"
            autoFocus
            value={newPassword}
            onChange={(event) => setNewPassword(event.target.value)}
          />
          <Button type="submit" size="sm" disabled={isBusy}>{t('members.resetPassword.save')}</Button>
          <Button type="button" size="sm" variant="ghost" onClick={() => setNewPassword(null)}>
            {t('members.cancel')}
          </Button>
        </form>
      )}

      {passwordSaved && (
        <p className="text-sm text-green-600 dark:text-green-400">{t('members.resetPassword.done')}</p>
      )}
      {error && <p role="alert" className="text-sm text-red-600 dark:text-red-400">{error}</p>}

      <fieldset className="space-y-2 border-t border-border pt-3" disabled={isBusy}>
        <legend className="sr-only">{t('members.projects.title')}</legend>
        <div aria-hidden="true" className="text-sm font-medium text-foreground">{t('members.projects.title')}</div>
        {!projects && <p className="text-sm text-muted-foreground">{t('members.projects.loading')}</p>}
        {projects?.length === 0 && <p className="text-sm text-muted-foreground">{t('members.projects.empty')}</p>}
        <div className="max-h-60 space-y-1 overflow-y-auto">
          {projects?.map((project) => (
            <label key={project.projectId} className="flex items-start gap-2 py-1 text-sm text-foreground">
              <input
                type="checkbox"
                className="mt-0.5 h-4 w-4 shrink-0"
                checked={member.projectIds.includes(project.projectId)}
                onChange={(event) => toggleProject(project.projectId, event.target.checked)}
              />
              <span className="min-w-0">
                <span className="block truncate">{project.displayName}</span>
                <span className="block truncate text-xs text-muted-foreground">{project.fullPath}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>

      <DeleteMemberDialog
        open={isConfirmingDelete}
        username={member.username}
        onCancel={() => setIsConfirmingDelete(false)}
        onConfirm={() => {
          setIsConfirmingDelete(false);
          void run(() => onDelete(member.id));
        }}
      />
    </SettingsCard>
  );
}
