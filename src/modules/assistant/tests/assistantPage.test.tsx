import assert from 'node:assert/strict';

import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, test, vi } from 'vitest';

import type { AssistantBoard, AssistantState } from '@/shared/types';

/** The board answers one question: which of my sessions need me, and what for. */

const actions = {
  enableAudio: vi.fn(),
  markSeen: vi.fn(),
  resolveApproval: vi.fn(),
  setVoiceEnabled: vi.fn(),
  setDeviceSelected: vi.fn(),
  renameDevice: vi.fn(),
  forgetDevice: vi.fn(),
  readSummary: vi.fn(),
  setVoice: vi.fn(),
  previewVoice: vi.fn(),
  openChat: vi.fn(),
  selectChat: vi.fn(),
  addChat: vi.fn(),
  closeChat: vi.fn(),
  startNewChat: vi.fn(),
  speakNextReply: vi.fn(),
  forgetRemembered: vi.fn(),
  startCall: vi.fn(),
  endCall: vi.fn(),
  speakHere: vi.fn(),
  pauseAsking: vi.fn(),
  resumeAsking: vi.fn(),
  stopSpeaking: vi.fn(),
};
let assistant: Record<string, unknown>;
vi.mock('@/modules/assistant/context/AssistantProvider', () => ({ useAssistant: () => assistant }));

const { default: AssistantPage } = await import('@/modules/assistant/AssistantPage');

const EMPTY: AssistantBoard = { waiting: [], running: [], finished: [], failed: [] };
const APPROVAL = {
  sessionId: 's1', projectName: 'MC3D-Player', sessionName: 'Sửa build', requestId: 'r1',
  toolName: 'Bash', detail: 'npm run build', answerable: true, receivedAt: 1,
};
const FULL: AssistantBoard = {
  waiting: [APPROVAL],
  running: [
    { sessionId: 's2', projectName: 'Meocon', sessionName: 'Thêm ảnh', startedAt: Date.now() - 4 * 60_000 - 5000, background: false },
    { sessionId: 's3', projectName: 'Voxkey', sessionName: 'Chạy test', startedAt: Date.now() - 1000, background: true },
  ],
  failed: [{ sessionId: 's4', projectName: 'ScreencpyUI', sessionName: 'Build', outcome: 'failed', summary: 'Build lỗi.', finishedAt: 1 }],
  finished: [{ sessionId: 's5', projectName: 'flectar-mail', sessionName: 'Gửi mail', outcome: 'completed', summary: null, finishedAt: 1 }],
};
const VOICES = [
  { id: 'hai-dang', name: 'Hải Đăng', description: 'Nam · Bắc', isDefault: true },
  { id: 'truc-ly', name: 'Trúc Ly', description: 'Nữ · Bắc', isDefault: false },
];
const DEVICES = [
  { deviceId: 'd1', name: 'Máy tính', selected: true, connected: true, audioReady: true },
  { deviceId: 'd2', name: 'Điện thoại', selected: false, connected: false, audioReady: false },
];

const CHAT = { number: 1, name: 'Trợ lý', isRunning: false, sessionId: 'own', projectId: 'p', projectPath: '/ws', projectName: 'my-agents' };
/** Stands for the chat; its button is the microphone. */
const renderChat = (chat: { sessionId: string }, { onVoiceInput }: { onVoiceInput: () => void }) => (
  <button type="button" onClick={onVoiceInput}>{`chat ${chat.sessionId}`}</button>
);

const show = (state: Partial<AssistantState> = {}, rest: Record<string, unknown> = {}) => {
  assistant = {
    ...actions,
    state: { board: EMPTY, devices: DEVICES, voiceEnabled: true, voices: VOICES, voice: null, chats: [CHAT], remembered: [], ...state },
    connected: true,
    chat: (state.chats ?? [CHAT])[0] ?? null,
    unseenChatNumbers: [],
    deviceId: 'd1',
    audioReady: true,
    speechProblem: null,
    isSpeaking: false,
    repliesRead: 0,
    ...rest,
  };
  const onOpenSession = vi.fn();
  const onMenuClick = vi.fn();
  const view = render(<AssistantPage isMobile={false} onMenuClick={onMenuClick} onOpenSession={onOpenSession} renderChat={renderChat} />);
  return { onOpenSession, onMenuClick, view };
};
const board1 = (item: typeof APPROVAL): AssistantBoard => ({ ...EMPTY, waiting: [item] });
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const isShown = (text: string | RegExp) => screen.queryByText(text) !== null;
const isDisabled = (name: string) => (screen.getByRole('button', { name }) as HTMLButtonElement).disabled;
const headings = () => screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent);

