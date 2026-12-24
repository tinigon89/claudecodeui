import { api } from '@/shared/api';

/**
 * Reads Vietnamese text aloud: with the AI voice the server offers, else with the
 * browser's own Vietnamese voice. Lives outside React, because one audio element
 * must stay the same for the whole page: phones only let an element play sound
 * once a tap started it.
 */

type SpeechResult = 'spoken' | 'blocked' | 'no-voice';

/** Longest wait for the AI voice, which includes loading its model after a quiet spell. */
const AI_VOICE_TIMEOUT_MS = 10_000;

/**
 * Sentences are asked for together up to this length. A whole report can take the
 * voice server longer than the limit above, and with parts the first is heard sooner.
 */
const PART_CHARS = 120;

/** Longest wait for the browser's voice list, which Chrome fills after the page loads. */
const BROWSER_VOICES_TIMEOUT_MS = 2000;

/** A clip whose end never arrives (a phone call, a browser bug) is given up on after this, so later reports are heard. */
const readingLimitMs = (text: string): number => 15_000 + text.length * 150;

/** 10 ms of silence (8 kHz, 8 bit, mono), to start the element inside a tap. */
const SILENT_WAV = 'data:audio/wav;base64,UklGRnQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YVAAAACAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgA==';

let audio: HTMLAudioElement | null = null;
let isUnlocked = false;
/** Ends when the last text handed over was read, so reports never overlap. */
let queue: Promise<unknown> = Promise.resolve();
/** Aborted, and replaced, to stop everything handed over so far. */
let stopSignal = new AbortController();

const getAudio = (): HTMLAudioElement => (audio ??= new Audio());

const isErrorNamed = (error: unknown, name: string): boolean => error instanceof Error && error.name === name;

/** Whole sentences, grouped to about `PART_CHARS`. A full stop inside a word, as in 1.37, ends nothing. */
const splitIntoParts = (text: string): string[] => {
  const parts: string[] = [];
  for (const sentence of text.match(/\S[^]*?(?:[.!?…]+(?=\s)|$)/g) ?? []) {
    const last = parts.at(-1);
    if (last !== undefined && last.length + sentence.length < PART_CHARS) {
      parts[parts.length - 1] = `${last} ${sentence}`;
    } else {
      parts.push(sentence);
    }
  }
  return parts;
};

/** Resolves at the first of `subscribe`'s callback, `timeoutMs`, or a stop. */
const waitFor = (
  subscribe: (done: () => void, signal: AbortSignal) => void,
  timeoutMs: number,
  stopped?: AbortSignal,
): Promise<void> => new Promise((resolve) => {
  const listeners = new AbortController();
  const done = () => {
    clearTimeout(timer);
    listeners.abort();
    resolve();
  };
  const timer = setTimeout(done, timeoutMs);
  stopped?.addEventListener('abort', done, { signal: listeners.signal });
  subscribe(done, listeners.signal);
});

/** The AI voice's audio for `text`, or null when it does not answer in time. */
const fetchAiVoice = async (text: string, voice: string | null, stopped: AbortSignal): Promise<Blob | null> => {
  const request = new AbortController();
  const abort = () => request.abort();
  const timer = setTimeout(abort, AI_VOICE_TIMEOUT_MS);
  stopped.addEventListener('abort', abort);
  try {
    const response = await api.voice.tts(text, {
      headers: voice ? { 'x-voice-tts-voice': voice } : {},
      signal: request.signal,
    });
    return response.ok ? await response.blob() : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    stopped.removeEventListener('abort', abort);
  }
};

/** Plays one clip to its end. `failed` when the browser cannot play it at all. */
const playClip = async (clip: Blob, text: string, stopped: AbortSignal): Promise<'spoken' | 'blocked' | 'failed'> => {
  const element = getAudio();
  const url = URL.createObjectURL(clip);
  try {
    element.src = url;
    await element.play();
    await waitFor((done, signal) => {
      // `pause`: the system took the sound away, as for a phone call.
      for (const event of ['ended', 'error', 'pause']) {
        element.addEventListener(event, done, { signal });
      }
    }, readingLimitMs(text), stopped);
    if (stopped.aborted) {
      element.pause();
    }
    return 'spoken';
  } catch (error) {
    return isErrorNamed(error, 'NotAllowedError') ? 'blocked' : 'failed';
  } finally {
    URL.revokeObjectURL(url);
  }
};

