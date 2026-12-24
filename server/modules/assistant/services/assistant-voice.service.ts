import type { AnyRecord, AssistantVoice } from '@/shared/types.js';
import { ASSISTANT_VOICE_CONFIG_KEY } from '@/shared/utils.js';

const MAX_RESTARTS = 3;
const RESTART_WINDOW_MS = 10 * 60 * 1000;

/**
 * Used by the Assistant module: keeps the local voice server running and knows
 * its voices. One that already answers, for example left by a CloudCLI that was
 * killed, is used as it is and never stopped from here.
 */
export function createAssistantVoice(deps: {
  /** Null: the voice server is started by someone else, or there is none. */
  executable: string | null;
  baseUrl: string | null;
  spawn(executable: string): { onExit(listener: () => void): void; kill(): void };
  fetchJson(url: string): Promise<unknown>;
  config: { get(key: string): string | null; set(key: string, value: string): void };
  now(): number;
}) {
  let child: ReturnType<typeof deps.spawn> | null = null;
  let isStarted = false;
  let isChecking = false;
  /** When it was started again after the first time, for the restart limit. */
  let restarts: number[] = [];
  let hasSpawned = false;

  const fetchVoices = async (): Promise<AssistantVoice[]> => {
    const data = await deps.fetchJson(`${deps.baseUrl}/voices`) as AnyRecord | null;
    const entries: unknown[] = Array.isArray(data?.voices) ? data.voices : [];
    return entries.flatMap((entry) => {
      const { id, name, description, isDefault } = (entry ?? {}) as AnyRecord;
      return typeof id === 'string' && typeof name === 'string'
        ? [{ id, name, description: typeof description === 'string' ? description : '', isDefault: isDefault === true }]
        : [];
    });
  };

  const spawnChild = (executable: string) => {
    const now = deps.now();
    restarts = restarts.filter((time) => now - time < RESTART_WINDOW_MS);
    if (hasSpawned) {
      if (restarts.length >= MAX_RESTARTS) {
        return;
      }
      restarts.push(now);
    }
    hasSpawned = true;

    const started = deps.spawn(executable);
    child = started;
    started.onExit(() => {
      if (child === started) {
        child = null;
        void ensureRunning();
      }
    });
  };

  const ensureRunning = async (): Promise<void> => {
    if (!isStarted || !deps.executable || !deps.baseUrl || child || isChecking) {
      return;
    }
    isChecking = true;
    try {
      const isAnswering = await fetchVoices().then(() => true, () => false);
      if (!isAnswering && isStarted) {
        spawnChild(deps.executable);
      }
    } catch (error) {
      console.error('[Assistant] Could not start the voice server', { error: error instanceof Error ? error.message : String(error) });
    } finally {
      isChecking = false;
    }
  };

  const listVoices = async (): Promise<AssistantVoice[]> => {
    if (!deps.baseUrl) {
      return [];
    }
    try {
      return await fetchVoices();
    } catch {
      void ensureRunning();
      return [];
    }
  };

  return {
    start(): void {
      isStarted = true;
      void ensureRunning();
    },

    stop(): void {
      isStarted = false;
      const running = child;
      child = null;
      running?.kill();
    },

    /** Empty while no voice server answers; clients then use the browser's voice. */
    listVoices,

    /** Null until the user chose one: the voice server's own default reads. */
    current: (): string | null => deps.config.get(ASSISTANT_VOICE_CONFIG_KEY),

    async select(id: string): Promise<boolean> {
      const isKnown = (await listVoices()).some((voice) => voice.id === id);
      if (isKnown) {
        deps.config.set(ASSISTANT_VOICE_CONFIG_KEY, id);
      }
      return isKnown;
    },
  };
}
