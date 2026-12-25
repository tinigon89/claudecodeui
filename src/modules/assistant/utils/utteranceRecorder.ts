import { createSpeechDetector } from '@/modules/assistant/utils/speechDetector';
import { createAudioRecorder } from '@/shared/utils';

const CHECK_MS = 50;
/** A recording that caught nothing is started over, so the silence before the first word stays short. */
const MAX_QUIET_MS = 15_000;

/** An open microphone, for as long as a call lasts. */
export type Microphone = {
  /** Resolves with the next thing somebody says, or null when `signal` ends the wait. */
  recordUtterance(signal: AbortSignal, onSpeaking: () => void): Promise<Blob | null>;
  close(): void;
};

/** Opens the microphone; must be called inside a tap. `onLost` when the system takes it away. Used by useAssistantCall. */
export async function openMicrophone(onLost: () => void): Promise<Microphone> {
  // Made before the first wait: iPhones only let one start that a tap asked for.
  const context = new AudioContext();
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
  } catch (error) {
    void context.close();
    throw error;
  }
  void context.resume();
  const analyser = context.createAnalyser();
  analyser.fftSize = 1024;
  context.createMediaStreamSource(stream).connect(analyser);
  const samples = new Float32Array(analyser.fftSize);
  stream.getAudioTracks()[0]?.addEventListener('ended', onLost);

  const readLevel = (): number => {
    analyser.getFloatTimeDomainData(samples);
    return Math.sqrt(samples.reduce((sum, sample) => sum + sample * sample, 0) / samples.length);
  };

  /** Null when nothing was said, for the caller to start over. */
  const recordOnce = (signal: AbortSignal, onSpeaking: () => void): Promise<Blob | null> => new Promise((resolve) => {
    const recorder = createAudioRecorder(stream);
    const detector = createSpeechDetector();
    const chunks: Blob[] = [];
    const startedAt = performance.now();
    let isSpeaking = false;
    let isKept = false;

    const finish = (keep: boolean) => {
      clearInterval(timer);
      signal.removeEventListener('abort', cancel);
      isKept = keep;
      if (recorder.state === 'inactive') {
        resolve(null);
      } else {
        recorder.stop();
      }
    };
    const cancel = () => finish(false);
    recorder.ondataavailable = (event) => {
      if (event.data.size > 0) chunks.push(event.data);
    };
    recorder.onstop = () => resolve(isKept ? new Blob(chunks, { type: recorder.mimeType || 'audio/webm' }) : null);

    const timer = setInterval(() => {
      const now = performance.now();
      const speech = detector.feed(readLevel(), now);
      if (speech === 'speaking' && !isSpeaking) {
        isSpeaking = true;
        onSpeaking();
      } else if (speech === 'ended') {
        finish(true);
      } else if (speech === 'quiet' && now - startedAt > MAX_QUIET_MS) {
        finish(false);
      }
    }, CHECK_MS);
    signal.addEventListener('abort', cancel);
    recorder.start();
  });

  return {
    async recordUtterance(signal, onSpeaking) {
      while (!signal.aborted) {
        const utterance = await recordOnce(signal, onSpeaking);
        if (utterance && !signal.aborted) {
          return utterance;
        }
      }
      return null;
    },
    close() {
      stream.getTracks().forEach((track) => track.stop());
      void context.close();
    },
  };
}
