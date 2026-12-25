import { useContext } from 'react';

import { AuthContext } from '@/modules/auth/context/AuthContext';

/**
 * Used by the chat, sidebar, project-workspace, settings, file-tree, git-panel,
 * command-palette and task-master modules (and auth's ProtectedRoute) to hide
 * the controls the server refuses to members.
 *
 * False while the account is loading, when the server reports no role (older
 * servers, platform mode) and outside an AuthProvider, so nothing is hidden
 * unless the account is known to be a member.
 */
export function useIsMember(): boolean {
  const auth = useContext(AuthContext);
  return Boolean(auth && !auth.isLoading && auth.user?.role === 'member');
}
