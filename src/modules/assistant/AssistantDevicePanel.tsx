import { Pencil, Trash2, Volume2 } from 'lucide-react';
import { useState } from 'react';
import type { FormEvent } from 'react';

import { useAssistant } from '@/modules/assistant/context/AssistantProvider';
import type { AssistantDevice } from '@/shared/types';
import { Button, Input } from '@/shared/ui';

const getDeviceLabel = (device: AssistantDevice, isThisDevice: boolean): string => {
  if (isThisDevice) {
    return `${device.name} (thiết bị này)`;
  }
  if (!device.connected) {
    return `${device.name} · không kết nối`;
  }
  return device.audioReady ? device.name : `${device.name} · chưa bật tiếng`;
};

function DeviceRow({ device, isThisDevice }: { device: AssistantDevice; isThisDevice: boolean }) {
  const { connected, setDeviceSelected, renameDevice, forgetDevice } = useAssistant();
  // The name being typed; null while the row only shows it.
  const [draftName, setDraftName] = useState<string | null>(null);

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    const name = draftName?.trim();
    if (name && name !== device.name) {
      renameDevice(device.deviceId, name);
    }
    setDraftName(null);
  };

  if (draftName !== null) {
    return (
      <form className="flex items-center gap-2" onSubmit={handleSubmit}>
        <Input
          // The user just pressed the rename button, so the keyboard belongs here.
          autoFocus
          className="h-11 flex-1 text-base sm:h-9 sm:text-sm"
          aria-label={`Tên mới của ${device.name}`}
          maxLength={40}
          value={draftName}
          onChange={(event) => setDraftName(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              setDraftName(null);
            }
          }}
        />
        <Button type="submit" size="sm" className="h-11 sm:h-9">Lưu</Button>
      </form>
    );
  }

  return (
    <div className="flex items-center gap-2">
      <label className="flex min-h-11 min-w-0 flex-1 cursor-pointer items-center gap-3 text-sm sm:min-h-9">
        <input
          type="checkbox"
          className="h-4 w-4 flex-shrink-0 accent-primary"
          checked={device.selected}
          disabled={!connected}
          onChange={(event) => setDeviceSelected(device.deviceId, event.target.checked)}
        />
        <span className="min-w-0 break-words">{getDeviceLabel(device, isThisDevice)}</span>
      </label>
      <Button
        variant="ghost"
        size="icon"
        className="h-11 w-11 text-muted-foreground sm:h-9 sm:w-9"
        aria-label={`Đổi tên ${device.name}`}
        title="Đổi tên"
        disabled={!connected}
        onClick={() => setDraftName(device.name)}
      >
        <Pencil />
      </Button>
      {!device.connected && (
        <Button
          variant="ghost"
          size="icon"
          className="h-11 w-11 text-muted-foreground sm:h-9 sm:w-9"
          aria-label={`Xóa ${device.name}`}
          title="Xóa"
          disabled={!connected}
          onClick={() => forgetDevice(device.deviceId)}
        >
          <Trash2 />
        </Button>
      )}
    </div>
  );
}

/** Rendered by AssistantPage: which devices read the reports, and with which voice. */
export default function AssistantDevicePanel() {
  const { state, connected, deviceId, audioReady, speechProblem, enableAudio, setVoice, previewVoice } = useAssistant();
  if (!state) {
    return null;
  }

  const voiceId = state.voice ?? state.voices.find((voice) => voice.isDefault)?.id ?? '';

  return (
    <>
      <section className="space-y-2 border-t border-border/50 pt-6">
        <h2 className="text-sm font-semibold">Phát tiếng ở</h2>
        {state.devices.map((device) => (
          <DeviceRow key={device.deviceId} device={device} isThisDevice={device.deviceId === deviceId} />
        ))}
        {!audioReady && (
          <Button size="sm" className="h-11 sm:h-9" onClick={enableAudio}><Volume2 />Bật tiếng ở thiết bị này</Button>
        )}
        <div role="status" className="text-sm text-destructive">
          {speechProblem === 'no-voice' && 'Thiết bị này chưa có giọng đọc tiếng Việt.'}
          {speechProblem === 'blocked' && 'Trình duyệt đang chặn âm thanh. Bấm "Bật tiếng ở thiết bị này".'}
        </div>
      </section>

      <section className="space-y-2">
        <h2 className="text-sm font-semibold">Giọng đọc</h2>
        {state.voices.length === 0 ? (
          <p className="text-sm text-muted-foreground">Đang dùng giọng của trình duyệt.</p>
        ) : (
          <div className="flex flex-wrap gap-2">
            <select
              aria-label="Giọng đọc"
              className="h-11 min-w-0 flex-1 basis-52 rounded-md border border-input bg-background px-3 text-base text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring sm:h-9 sm:text-sm"
              value={voiceId}
              disabled={!connected}
              onChange={(event) => setVoice(event.target.value)}
            >
              {state.voices.map((voice) => (
                <option key={voice.id} value={voice.id}>{`${voice.name} · ${voice.description}`}</option>
              ))}
            </select>
            <Button variant="outline" size="sm" className="h-11 sm:h-9" disabled={!connected} onClick={() => previewVoice(voiceId)}>Nghe thử</Button>
          </div>
        )}
      </section>
    </>
  );
}
