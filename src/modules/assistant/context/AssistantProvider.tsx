import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';

import { useAssistantChats } from '@/modules/assistant/hooks/useAssistantChats';
import {
  getAssistantDeviceId,
  getDefaultDeviceName,
  rememberAssistantAudioEnabled,
  wasAssistantAudioEnabled,
} from '@/modules/assistant/utils/assistantDevice';
import { speakVietnamese, stopVietnameseSpeech, unlockVietnameseSpeech } from '@/modules/assistant/utils/vietnameseSpeech';
import { useAuth, useIsMember } from '@/modules/auth';
import { buildWebSocketUrl } from '@/shared/context/WebSocketContext';
import { setAssistantVoiceActive } from '@/shared/spokenSessionNames';
import type { AssistantChat, AssistantFrame, AssistantReminderRepeat, AssistantState } from '@/shared/types';
import { IS_PLATFORM } from '@/shared/utils';
import { setAssistantVoice } from '@/shared/voiceConfig';

const RECONNECT_DELAY_MS = 3000;
/** The server's close code for a socket a member may not open; asking again gets the same answer. */
const MEMBER_FORBIDDEN_CLOSE_CODE = 4403;

/** Phones count a press as a user action only at the click after it, computers at the press itself. */
const UNLOCKING_EVENTS = ['pointerdown', 'click', 'keydown'] as const;

/** After this long without a touch the user may have walked away, so a finish on the open session is news again. */
const ATTENTION_MS = 60_000;
/** Mouse moves come in streams; one a second is enough to know. */
const ATTENTION_STEP_MS = 1000;
const ATTENTION_EVENTS = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchmove'] as const;

type AssistantContextType = {
  /** Null until the server sent the first board. Kept while the connection is down. */
  state: AssistantState | null;
  connected: boolean;
  deviceId: string;
  /** Whether the browser lets this tab play sound now. */
  audioReady: boolean;
  /** Why this device could not read the last report. */
  speechProblem: 'no-voice' | 'blocked' | null;
  /** Hides the problem until the next report that cannot be read. */
  dismissSpeechProblem: () => void;
  /** Must be called inside a tap or a key press. */
  enableAudio: () => void;
  /** Without a session: everything on the board. */
  markSeen: (sessionId?: string) => void;
  resolveApproval: (requestId: string, allow: boolean) => void;
  setVoiceEnabled: (enabled: boolean) => void;
  setDeviceSelected: (deviceId: string, selected: boolean) => void;
  renameDevice: (deviceId: string, name: string) => void;
  /** Only for a device that is not connected; it is listed again when it comes back. */
  forgetDevice: (deviceId: string) => void;
  readSummary: () => void;
  setVoice: (voice: string) => void;
  previewVoice: (voice: string) => void;
  /** The conversation with the assistant this browser talks to; the others are in `state.chats`. */
  chat: AssistantChat | null;
  selectChat: (number: number) => void;
  /** Assistants that finished while the user looked elsewhere. */
  unseenChatNumbers: number[];
  /** Another assistant, for when those there are busy. It is selected once it is there. */
  addChat: () => void;
  /** Takes an assistant off the page; its conversation stays in its project. */
  closeChat: (sessionId: string) => void;
  /** Starts the first conversation when there is none yet; it arrives with the next state. */
  openChat: () => void;
  /** Leaves the current conversation, which stays in its project, for an empty one. */
  startNewChat: () => void;
  /** Has the next answer read out on this tab, because the user asked aloud. */
  speakNextReply: () => void;
  /** Takes back a "do not ask again". */
  forgetRemembered: (id: string) => void;
  /** No questions for half an hour, except about what cannot be taken back. */
  pauseAsking: () => void;
  resumeAsking: () => void;
  /** Adds a reminder, or replaces the one with `id`. */
  setReminder: (reminder: { id?: string; text: string; dueAt: number; repeat: AssistantReminderRepeat | null }) => void;
  finishReminder: (id: string) => void;
  /** Only while it rings. */
  snoozeReminder: (id: string, minutes: number) => void;
  /** Adds a note, or replaces the one with `id`. */
  saveNote: (note: { id?: string; text: string; isPinned: boolean }) => void;
  /** Takes off a reminder or a note. */
  removeAgendaItem: (id: string) => void;
  /** Something is being read out on this tab, or is about to be. */
  isSpeaking: boolean;
  /** Counts the answers read out here; it rises when one has ended, was cut off, or could not be read. */
  repliesRead: number;
  /** While a call lasts, every answer is short and is read out on this tab. */
  startCall: () => void;
  endCall: () => void;
  /** Reads a short notice on this tab only. */
  speakHere: (text: string) => void;
  stopSpeaking: () => void;
};

const AssistantContext = createContext<AssistantContextType | null>(null);

/** The assistant's board, devices and actions; used by this module's page and sidebar entry. */
export function useAssistant(): AssistantContextType {
  const context = useContext(AssistantContext);
  if (!context) {
    throw new Error('useAssistant must be used within an AssistantProvider');
  }
  return context;
}

