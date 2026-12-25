import { useCallback, useEffect, useRef, useState } from 'react';

import { useAssistant } from '@/modules/assistant/context/AssistantProvider';
import { openMicrophone, type Microphone } from '@/modules/assistant/utils/utteranceRecorder';
import { transcribeVoice } from '@/shared/api';
import { getRecordingFileName } from '@/shared/utils';

/** `listening` waits for the user, `hearing` has them talking, `transcribing` writes it down, `thinking` waits for the answer. */
type CallPhase = 'starting' | 'listening' | 'hearing' | 'transcribing' | 'thinking';

const HANG_UP = /^(kết thúc|dừng|tắt|ngắt|cúp) (cuộc gọi|máy)( đi| nhé| nha| giúp mình)?$|^(tạm biệt|bái bai|bye bye)( nhé| nha)?$/i;
/** What Whisper writes down when there was only noise: lines from the videos it learned from. */
const NOISE_TRANSCRIPT = /hãy subscribe|đăng ký kênh|ghiền mì gõ|cảm ơn các bạn đã (theo dõi|xem)|hẹn gặp lại các bạn/i;

/** Half a second of silence (8 kHz, 8 bit, mono). */
function createSilentClip(): Blob {
  const samples = 4000;
  const header = new DataView(new ArrayBuffer(44));
  const writeText = (offset: number, value: string) => [...value].forEach((letter, index) => header.setUint8(offset + index, letter.charCodeAt(0)));
  writeText(0, 'RIFF');
  header.setUint32(4, 36 + samples, true);
  writeText(8, 'WAVEfmt ');
  header.setUint32(16, 16, true);
  header.setUint16(20, 1, true);
  header.setUint16(22, 1, true);
  header.setUint32(24, 8000, true);
  header.setUint32(28, 8000, true);
  header.setUint16(32, 1, true);
  header.setUint16(34, 8, true);
  writeText(36, 'data');
  header.setUint32(40, samples, true);
  return new Blob([header, new Uint8Array(samples).fill(128)], { type: 'audio/wav' });
}

const cleanTranscript = (text: string) => text.trim().replace(/[.!?…,\s]+$/u, '');

const describeStartError = (error: unknown): string => {
  if (!navigator.mediaDevices) {
    return 'Trình duyệt chỉ cho dùng micro khi mở qua HTTPS hoặc ngay trên máy tính này.';
  }
  const name = error instanceof Error ? error.name : '';
  if (name === 'NotAllowedError') return 'Micro đang bị chặn. Hãy cho phép micro cho trang này.';
  if (name === 'NotFoundError') return 'Không tìm thấy micro.';
  return 'Không mở được micro.';
};

/**
 * Used by AssistantPage: a hands-free conversation. It listens until the user
 * stops talking, hands the words to the chat through `spokenMessage`, waits for
 * the answer to be read out, and listens again.
 */