/** Decisions are taken only once a request has stayed in its place for a second. */
const letSettle = () => act(() => void vi.advanceTimersByTime(1000));

afterEach(() => vi.useRealTimers());

beforeEach(() => {
  vi.useFakeTimers();
  for (const action of Object.values(actions)) {
    action.mockClear();
  }
});

test('shows the four groups with counts and hides empty ones', () => {
  const { view } = show({ board: FULL });
  assert.deepEqual(headings().slice(0, 4), ['Chờ bạn (1)', 'Đang chạy (2)', 'Lỗi (1)', 'Vừa xong (1)']);
  for (const text of ['npm run build', '4 phút', 'Build lỗi.', 'Đang chạy nền · dưới 1 phút']) {
    assert.ok(isShown(text), text);
  }
  view.unmount();

  show({ board: { ...EMPTY, finished: FULL.finished } });
  assert.deepEqual(headings().slice(0, 1), ['Vừa xong (1)']);
  assert.equal(isShown(/Đang chạy/), false);
});

test('an empty board says "Chưa có gì cần bạn xem."', () => {
  const { view } = show();
  assert.ok(isShown('Chưa có gì cần bạn xem.'));
  view.unmount();
  show({ board: FULL });
  assert.equal(isShown('Chưa có gì cần bạn xem.'), false);
});

test('Cho phép and Từ chối send the decision and disable both buttons', () => {
  for (const [name, allow] of [['Cho phép', true], ['Từ chối', false]] as const) {
    actions.resolveApproval.mockClear();
    const { view } = show({ board: FULL });
    letSettle();
    press(name);
    assert.deepEqual(actions.resolveApproval.mock.calls, [['r1', allow]]);
    assert.ok(isDisabled('Cho phép') && isDisabled('Từ chối'));
    view.unmount();
  }
});

test('a request that just appeared or moved up cannot be decided by a press meant for another', () => {
  const second = { ...APPROVAL, requestId: 'r2', sessionId: 's9', sessionName: 'Khác', detail: 'rm -rf build' };
  const board = (waiting: typeof APPROVAL[]) => ({ ...EMPTY, waiting });
  const { view } = show({ board: board([APPROVAL, second]) });
  assert.ok(screen.getAllByRole('button', { name: 'Cho phép' }).every((button) => (button as HTMLButtonElement).disabled));
  letSettle();
  assert.ok(screen.getAllByRole('button', { name: 'Cho phép' }).every((button) => !(button as HTMLButtonElement).disabled));

  // The first one was answered, so the second takes its place under the finger.
  assistant = { ...assistant, state: { ...(assistant.state as AssistantState), board: board([second]) } };
  view.rerender(<AssistantPage isMobile={false} onMenuClick={vi.fn()} onOpenSession={vi.fn()} renderChat={renderChat} />);
  assert.ok(isDisabled('Cho phép') && isDisabled('Từ chối'));
  press('Cho phép');
  assert.equal(actions.resolveApproval.mock.calls.length, 0);
  letSettle();
  press('Cho phép');
  assert.deepEqual(actions.resolveApproval.mock.calls, [['r2', true]]);
});

test('the decision comes after the whole command, which is never folded into a scroll box', () => {
  const detail = `${'echo x\n'.repeat(60)}rm -rf build`;
  show({ board: board1({ ...APPROVAL, detail }) });
  const command = screen.getByText(/rm -rf build/);
  assert.equal(command.textContent, detail);
  assert.doesNotMatch(command.className, /max-h|overflow-(y-)?(auto|scroll|hidden)|line-clamp|truncate/);
  const allow = screen.getByRole('button', { name: 'Cho phép' });
  assert.ok(command.compareDocumentPosition(allow) & Node.DOCUMENT_POSITION_FOLLOWING);
});

