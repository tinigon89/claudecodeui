import { useCallback, useEffect, useState } from 'react';

import { api, readApiJson } from '@/shared/api';
import type { Member, Project } from '@/shared/types';

type MemberResponse = { member: Member };

/**
 * Loads member accounts and the shareable projects for the Members tab. Every
 * action rejects with the server's message, for the control that ran it to show.
 */
export function useMembersSettings() {
  // The member accounts, patched with each write's response; null until loaded.
  const [members, setMembers] = useState<Member[] | null>(null);
  // The admin's projects offered as sharing checkboxes; null until loaded.
  const [projects, setProjects] = useState<Project[] | null>(null);
  // Why either list could not be loaded, shown in place of it.
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    const report = (error: unknown) => setLoadError((error as Error).message);

    // Loaded separately: listing projects is much slower than listing members.
    api.members.list()
      .then((response) => readApiJson<{ members: Member[] }>(response))
      .then((data) => setMembers(data.members))
      .catch(report);
    api.projects()
      .then((response) => readApiJson<Project[]>(response))
      .then(setProjects)
      .catch(report);
  }, []);

  const replaceMember = useCallback(async (response: Response) => {
    const { member } = await readApiJson<MemberResponse>(response);
    setMembers((current) => current?.map((item) => (item.id === member.id ? member : item)) ?? null);
  }, []);

  const addMember = useCallback(async (username: string, password: string) => {
    const { member } = await readApiJson<MemberResponse>(await api.members.create(username, password));
    setMembers((current) => [...(current ?? []), member]);
  }, []);

  const updateMember = useCallback(
    async (memberId: number, changes: { isActive?: boolean; password?: string }) => {
      await replaceMember(await api.members.update(memberId, changes));
    },
    [replaceMember],
  );

  const setMemberProjects = useCallback(
    async (memberId: number, projectIds: string[]) => {
      await replaceMember(await api.members.setProjects(memberId, projectIds));
    },
    [replaceMember],
  );

  const deleteMember = useCallback(async (memberId: number) => {
    const response = await api.members.remove(memberId);
    // Success is an empty 204, so only a failure has a body to read.
    if (!response.ok) {
      await readApiJson(response);
    }
    setMembers((current) => current?.filter((item) => item.id !== memberId) ?? null);
  }, []);

  return { members, projects, loadError, addMember, updateMember, setMemberProjects, deleteMember };
}
