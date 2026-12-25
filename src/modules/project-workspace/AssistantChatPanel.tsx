import { useMemo } from 'react';

import { ChatInterface } from '@/modules/chat';
import { useUiPreferences } from '@/shared/context/UiPreferencesContext';
import type { AssistantChat, Project, ProjectSession, SessionNavigationOptions } from '@/shared/types';

type AssistantChatPanelProps = {
  chat: AssistantChat;
  ws: WebSocket | null;
  sendMessage: (message: unknown) => void;
  onVoiceInput: () => void;
  spokenMessage: { id: number; text: string } | null;
  onNavigateToSession: (sessionId: string, options?: SessionNavigationOptions) => void;
  onShowSettings: () => void;
};

/** Rendered by ProjectMainRegion inside the assistant's page: the ordinary chat, on the assistant's session. */
export default function AssistantChatPanel({
  chat, ws, sendMessage, onVoiceInput, spokenMessage, onNavigateToSession, onShowSettings,
}: AssistantChatPanelProps) {
  const { showRawParameters, showThinking, sendByCtrlEnter, steerByDefault } = useUiPreferences();
  const { sessionId, projectId, projectPath, projectName } = chat;
  // Every state from the server brings a new but equal `chat`; the chat reloads for a new project or session object.
  const project = useMemo<Project>(
    () => ({ projectId, displayName: projectName, fullPath: projectPath, path: projectPath }),
    [projectId, projectName, projectPath],
  );
  const session = useMemo<ProjectSession>(
    () => ({ id: sessionId, summary: 'Trợ lý', __provider: 'claude', __projectId: projectId }),
    [projectId, sessionId],
  );

  return (
    <ChatInterface
      isActive
      selectedProject={project}
      selectedSession={session}
      routeSessionId={sessionId}
      ws={ws}
      sendMessage={sendMessage}
      onNavigateToSession={onNavigateToSession}
      onShowSettings={onShowSettings}
      showRawParameters={showRawParameters}
      showThinking={showThinking}
      sendByCtrlEnter={sendByCtrlEnter}
      steerByDefault={steerByDefault}
      fixedPermissionMode="default"
      onVoiceInput={onVoiceInput}
      spokenMessage={spokenMessage}
    />
  );
}