test('a request that is not answerable offers only Mở', () => {
  const { onOpenSession } = show({ board: { ...EMPTY, waiting: [{ ...APPROVAL, answerable: false }] } });
  assert.equal(screen.queryByRole('button', { name: 'Cho phép' }), null);
  assert.equal(screen.queryByRole('button', { name: 'Từ chối' }), null);
  press('Mở Sửa build');
  assert.deepEqual(onOpenSession.mock.calls, [['s1']]);
});

test('Đã xem clears finished and failed', () => {
  const { view } = show({ board: FULL });
  press('Đã xem');
  assert.deepEqual(actions.markSeen.mock.calls, [[]]);
  view.unmount();
  // A board with only failures can be cleared too.
  show({ board: { ...EMPTY, failed: FULL.failed } });
  press('Đã xem');
  assert.equal(actions.markSeen.mock.calls.length, 2);
});

test('Mở opens the session', () => {
  const { onOpenSession } = show({ board: FULL });
  for (const name of ['Mở Sửa build', 'Mở Thêm ảnh', 'Mở Build', 'Mở Gửi mail']) {
    press(name);
  }
  assert.deepEqual(onOpenSession.mock.calls, [['s1'], ['s2'], ['s4'], ['s5']]);
});

test('shows "Bật tiếng ở thiết bị này" until audio is ready', () => {
  const { view } = show({}, { audioReady: false });
  press('Bật tiếng ở thiết bị này');
  assert.equal(actions.enableAudio.mock.calls.length, 1);
  view.unmount();
  show();
  assert.equal(screen.queryByRole('button', { name: 'Bật tiếng ở thiết bị này' }), null);
});

test('no-voice shows "Thiết bị này chưa có giọng đọc tiếng Việt."', () => {
  const { view } = show({}, { speechProblem: 'no-voice' });
  assert.ok(isShown('Thiết bị này chưa có giọng đọc tiếng Việt.'));
  view.unmount();
  show({}, { speechProblem: 'blocked', audioReady: false });
  assert.ok(isShown('Trình duyệt đang chặn âm thanh. Bấm "Bật tiếng ở thiết bị này".'));
});

test('checking a device sends set-device-selected; its name can be edited', () => {
  show();
  const here = screen.getByRole('checkbox', { name: 'Máy tính (thiết bị này)' }) as HTMLInputElement;
  const phone = screen.getByRole('checkbox', { name: 'Điện thoại · không kết nối' }) as HTMLInputElement;
  assert.deepEqual([here.checked, phone.checked], [true, false]);
  fireEvent.click(phone);
  assert.deepEqual(actions.setDeviceSelected.mock.calls, [['d2', true]]);

  press('Đổi tên Điện thoại');
  const input = screen.getByRole('textbox', { name: 'Tên mới của Điện thoại' });
  fireEvent.change(input, { target: { value: ' Điện thoại Android ' } });
  fireEvent.submit(input.closest('form') as HTMLFormElement);
  assert.deepEqual(actions.renameDevice.mock.calls, [['d2', 'Điện thoại Android']]);
  assert.equal(screen.queryByRole('textbox'), null);
});

test('Escape and an empty name leave the device name alone', () => {
  show();
  press('Đổi tên Máy tính');
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Khác' } });
  fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' });
  assert.equal(screen.queryByRole('textbox'), null);

  press('Đổi tên Máy tính');
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '  ' } });
  fireEvent.submit(screen.getByRole('textbox').closest('form') as HTMLFormElement);
  assert.equal(actions.renameDevice.mock.calls.length, 0);
});

test('only a device that is not connected can be removed', () => {
  const { view } = show();
  press('Xóa Điện thoại');
  assert.deepEqual(actions.forgetDevice.mock.calls, [['d2']]);
  assert.equal(screen.queryByRole('button', { name: 'Xóa Máy tính' }), null);
  view.unmount();
  show({}, { connected: false });
  assert.ok(isDisabled('Xóa Điện thoại'));
});

test('a connected device without sound says so', () => {
  show({ devices: [{ ...DEVICES[1], connected: true }] });
  assert.ok(screen.getByRole('checkbox', { name: 'Điện thoại · chưa bật tiếng' }));
});

