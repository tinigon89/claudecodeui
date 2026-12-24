import type { assistantDb } from '@/modules/database/index.js';
import type { AssistantDevice, AssistantPresence } from '@/shared/types.js';

const VOICE_ENABLED_KEY = 'assistant_voice_enabled';
/** Set once any device was chosen, so turning them all off is never undone. */
const DEVICE_CHOSEN_KEY = 'assistant_device_chosen';
const MAX_DEVICE_NAME_CHARS = 40;

/**
 * Used by the Assistant module: knows every open tab and names the one that
 * speaks on each selected device. The server decides because browser locks do
 * not exist on `http://<LAN IP>` and could not coordinate two devices anyway.
 */
export function createAssistantDevices(deps: {
  store: Pick<typeof assistantDb, 'upsertDevice' | 'listDevices' | 'renameDevice' | 'setDeviceSelected' | 'deleteDevice'>;
  config: { get(key: string): string | null; set(key: string, value: string): void };
  now(): number;
}) {
  const tabs = new Map<string, AssistantPresence & { updatedAt: number }>();

  const select = (deviceId: string, selected: boolean) => {
    deps.store.setDeviceSelected(deviceId, selected);
    deps.config.set(DEVICE_CHOSEN_KEY, '1');
  };
  const isConnected = (deviceId: string) => [...tabs.values()].some((tab) => tab.deviceId === deviceId);
  const isVoiceEnabled = () => deps.config.get(VOICE_ENABLED_KEY) !== '0';

  return {
    updatePresence(connectionId: string, presence: AssistantPresence): void {
      const previous = tabs.get(connectionId);
      tabs.set(connectionId, { ...presence, updatedAt: deps.now() });
      if (previous?.deviceId !== presence.deviceId) {
        deps.store.upsertDevice(presence.deviceId, presence.deviceName);
      }
      if (presence.audioReady && deps.config.get(DEVICE_CHOSEN_KEY) !== '1') {
        select(presence.deviceId, true);
      }
    },

    disconnect(connectionId: string): void {
      tabs.delete(connectionId);
    },

    list(): AssistantDevice[] {
      return deps.store.listDevices().map((device) => {
        const open = [...tabs.values()].filter((tab) => tab.deviceId === device.deviceId);
        return { ...device, connected: open.length > 0, audioReady: open.some((tab) => tab.audioReady) };
      });
    },

    /** At most one connection per selected device; none while voice is off. */
    pickSpeakers(): string[] {
      if (!isVoiceEnabled()) {
        return [];
      }
      return deps.store.listDevices().filter((device) => device.selected).flatMap((device) => {
        const [best] = [...tabs.entries()]
          .filter(([, tab]) => tab.deviceId === device.deviceId && tab.audioReady)
          .sort(([, a], [, b]) =>
            Number(b.focused) - Number(a.focused)
            || Number(b.visible) - Number(a.visible)
            || b.updatedAt - a.updatedAt);
        return best ? [best[0]] : [];
      });
    },

    isBeingViewed(sessionId: string): boolean {
      return [...tabs.values()].some((tab) =>
        tab.visible && tab.focused && tab.attentive && tab.viewingSessionId === sessionId);
    },

    setSelected: select,

    rename(deviceId: string, name: string): void {
      const trimmed = name.trim().slice(0, MAX_DEVICE_NAME_CHARS).trim();
      if (trimmed) {
        deps.store.renameDevice(deviceId, trimmed);
      }
    },

    /** An open one stays: its tab registered only once, and would be left without its row. */
    forget(deviceId: string): void {
      if (!isConnected(deviceId)) {
        deps.store.deleteDevice(deviceId);
      }
    },

    isVoiceEnabled,

    setVoiceEnabled(enabled: boolean): void {
      deps.config.set(VOICE_ENABLED_KEY, enabled ? '1' : '0');
    },
  };
}
