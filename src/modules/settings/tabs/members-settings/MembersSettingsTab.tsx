import { useTranslation } from 'react-i18next';

import { useMembersSettings } from '@/modules/settings/hooks/useMembersSettings';
import SettingsCard from '@/modules/settings/SettingsCard';
import SettingsSection from '@/modules/settings/SettingsSection';
import AddMemberForm from '@/modules/settings/tabs/members-settings/AddMemberForm';
import MemberCard from '@/modules/settings/tabs/members-settings/MemberCard';

/** Rendered by Settings for the admin-only "members" tab: member accounts and the projects shared with each. */
export default function MembersSettingsTab() {
  const { t } = useTranslation('settings');
  const { members, projects, loadError, addMember, updateMember, setMemberProjects, deleteMember } =
    useMembersSettings();

  return (
    <div className="space-y-8">
      <SettingsSection title={t('members.title')} description={t('members.description')}>
        {loadError && (
          <p role="alert" className="text-sm text-red-600 dark:text-red-400">{loadError}</p>
        )}
        {!members && !loadError && (
          <p className="text-sm text-muted-foreground">{t('members.loading')}</p>
        )}
        {members?.length === 0 && (
          <p className="text-sm text-muted-foreground">{t('members.empty')}</p>
        )}
        {members?.map((member) => (
          <MemberCard
            key={member.id}
            member={member}
            projects={projects}
            onUpdate={updateMember}
            onSetProjects={setMemberProjects}
            onDelete={deleteMember}
          />
        ))}
      </SettingsSection>

      {/* Held back until the list arrives, so a late response cannot drop a new member. */}
      {members && (
        <SettingsSection title={t('members.add.title')}>
          <SettingsCard>
            <AddMemberForm onAdd={addMember} />
          </SettingsCard>
        </SettingsSection>
      )}
    </div>
  );
}