/**
 * Rendered by ProjectWorkspaceRoute around the whole workspace, so reports are read
 * aloud on every page. Owns this tab's one connection to the assistant.
 */
export function AssistantProvider({ openSessionId, isPageOpen, children }: {
  openSessionId: string | null;
  /** The assistant's own page is open, and with it the conversation. */
  isPageOpen: boolean;
  children: ReactNode;
}) {
  const { isLoading: isAuthLoading, token, user } = useAuth();
  const isSignedIn = IS_PLATFORM || (!isAuthLoading && Boolean(user));
  // The assistant reports on the owner's whole machine; the server refuses it to members.
  const isMember = useIsMember();
  const socketRef = useRef<WebSocket | null>(null);
  // The board, devices and voices as the server last sent them; the page and the badge show them.
  const [state, setState] = useState<AssistantState | null>(null);
  // Lets the page say that what it shows may be old.
  const [connected, setConnected] = useState(false);
  // The browser gives no way to ask this; it is known only from trying to play.
  const [audioReady, setAudioReady] = useState(false);
  // Shown on every page, because a device that stays silent looks like one with nothing to report.
  const [speechProblem, setSpeechProblem] = useState<AssistantContextType['speechProblem']>(null);
  // A session left open in front is not being looked at, so its result must still be reported.
  const [attentive, setAttentive] = useState(true);
  // A call must not listen while the page itself talks. Counted, because texts queue up.
  const [speakingCount, setSpeakingCount] = useState(0);
  // Tells a call that it is the user's turn again.
  const [repliesRead, setRepliesRead] = useState(0);
  const deviceId = getAssistantDeviceId();
  const { chat, unseenNumbers, selectChat, selectNextAdded } = useAssistantChats(state?.chats, isPageOpen);
  const viewingSessionId = isPageOpen ? chat?.sessionId ?? null : openSessionId;

  const send = useCallback((message: Record<string, unknown>) => {
    const socket = socketRef.current;
    if (socket?.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify(message));
    }
  }, []);

  const sendPresence = useCallback(() => {
    send({
      type: 'presence',
      deviceId,
      deviceName: getDefaultDeviceName(),
      visible: document.visibilityState === 'visible',
      focused: document.hasFocus(),
      attentive,
      viewingSessionId,
      audioReady,
    });
  }, [attentive, audioReady, deviceId, send, viewingSessionId]);

  // The socket outlives a change of session, so it reads the latest sender through a ref.
  const sendPresenceRef = useRef(sendPresence);
  useEffect(() => {
    sendPresenceRef.current = sendPresence;
    sendPresence();
  }, [sendPresence]);

  useEffect(() => {
    const handleChange = () => sendPresenceRef.current();
    window.addEventListener('focus', handleChange);
    window.addEventListener('blur', handleChange);
    document.addEventListener('visibilitychange', handleChange);
    return () => {
      window.removeEventListener('focus', handleChange);
      window.removeEventListener('blur', handleChange);
      document.removeEventListener('visibilitychange', handleChange);
    };
  }, []);

  useEffect(() => {
    let touchedAt = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const handleTouch = () => {
      const now = Date.now();
      if (timer !== undefined && now - touchedAt < ATTENTION_STEP_MS) {
        return;
      }
      touchedAt = now;
      clearTimeout(timer);
      timer = setTimeout(() => {
        timer = undefined;
        setAttentive(false);
      }, ATTENTION_MS);
      setAttentive(true);
    };
    handleTouch();
    window.addEventListener('focus', handleTouch);
    for (const event of ATTENTION_EVENTS) {
      document.addEventListener(event, handleTouch, { capture: true, passive: true });
    }
    return () => {
      clearTimeout(timer);
      window.removeEventListener('focus', handleTouch);
      for (const event of ATTENTION_EVENTS) {
        document.removeEventListener(event, handleTouch, { capture: true });
      }
    };
  }, []);

  const speak = useCallback(async (text: string, voice: string | null, isReply = false) => {
    setSpeakingCount((count) => count + 1);
    const result = await speakVietnamese(text, voice).finally(() => {
      setSpeakingCount((count) => count - 1);
      if (isReply) {
        setRepliesRead((count) => count + 1);
      }
    });
    setSpeechProblem(result === 'spoken' ? null : result);
    if (result === 'blocked') {
      setAudioReady(false);
    }
  }, []);

  useEffect(() => {
    if (!isSignedIn || isMember) {
      return undefined;
    }

    let isClosed = false;
    let reconnectTimer: ReturnType<typeof setTimeout> | undefined;

    const connect = () => {
      const url = buildWebSocketUrl('/assistant-ws', token);
      if (!url) {
        return;
      }

      const socket = new WebSocket(url);
      socketRef.current = socket;
      socket.onopen = () => {
        setConnected(true);
        sendPresenceRef.current();
      };
      socket.onmessage = (event) => {
        let frame: AssistantFrame;
        try {
          frame = JSON.parse(event.data);
        } catch (error) {
          console.error('Error parsing assistant message:', error);
          return;
        }
        if (frame.type === 'state') {
          setState(frame.state);
          setAssistantVoice(frame.state.voice);
        } else if (frame.type === 'speak') {
          void speak(frame.text, frame.voice, frame.isReply);
        }
      };
      // Also reached when an attempt fails, so a server that restarts is found again.
      // A refusal for this account is final: retrying would only be refused again.
      socket.onclose = (event) => {
        if (isClosed) {
          return;
        }
        setConnected(false);
        if (event.code === MEMBER_FORBIDDEN_CLOSE_CODE) {
          return;
        }
        reconnectTimer = setTimeout(connect, RECONNECT_DELAY_MS);
      };
    };
    connect();

    return () => {
      isClosed = true;
      clearTimeout(reconnectTimer);
      const socket = socketRef.current;
      socketRef.current = null;
      if (socket) {
        socket.onopen = null;
        socket.onmessage = null;
        socket.onclose = null;
        socket.close();
      }
      setConnected(false);
    };
  }, [isMember, isSignedIn, speak, token]);

  const unlock = useCallback(async (isRequested: boolean) => {
    const isAllowed = await unlockVietnameseSpeech();
    if (isAllowed) {
      rememberAssistantAudioEnabled();
      setAudioReady(true);
      setSpeechProblem(null);
    } else if (isRequested) {
      setSpeechProblem('blocked');
    }
  }, []);

  // Every page load starts silent. On a device the user turned on before, the first
  // tap anywhere is enough, so nobody has to press the button again.
  useEffect(() => {
    if (audioReady) {
      return undefined;
    }

    const handleInteraction = () => {
      if (wasAssistantAudioEnabled()) {
        void unlock(false);
      }
    };
    for (const event of UNLOCKING_EVENTS) {
      document.addEventListener(event, handleInteraction, true);
    }
    return () => {
      for (const event of UNLOCKING_EVENTS) {
        document.removeEventListener(event, handleInteraction, true);
      }
    };
  }, [audioReady, unlock]);

  const voiceEnabled = state?.voiceEnabled ?? true;
  useEffect(() => {
    if (!voiceEnabled) {
      stopVietnameseSpeech();
    }
  }, [voiceEnabled]);

  const isReadAloud = connected && voiceEnabled
    && Boolean(state?.devices.some((device) => device.selected && device.connected && device.audioReady));
  useEffect(() => {
    setAssistantVoiceActive(isReadAloud);
    return () => setAssistantVoiceActive(false);
  }, [isReadAloud]);

  const value = useMemo<AssistantContextType>(() => ({
    state,
    connected,
    deviceId,
    audioReady,
    speechProblem,
    dismissSpeechProblem: () => setSpeechProblem(null),
    enableAudio: () => void unlock(true),
    markSeen: (sessionId) => send({ type: 'mark-seen', sessionId }),
    resolveApproval: (requestId, allow) => send({ type: 'resolve-approval', requestId, allow }),
    setVoiceEnabled: (enabled) => send({ type: 'set-voice-enabled', enabled }),
    setDeviceSelected: (id, selected) => send({ type: 'set-device-selected', deviceId: id, selected }),
    renameDevice: (id, name) => send({ type: 'rename-device', deviceId: id, name }),
    forgetDevice: (id) => send({ type: 'forget-device', deviceId: id }),
    readSummary: () => send({ type: 'read-summary' }),
    setVoice: (voice) => send({ type: 'set-voice', voice }),
    previewVoice: (voice) => send({ type: 'preview-voice', voice }),
    openChat: () => send({ type: 'open-chat' }),
    chat,
    selectChat,
    unseenChatNumbers: unseenNumbers,
    addChat: () => {
      selectNextAdded();
      send({ type: 'add-chat' });
    },
    closeChat: (sessionId) => send({ type: 'close-chat', sessionId }),
    startNewChat: () => send({ type: 'new-chat', sessionId: chat?.sessionId }),
    speakNextReply: () => send({ type: 'speak-next-reply', sessionId: chat?.sessionId }),
    forgetRemembered: (id) => send({ type: 'forget-remembered', id }),
    pauseAsking: () => send({ type: 'pause-asking' }),
    resumeAsking: () => send({ type: 'resume-asking' }),
    setReminder: (reminder) => send({ type: 'set-reminder', ...reminder }),
    finishReminder: (id) => send({ type: 'finish-reminder', id }),
    snoozeReminder: (id, minutes) => send({ type: 'snooze-reminder', id, minutes }),
    saveNote: (note) => send({ type: 'save-note', ...note }),
    removeAgendaItem: (id) => send({ type: 'remove-agenda-item', id }),
    isSpeaking: speakingCount > 0,
    repliesRead,
    startCall: () => send({ type: 'start-call', sessionId: chat?.sessionId }),
    endCall: () => send({ type: 'end-call' }),
    speakHere: (text) => void speak(text, state?.voice ?? null),
    stopSpeaking: stopVietnameseSpeech,
  }), [
    audioReady, chat, connected, deviceId, repliesRead, selectChat, selectNextAdded, send, speak, speakingCount, speechProblem,
    state, unlock, unseenNumbers,
  ]);

  return <AssistantContext.Provider value={value}>{children}</AssistantContext.Provider>;
}