export function useAssistantCall(pendingRequestId: string | null) {
  const { connected, isSpeaking, repliesRead, enableAudio, startCall, endCall, speakHere, stopSpeaking } = useAssistant();
  // Null while there is no call; decides whether the microphone records.
  const [phase, setPhase] = useState<CallPhase | null>(null);
  // Starts the next recording. The phase alone cannot: when the words are written down at once,
  // React sees it go from listening to listening.
  const [recordingId, setRecordingId] = useState(0);
  // Shown instead of failing silently, because the user may not be looking.
  const [problem, setProblem] = useState<string | null>(null);
  // The chat sends it once per id, so saying the same thing twice sends it twice.
  const [spokenMessage, setSpokenMessage] = useState<{ id: number; text: string } | null>(null);
  const microphoneRef = useRef<Microphone | null>(null);
  /** Rises with every call that starts or ends, so what an older one still waits for is ignored. */
  const callIdRef = useRef(0);
  const isActive = phase !== null;

  // The provider makes new actions with every state; the call must not restart with them.
  const actionsRef = useRef({ startCall, endCall, speakHere, stopSpeaking });
  useEffect(() => {
    actionsRef.current = { startCall, endCall, speakHere, stopSpeaking };
  });

  const stop = useCallback(() => {
    callIdRef.current += 1;
    microphoneRef.current?.close();
    microphoneRef.current = null;
    setPhase(null);
    actionsRef.current.stopSpeaking();
  }, []);

  const start = useCallback(async () => {
    callIdRef.current += 1;
    const callId = callIdRef.current;
    setProblem(null);
    setPhase('starting');
    enableAudio();
    try {
      const microphone = await openMicrophone(() => {
        if (callIdRef.current === callId) {
          stop();
          setProblem('Micro đã bị ngắt, nên cuộc gọi dừng lại.');
        }
      });
      if (callIdRef.current !== callId) {
        microphone.close();
        return;
      }
      microphoneRef.current = microphone;
      setPhase('listening');
      // Both voice models are unloaded after a quiet spell and take seconds to come back.
      // The greeting wakes one of them and tells the user they can talk; the clip wakes the other.
      actionsRef.current.speakHere('Mình nghe đây.');
      transcribeVoice(createSilentClip(), 'silence.wav').catch(() => undefined);
    } catch (error) {
      if (callIdRef.current === callId) {
        setPhase(null);
        setProblem(describeStartError(error));
      }
    }
  }, [enableAudio, stop]);

  // Told again after a reconnection, which the server takes for a new tab.
  useEffect(() => {
    if (!isActive || !connected) {
      return undefined;
    }
    actionsRef.current.startCall();
    return () => actionsRef.current.endCall();
  }, [connected, isActive]);

  // Leaving the page hangs up.
  useEffect(() => () => {
    callIdRef.current += 1;
    microphoneRef.current?.close();
    microphoneRef.current = null;
  }, []);

  // A dark phone screen stops the microphone. Not every browser can keep it on.
  useEffect(() => {
    if (!isActive) {
      return undefined;
    }
    let isOver = false;
    let lock: WakeLockSentinel | undefined;
    navigator.wakeLock?.request('screen').then((granted) => {
      lock = granted;
      if (isOver) void granted.release();
    }).catch(() => undefined);
    return () => {
      isOver = true;
      void lock?.release();
    };
  }, [isActive]);

  // Off while the page talks: the microphone would hear the assistant and answer it.
  const isListening = (phase === 'listening' || phase === 'hearing') && !isSpeaking;
  useEffect(() => {
    const microphone = microphoneRef.current;
    if (!isListening || !microphone) {
      return undefined;
    }
    const waiting = new AbortController();
    const callId = callIdRef.current;
    const listenAgain = () => {
      setPhase('listening');
      setRecordingId((id) => id + 1);
    };
    void (async () => {
      const recording = await microphone.recordUtterance(waiting.signal, () => setPhase('hearing'));
      if (!recording) {
        return;
      }
      setPhase('transcribing');
      try {
        const response = await transcribeVoice(recording, getRecordingFileName(recording.type));
        if (!response.ok) {
          throw new Error(`transcribe ${response.status}`);
        }
        const text = cleanTranscript(String((await response.json())?.text ?? ''));
        if (callIdRef.current !== callId) {
          return;
        }
        setProblem(null);
        if (HANG_UP.test(text)) {
          stop();
        } else if (!text || NOISE_TRANSCRIPT.test(text)) {
          listenAgain();
        } else {
          setSpokenMessage((previous) => ({ id: (previous?.id ?? 0) + 1, text }));
          setPhase('thinking');
        }
      } catch (error) {
        console.error('Error transcribing in a call:', error);
        if (callIdRef.current === callId) {
          setProblem('Không chép được lời vừa nói. Hãy nói lại.');
          listenAgain();
        }
      }
    })();
    return () => waiting.abort();
  }, [isListening, recordingId, stop]);

  // An answer was read out, so it is the user's turn.
  useEffect(() => {
    setPhase((current) => (current === 'thinking' ? 'listening' : current));
  }, [repliesRead]);

  // Nobody in a call looks at the screen, and the assistant waits until they do.
  useEffect(() => {
    if (isActive && pendingRequestId) {
      actionsRef.current.speakHere('Có một việc cần bạn duyệt trên màn hình.');
    }
  }, [isActive, pendingRequestId]);

  return {
    phase,
    isSpeaking: isActive && isSpeaking,
    isWaitingForApproval: phase === 'thinking' && pendingRequestId !== null,
    problem,
    spokenMessage,
    start,
    stop,
    /** Cuts the answer short, or stops waiting for one: the user talks next. */
    takeTurn: () => {
      stopSpeaking();
      setPhase('listening');
    },
  };
}