test('choosing a voice sends set-voice, and Nghe thử sends preview-voice', () => {
  const { view } = show();
  const picker = screen.getByRole('combobox', { name: 'Giọng đọc' }) as HTMLSelectElement;
  assert.equal(picker.value, 'hai-dang');
  assert.deepEqual(within(picker).getAllByRole('option').map((option) => option.textContent), ['Hải Đăng · Nam · Bắc', 'Trúc Ly · Nữ · Bắc']);
  fireEvent.change(picker, { target: { value: 'truc-ly' } });
  assert.deepEqual(actions.setVoice.mock.calls, [['truc-ly']]);
  view.unmount();

  show({ voice: 'truc-ly' });
  assert.equal((screen.getByRole('combobox') as HTMLSelectElement).value, 'truc-ly');
  press('Nghe thử');
  assert.deepEqual(actions.previewVoice.mock.calls, [['truc-ly']]);
});

test('without the voice server the picker is replaced by "Đang dùng giọng của trình duyệt."', () => {
  show({ voices: [] });
  assert.ok(isShown('Đang dùng giọng của trình duyệt.'));
  assert.equal(screen.queryByRole('combobox'), null);
  assert.equal(screen.queryByRole('button', { name: 'Nghe thử' }), null);
});

test('the voice switch and the summary button', () => {
  const { view } = show();
  const voiceSwitch = screen.getByRole('switch', { name: 'Đọc báo cáo' });
  assert.equal(voiceSwitch.getAttribute('aria-checked'), 'true');
  fireEvent.click(voiceSwitch);
  assert.deepEqual(actions.setVoiceEnabled.mock.calls, [[false]]);
  press('Nghe tóm tắt');
  assert.equal(actions.readSummary.mock.calls.length, 1);
  view.unmount();

  show({ voiceEnabled: false });
  fireEvent.click(screen.getByRole('switch', { name: 'Đọc báo cáo' }));
  assert.deepEqual(actions.setVoiceEnabled.mock.lastCall, [true]);
});

test('a lost connection shows "Mất kết nối, đang nối lại…" and takes no decisions', () => {
  const { view } = show({ board: FULL }, { connected: false });
  assert.ok(isShown('Mất kết nối, đang nối lại…'));
  assert.ok(isDisabled('Cho phép') && isDisabled('Từ chối') && isDisabled('Đã xem'));
  view.unmount();

  show({}, { connected: false, state: null });
  assert.ok(isShown('Đang kết nối…'));
  assert.equal(isShown('Chưa có gì cần bạn xem.'), false);
});

test('the menu button is there on a phone only', () => {
  const { view } = show();
  assert.equal(screen.queryByRole('button', { name: 'Mở menu' }), null);
  view.unmount();
  const onMenuClick = vi.fn();
  render(<AssistantPage isMobile onMenuClick={onMenuClick} onOpenSession={vi.fn()} renderChat={renderChat} />);
  press('Mở menu');
  assert.equal(onMenuClick.mock.calls.length, 1);
});

test('the conversation is on the page, and is asked for when there is none yet', () => {
  const { view } = show();
  assert.ok(isShown('chat own'));
  assert.equal(actions.openChat.mock.calls.length, 0);
  view.unmount();

  const { view: empty } = show({ chats: [] });
  assert.ok(isShown('Đang mở cuộc trò chuyện…'));
  assert.equal(actions.openChat.mock.calls.length, 1);
  empty.unmount();

  actions.openChat.mockClear();
  show({ chats: [] }, { connected: false });
  assert.equal(actions.openChat.mock.calls.length, 0);
});

test('a new conversation, and an answer read aloud after a dictated question', () => {
  show();
  press('Cuộc trò chuyện mới');
  assert.equal(actions.startNewChat.mock.calls.length, 1);
  press('chat own');
  assert.equal(actions.speakNextReply.mock.calls.length, 1);
});

test('the assistant\'s own request is answered in the conversation, not on the board as well', () => {
  show({ board: board1({ ...APPROVAL, sessionId: 'own' }) });
  assert.ok(!isShown('npm run build'));
  assert.ok(isShown('Chưa có gì cần bạn xem.'));
});

