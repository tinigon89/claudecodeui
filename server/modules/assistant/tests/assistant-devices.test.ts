import assert from 'node:assert/strict';
import test from 'node:test';

import { createAssistantDevices } from '@/modules/assistant/services/assistant-devices.service.js';
import type { AssistantPresence } from '@/shared/types.js';

function createWorld() {
  const rows: Array<{ deviceId: string; name: string; selected: boolean }> = [];
  const config = new Map<string, string>();
  let clock = 0;
  const create = () => createAssistantDevices({
    store: {
      upsertDevice: (deviceId, name) => {
        if (!rows.some((row) => row.deviceId === deviceId)) rows.push({ deviceId, name, selected: false });
      },
      listDevices: () => rows.map((row) => ({ ...row })),
      renameDevice: (deviceId, name) => { for (const row of rows) if (row.deviceId === deviceId) row.name = name; },
      setDeviceSelected: (deviceId, selected) => { for (const row of rows) if (row.deviceId === deviceId) row.selected = selected; },
      deleteDevice: (deviceId) => { rows.splice(0, rows.length, ...rows.filter((row) => row.deviceId !== deviceId)); },
    },
    config: { get: (key) => config.get(key) ?? null, set: (key, value) => { config.set(key, value); } },
    now: () => (clock += 1),
  });
  return { rows, create, devices: create() };
}

const tab = (overrides: Partial<AssistantPresence> = {}): AssistantPresence => ({
  deviceId: 'pc', deviceName: 'Máy tính', visible: true, focused: false, attentive: true, viewingSessionId: null, audioReady: true, ...overrides,
});

test('two tabs on one device give one speaker, the focused one', () => {
  const { devices } = createWorld();
  devices.updatePresence('c1', tab({ focused: true }));
  devices.updatePresence('c2', tab());
  assert.deepEqual(devices.pickSpeakers(), ['c1']);
});

test('a tab that cannot play sound yet is never chosen', () => {
  const { devices } = createWorld();
  devices.updatePresence('c1', tab());
  devices.updatePresence('c2', tab({ focused: true, audioReady: false }));
  assert.deepEqual(devices.pickSpeakers(), ['c1']);
  devices.updatePresence('c1', tab({ audioReady: false }));
  assert.deepEqual(devices.pickSpeakers(), []);
});

test('without a focused tab, a visible one wins, then the latest updated', () => {
  const { devices } = createWorld();
  devices.updatePresence('c1', tab());
  devices.updatePresence('c2', tab({ visible: false }));
  assert.deepEqual(devices.pickSpeakers(), ['c1']);
  devices.updatePresence('c1', tab({ visible: false }));
  assert.deepEqual(devices.pickSpeakers(), ['c1']);
  devices.updatePresence('c2', tab({ visible: false }));
  assert.deepEqual(devices.pickSpeakers(), ['c2']);
});

test('two selected devices give one speaker each', () => {
  const { devices } = createWorld();
  devices.updatePresence('c1', tab());
  devices.updatePresence('c2', tab({ deviceId: 'phone', deviceName: 'Điện thoại' }));
  devices.setSelected('phone', true);
  assert.deepEqual(devices.pickSpeakers().sort(), ['c1', 'c2']);
});

test('a selected device that is offline does not move speech to another device', () => {
  const { devices } = createWorld();
  devices.updatePresence('c1', tab());
  devices.updatePresence('c2', tab({ deviceId: 'phone', deviceName: 'Điện thoại' }));
  devices.disconnect('c1');
  assert.deepEqual(devices.pickSpeakers(), []);
  assert.deepEqual(devices.list(), [
    { deviceId: 'pc', name: 'Máy tính', selected: true, connected: false, audioReady: false },
    { deviceId: 'phone', name: 'Điện thoại', selected: false, connected: true, audioReady: true },
  ]);
});

test('the first device that can play is selected by default, the second is not', () => {
  const { devices } = createWorld();
  devices.updatePresence('c1', tab({ deviceId: 'phone', audioReady: false }));
  devices.updatePresence('c2', tab());
  devices.updatePresence('c1', tab({ deviceId: 'phone', audioReady: true }));
  assert.deepEqual(devices.list().map((device) => [device.deviceId, device.selected]), [['phone', false], ['pc', true]]);
});

test('after the user turned every device off, a new device is not selected', () => {
  const world = createWorld();
  world.devices.updatePresence('c1', tab());
  world.devices.setSelected('pc', false);
  // The choice is stored, so it also holds after a restart.
  const restarted = world.create();
  restarted.updatePresence('c2', tab({ deviceId: 'phone' }));
  assert.deepEqual(restarted.pickSpeakers(), []);
});

test('voice off gives no speakers and keeps the selection', () => {
  const world = createWorld();
  world.devices.updatePresence('c1', tab());
  assert.equal(world.devices.isVoiceEnabled(), true);
  world.devices.setVoiceEnabled(false);
  assert.deepEqual(world.devices.pickSpeakers(), []);
  assert.equal(world.create().isVoiceEnabled(), false);
  world.devices.setVoiceEnabled(true);
  assert.deepEqual(world.devices.pickSpeakers(), ['c1']);
});

test('a session counts as viewed only in a visible, focused tab somebody is using', () => {
  const { devices } = createWorld();
  devices.updatePresence('c1', tab({ viewingSessionId: 's1' }));
  assert.equal(devices.isBeingViewed('s1'), false);
  devices.updatePresence('c1', tab({ viewingSessionId: 's1', visible: false, focused: true }));
  assert.equal(devices.isBeingViewed('s1'), false);
  // Left open in front while the user went away.
  devices.updatePresence('c1', tab({ viewingSessionId: 's1', focused: true, attentive: false }));
  assert.equal(devices.isBeingViewed('s1'), false);
  devices.updatePresence('c1', tab({ viewingSessionId: 's1', focused: true }));
  assert.equal(devices.isBeingViewed('s1'), true);
  assert.equal(devices.isBeingViewed('s2'), false);
  devices.disconnect('c1');
  assert.equal(devices.isBeingViewed('s1'), false);
});

test('a device is forgotten only while none of its tabs is open', () => {
  const { devices } = createWorld();
  devices.updatePresence('c1', tab());
  devices.updatePresence('c2', tab({ deviceId: 'phone', deviceName: 'Điện thoại' }));
  devices.disconnect('c1');
  devices.forget('phone');
  devices.forget('pc');
  assert.deepEqual(devices.list().map((device) => device.deviceId), ['phone']);
});

test('rename trims, keeps at most 40 characters and ignores an empty name', () => {
  const { devices } = createWorld();
  devices.updatePresence('c1', tab());
  devices.rename('pc', '  PC phòng làm việc ');
  assert.equal(devices.list()[0].name, 'PC phòng làm việc');
  devices.rename('pc', '   ');
  assert.equal(devices.list()[0].name, 'PC phòng làm việc');
  devices.rename('pc', 'x'.repeat(60));
  assert.equal(devices.list()[0].name, 'x'.repeat(40));
});
