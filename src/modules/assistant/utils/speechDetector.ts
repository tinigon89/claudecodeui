/** Quieter than this is never speech, however silent the room. */
const MIN_SPEECH_LEVEL = 0.012;
/** How far speech must stand out from the room's own noise. */
const NOISE_FACTOR = 3;
/** Speech in a noisy room; a noise floor above this would drown any voice. */
const MAX_NOISE_FLOOR = 0.05;
/** A click or a cough is over sooner. */
const MIN_SPEECH_MS = 250;
/** Long enough to think of the next word. */
const END_SILENCE_MS = 1300;
const MAX_UTTERANCE_MS = 60_000;

type SpeechState = 'quiet' | 'speaking' | 'ended';

/**
 * Tells from the loudness of a microphone when somebody starts and stops
 * talking. `feed` it a level from 0 to 1 every few hundredths of a second;
 * after `ended` it must not be used again. Used by utteranceRecorder.
 */
export function createSpeechDetector(): { feed(level: number, now: number): SpeechState } {
  let noiseFloor = MIN_SPEECH_LEVEL / NOISE_FACTOR;
  let loudMs = 0;
  let lastFeedAt: number | null = null;
  let startedAt: number | null = null;
  let lastLoudAt = 0;

  return {
    feed(level, now) {
      // A page in the background is fed late; the gap says nothing about what was heard in it.
      const elapsed = lastFeedAt === null ? 0 : Math.min(now - lastFeedAt, 200);
      lastFeedAt = now;
      const isLoud = level > Math.max(MIN_SPEECH_LEVEL, noiseFloor * NOISE_FACTOR);

      if (startedAt === null) {
        if (isLoud) {
          loudMs += elapsed;
          lastLoudAt = now;
          if (loudMs >= MIN_SPEECH_MS) {
            startedAt = now;
            return 'speaking';
          }
        } else {
          loudMs = Math.max(0, loudMs - elapsed);
        }
        // Slow to rise, so the first words do not become the noise; quick to fall.
        noiseFloor = Math.min(MAX_NOISE_FLOOR, noiseFloor + (level - noiseFloor) * (level > noiseFloor ? 0.01 : 0.2));
        return 'quiet';
      }

      if (isLoud) {
        lastLoudAt = now;
      }
      return now - lastLoudAt >= END_SILENCE_MS || now - startedAt >= MAX_UTTERANCE_MS ? 'ended' : 'speaking';
    },
  };
}