test('a narrow screen switches between the conversation and the board', () => {
  show({ board: board1(APPROVAL) });
  press('Bảng việc (1)');
  assert.equal(screen.getByRole('button', { name: 'Trò chuyện' }).getAttribute('aria-pressed'), 'true');
});

test('what the assistant no longer asks about can be taken back', () => {
  show({ remembered: [{ id: 'r1', label: 'Chạy npm test trong H:\\p', createdAt: 1 }] });
  press('Hỏi lại từ lần sau: Chạy npm test trong H:\\p');
  assert.deepEqual(actions.forgetRemembered.mock.calls, [['r1']]);
});

test('a call without a microphone says what is wrong', async () => {
  show();
  await act(async () => press('Gọi trợ lý'));
  assert.match(screen.getByRole('alert').textContent ?? '', /HTTPS/);
  assert.ok(screen.queryByRole('button', { name: 'Gọi trợ lý' }) !== null);
});

test('questions can be paused from the board, and the page says so while they are', () => {
  const { view } = show();
  press('Không hỏi trong 30 phút');
  assert.equal(actions.pauseAsking.mock.calls.length, 1);
  view.unmount();
  show({ askPausedUntil: Date.now() + 12 * 60_000 - 1000 });
  assert.ok(isShown('Trợ lý tự làm, không hỏi · còn 12 phút'));
  assert.equal(screen.queryByRole('button', { name: 'Không hỏi trong 30 phút' }) === null, true);
  press('Hỏi lại ngay');
  assert.equal(actions.resumeAsking.mock.calls.length, 1);
});

const SECOND = { ...CHAT, number: 2, name: 'Trợ lý 2', isRunning: true, sessionId: 'own2' };

test('one assistant has no tabs, and another can be added beside it', () => {
  show();
  assert.equal(screen.queryByRole('tablist'), null);
  press('Thêm trợ lý');
  assert.equal(actions.addChat.mock.calls.length, 1);
});

test('each assistant has a tab that says what it is doing, and is not closed at work', () => {
  const third = { ...CHAT, number: 3, name: 'Trợ lý 3', sessionId: 'own3' };
  const fourth = { ...CHAT, number: 4, name: 'Trợ lý 4', sessionId: 'own4' };
  const waiting = [{ ...APPROVAL, sessionId: 'own4', sessionName: 'Trợ lý 4' }];
  const { view } = show({ chats: [CHAT, SECOND, third, fourth], board: { ...EMPTY, waiting } }, { unseenChatNumbers: [3] });
  assert.deepEqual(
    screen.getAllByRole('tab').map((tab) => tab.getAttribute('aria-label')),
    ['Trợ lý', 'Trợ lý 2: đang làm', 'Trợ lý 3: vừa xong', 'Trợ lý 4: chờ bạn duyệt'],
  );
  assert.equal(screen.queryByLabelText('Thêm trợ lý'), null, 'four is the most');
  fireEvent.click(screen.getByRole('tab', { name: 'Trợ lý 2: đang làm' }));
  assert.deepEqual(actions.selectChat.mock.calls, [[2]]);
  press('Đóng Trợ lý');
  assert.deepEqual(actions.closeChat.mock.calls, [['own']]);
  view.unmount();

  show({ chats: [CHAT, SECOND] }, { chat: SECOND });
  assert.ok(isShown('chat own2'));
  assert.equal((screen.getByLabelText('Đóng Trợ lý 2') as HTMLButtonElement).disabled, true);
});

test('a request of another assistant is on the board, and opens that assistant rather than a session', () => {
  const waiting = [{ ...APPROVAL, sessionId: 'own2', projectName: 'Trợ lý 2', sessionName: 'Trợ lý 2' }, { ...APPROVAL, sessionId: 'own', requestId: 'r2', projectName: 'Trợ lý' }];
  const { onOpenSession } = show({ chats: [CHAT, SECOND], board: { ...EMPTY, waiting } });
  assert.ok(isShown('Chờ bạn (1)'));
  press('Mở Trợ lý 2');
  assert.deepEqual(actions.selectChat.mock.calls, [[2]]);
  assert.equal(onOpenSession.mock.calls.length, 0);
});
