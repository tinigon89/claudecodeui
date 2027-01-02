import { memo, useCallback } from 'react';
import { useLocation } from 'react-router-dom';

import { AssistantPage, AssistantReminderBar, AssistantSpeechNotice } from '@/modules/assistant';
import { useIsMember } from '@/modules/auth';
import AssistantChatPanel from '@/modules/project-workspace/AssistantChatPanel';
import { useProjectMainState } from '@/modules/project-workspace/context/ProjectsStateContext';
import type { SessionEstablishedContext, SessionNavigationOptions,ProjectWorkspaceShellProps } from '@/shared/types';
import WorkspaceMain from '@/modules/project-workspace/WorkspaceMain';

/** Rendered by ProjectWorkspaceShell to bind this module's project state to WorkspaceMain, or to show the assistant on its own route. */
function ProjectMainRegion({
  isMobile,
  ws,
  sendMessage,
  navigate,
}: ProjectWorkspaceShellProps) {
  const {
    selectedProject,
    selectedSession,
    activeTab,
    setActiveTab,
    setSidebarOpen,
    isLoadingProjects,
    openSettings,
    externalMessageUpdate,
    newSessionTrigger,
    registerOptimisticSession,
    handleProjectSelect,
    handleNewSession,
    refreshProjectsSilently,
    renameSession,
    routeSessionId,
  } = useProjectMainState();

  // A member has no assistant (its socket is refused to them), so `/assistant` shows the workspace.
  const isMember = useIsMember();
  const isAssistantOpen = useLocation().pathname === '/assistant' && !isMember;

  const handleOpenSidebar = useCallback(() => {
    setSidebarOpen(true);
  }, [setSidebarOpen]);

  const handleNavigateToSession = useCallback((
    targetSessionId: string,
    options?: SessionNavigationOptions,
  ) => {
    navigate(`/session/${targetSessionId}`, { replace: Boolean(options?.replace) });
  }, [navigate]);

  const handleSessionEstablished = useCallback((
    targetSessionId: string,
    context: SessionEstablishedContext,
  ) => {
    registerOptimisticSession({ sessionId: targetSessionId, ...context });
  }, [registerOptimisticSession]);

  const handleProjectsRefresh = useCallback(() => {
    void refreshProjectsSilently();
  }, [refreshProjectsSilently]);

  const handleOpenFromAssistant = useCallback((targetSessionId: string) => {
    // Requests and replies are in the chat, whichever tab was open last.
    setActiveTab('chat');
    navigate(`/session/${targetSessionId}`);
  }, [navigate, setActiveTab]);

  if (isAssistantOpen) {
    return (
      <AssistantPage
        isMobile={isMobile}
        onMenuClick={handleOpenSidebar}
        onOpenSession={handleOpenFromAssistant}
        renderChat={(chat, { onVoiceInput, spokenMessage }) => (
          // A new conversation must not keep the old one's messages or draft on screen.
          <AssistantChatPanel
            key={chat.sessionId}
            chat={chat}
            ws={ws}
            sendMessage={sendMessage}
            onVoiceInput={onVoiceInput}
            spokenMessage={spokenMessage}
            onNavigateToSession={handleNavigateToSession}
            onShowSettings={openSettings}
          />
        )}
      />
    );
  }

  return (
    <>
      <AssistantReminderBar />
      <AssistantSpeechNotice />
      <div className="min-h-0 flex-1">
        <WorkspaceMain
          selectedProject={selectedProject}
          selectedSession={selectedSession}
          routeSessionId={routeSessionId}
          activeTab={activeTab}
          setActiveTab={setActiveTab}
          ws={ws}
          sendMessage={sendMessage}
          isMobile={isMobile}
          onMenuClick={handleOpenSidebar}
          isLoading={isLoadingProjects}
          onNavigateToSession={handleNavigateToSession}
          onNewSession={handleNewSession}
          onSessionEstablished={handleSessionEstablished}
          onShowSettings={openSettings}
          externalMessageUpdate={externalMessageUpdate}
          newSessionTrigger={newSessionTrigger}
          onProjectSelect={handleProjectSelect}
          onProjectsRefresh={handleProjectsRefresh}
          onRenameSession={renameSession}
        />
      </div>
    </>
  );
}

export default memo(ProjectMainRegion);
