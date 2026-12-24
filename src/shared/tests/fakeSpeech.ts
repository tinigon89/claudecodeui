import { vi } from 'vitest';

type FakeAudioBehaviour = {
  /** What `play()` rejects with, by error name; null lets it play. */
  refuse: string | null;
  /** Keeps a clip playing until the test ends it. */
  hold: boolean;
};

type FakeUtterance = {
  text: string;
  lang: string;
  voice: { lang: string } | null;
  volume: number;
  onend: (() => void) | null;
  onerror: ((event: { error: string }) => void) | null;
};

/** Browsers refuse a clip whose header is wrong, so the stand-in does as well. */
const isWav = (dataUrl: string): boolean => {
  const bytes = Buffer.from(dataUrl.split(',')[1], 'base64');
  return bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 16) === 'WAVEfmt '
    && bytes.readUInt32LE(4) === bytes.length - 8 && bytes.readUInt32LE(40) === bytes.length - 44 && bytes.length > 44;
};

/**
 * Installs stand-ins for everything that makes sound in a browser, none of which
 * jsdom has: the audio element, blob URLs and speech synthesis. `events` lists what
 * a person would hear, in order. Undo it with `vi.unstubAllGlobals()`.
 */
export const installFakeSpeech = (options: { browserVoices?: string[]; synthesisError?: string } = {}) => {
  const events: string[] = [];
  const audio: FakeAudioBehaviour = { refuse: null, hold: false };
  const elements: FakeAudio[] = [];
  let voices = (options.browserVoices ?? []).map((lang) => ({ lang }));
  const synthesisEvents = new EventTarget();
  let blobCount = 0;
  const revoked: string[] = [];

  class FakeAudio extends EventTarget {
    private source = '';
    private loads = 0;

    constructor() {
      super();
      elements.push(this);
    }

    get src() {
      return this.source;
    }

    set src(url: string) {
      this.source = url;
      this.load();
    }

    load() {
      this.loads += 1;
    }

    async play() {
      const { loads } = this;
      await Promise.resolve();
      if (loads !== this.loads) {
        // Browsers give up a play that has not started when something else is loaded.
        throw Object.assign(new Error('interrupted by a new load'), { name: 'AbortError' });
      }
      if (audio.refuse) {
        throw Object.assign(new Error(audio.refuse), { name: audio.refuse });
      }
      if (this.src.startsWith('data:')) {
        if (!isWav(this.src)) {
          throw Object.assign(new Error('no supported source'), { name: 'NotSupportedError' });
        }
        events.push('unlock');
        return;
      }
      events.push(`play ${this.src}`);
      if (!audio.hold) {
        setTimeout(() => this.end(), 0);
      }
    }

    pause() {
      this.dispatchEvent(new Event('pause'));
    }

    end() {
      events.push(`end ${this.src}`);
      this.dispatchEvent(new Event('ended'));
    }
  }

  vi.stubGlobal('Audio', FakeAudio);
  vi.stubGlobal('URL', Object.assign(class extends URL {}, {
    createObjectURL: () => `blob:${++blobCount}`,
    revokeObjectURL: (url: string) => revoked.push(url),
  }));
  vi.stubGlobal('SpeechSynthesisUtterance', class {
    lang = '';
    voice = null;
    volume = 1;
    onend = null;
    onerror = null;

    constructor(readonly text: string) {}
  });
  vi.stubGlobal('speechSynthesis', {
    getVoices: () => voices,
    addEventListener: synthesisEvents.addEventListener.bind(synthesisEvents),
    removeEventListener: synthesisEvents.removeEventListener.bind(synthesisEvents),
    cancel: () => events.push('cancel'),
    speak: (utterance: FakeUtterance) => {
      if (!utterance.text.trim()) {
        return;
      }
      if (options.synthesisError) {
        const error = options.synthesisError;
        setTimeout(() => utterance.onerror?.({ error }), 0);
        return;
      }
      events.push(`browser ${utterance.voice?.lang}: ${utterance.text}`);
      setTimeout(() => utterance.onend?.(), 0);
    },
  });

  return {
    events,
    audio,
    elements,
    revoked,
    loadBrowserVoices(langs: string[]) {
      voices = langs.map((lang) => ({ lang }));
      synthesisEvents.dispatchEvent(new Event('voiceschanged'));
    },
  };
};
