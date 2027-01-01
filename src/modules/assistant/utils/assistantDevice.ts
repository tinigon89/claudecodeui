/** One browser is one device to the assistant; these keep what it must remember about itself. */

const DEVICE_ID_KEY = 'assistantDeviceId';
const AUDIO_ENABLED_KEY = 'assistantAudioEnabled';
const SELECTED_ASSISTANT_KEY = 'assistantSelected';

/** Holds for this page load what a browser that refuses localStorage cannot keep. */
let pageDeviceId: string | null = null;

const read = (key: string): string | null => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};

const write = (key: string, value: string): void => {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Private mode or full storage: the value lasts for this page load only.
  }
};

/** This browser's id, made on first use. Read by AssistantProvider. */
export const getAssistantDeviceId = (): string => {
  pageDeviceId ??= read(DEVICE_ID_KEY);
  if (!pageDeviceId) {
    // Not `crypto.randomUUID`: browsers leave it out on http://<LAN IP>, where a phone opens the app.
    pageDeviceId = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('');
    write(DEVICE_ID_KEY, pageDeviceId);
  }
  return pageDeviceId;
};

/** The name a device starts with; the user can rename it. Read by AssistantProvider. */
export const getDefaultDeviceName = (): 'Điện thoại' | 'Máy tính' =>
  /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent) ? 'Điện thoại' : 'Máy tính';

/** Whether the user turned sound on here before, so a later page load can do it at the first tap. Read by AssistantProvider. */
export const wasAssistantAudioEnabled = (): boolean => read(AUDIO_ENABLED_KEY) === '1';

/** The assistant this browser last talked to, by number. Read by useAssistantChats. */
export const readSelectedAssistant = (): number => Number(read(SELECTED_ASSISTANT_KEY)) || 1;

/** Called by useAssistantChats when the user picks another assistant. */
export const saveSelectedAssistant = (number: number): void => write(SELECTED_ASSISTANT_KEY, String(number));

/** Called by AssistantProvider once the browser let this device play sound. */
export const rememberAssistantAudioEnabled = (): void => write(AUDIO_ENABLED_KEY, '1');