const findVietnameseVoice = (): SpeechSynthesisVoice | undefined =>
  // Android writes vi_VN.
  speechSynthesis.getVoices().find((candidate) => /^vi([-_]|$)/i.test(candidate.lang));

/** Reads with the browser's own voice; never with one for another language, which nobody could follow. */
const speakWithBrowser = async (text: string, stopped: AbortSignal): Promise<SpeechResult> => {
  if (typeof speechSynthesis === 'undefined' || typeof SpeechSynthesisUtterance === 'undefined') {
    return 'no-voice';
  }

  if (speechSynthesis.getVoices().length === 0) {
    await waitFor((done, signal) => {
      speechSynthesis.addEventListener('voiceschanged', done, { signal });
    }, BROWSER_VOICES_TIMEOUT_MS, stopped);
  }
  const voice = findVietnameseVoice();
  if (!voice) {
    return 'no-voice';
  }

  const utterance = new SpeechSynthesisUtterance(text);
  utterance.voice = voice;
  utterance.lang = voice.lang;
  let result: SpeechResult = 'spoken';
  await waitFor((done) => {
    utterance.onend = done;
    utterance.onerror = (event) => {
      if (event.error === 'not-allowed') {
        result = 'blocked';
      }
      done();
    };
    speechSynthesis.speak(utterance);
  }, readingLimitMs(text), stopped);
  if (stopped.aborted) {
    speechSynthesis.cancel();
  }
  return result;
};

const speakNow = async (text: string, voice: string | null, stopped: AbortSignal): Promise<SpeechResult> => {
  if (stopped.aborted) {
    return 'spoken';
  }

  const parts = splitIntoParts(text);
  // Also ends the request for a part that will not be played after all.
  const requests = new AbortController();
  const abort = () => requests.abort();
  stopped.addEventListener('abort', abort);
  try {
    let next = parts.length > 0 ? fetchAiVoice(parts[0], voice, requests.signal) : null;
    for (let index = 0; next; index += 1) {
      const clip = await next;
      if (stopped.aborted) {
        return 'spoken';
      }
      // Asked for while this part plays, so the voice does not pause between them.
      next = clip && index + 1 < parts.length ? fetchAiVoice(parts[index + 1], voice, requests.signal) : null;
      const result = clip ? await playClip(clip, parts[index], stopped) : 'failed';
      if (stopped.aborted) {
        return 'spoken';
      }
      if (result === 'blocked') {
        isUnlocked = false;
        return 'blocked';
      }
      if (result === 'failed') {
        return await speakWithBrowser(parts.slice(index).join(' '), stopped);
      }
    }
    return 'spoken';
  } finally {
    stopped.removeEventListener('abort', abort);
    abort();
  }
};

/**
 * Reads `text` after everything handed over before it. `voice` is a voice id of the
 * local voice server, null for its default. Called by AssistantProvider.
 */
export const speakVietnamese = (text: string, voice: string | null): Promise<SpeechResult> => {
  const { signal } = stopSignal;
  const result = queue.then(() => speakNow(text, voice, signal));
  queue = result.catch(() => undefined);
  return result;
};

/** Stops the text being read and drops the ones waiting. Called by AssistantProvider when the voice is turned off. */
export const stopVietnameseSpeech = (): void => {
  stopSignal.abort();
  stopSignal = new AbortController();
};

/**
 * Asks the browser to let this page make sound; must be called inside a tap or a key
 * press. False when it refused. Called by AssistantProvider.
 */
export const unlockVietnameseSpeech = async (): Promise<boolean> => {
  if (isUnlocked) {
    return true;
  }

  const element = getAudio();
  // Loading it again would cut off the start a tap just before this one asked for.
  if (element.src !== SILENT_WAV) {
    element.src = SILENT_WAV;
  }
  const started = element.play();
  if (typeof speechSynthesis !== 'undefined' && typeof SpeechSynthesisUtterance !== 'undefined') {
    // Phones hold the browser's own voice back in the same way.
    speechSynthesis.speak(new SpeechSynthesisUtterance(''));
  }
  try {
    await started;
    isUnlocked = true;
  } catch {
    isUnlocked = false;
  }
  return isUnlocked;
};
