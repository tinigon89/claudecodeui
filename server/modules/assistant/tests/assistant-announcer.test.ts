import assert from 'node:assert/strict';
import test from 'node:test';

import {
  composeAnnouncement,
  createAssistantAnnouncer,
  type AnnouncementEvent,
} from '@/modules/assistant/services/assistant-announcer.service.js';

let nextSession = 0;
const ref = (projectName: string, sessionName = 'Phiên', sessionId = `s${nextSession += 1}`) => ({ projectName, sessionName, sessionId });
const done = (project: string, summary: string | null = null, name?: string, id?: string): AnnouncementEvent =>
  ({ kind: 'finished', outcome: 'completed', summary, ...ref(project, name, id) });
const failed = (project: string, summary: string | null = null): AnnouncementEvent =>
  ({ kind: 'finished', outcome: 'failed', summary, ...ref(project) });
const approval = (project: string, answerable = true, requestId = 'r1'): AnnouncementEvent =>
  ({ kind: 'approval', requestId, answerable, ...ref(project) });

test('each kind of event has its own sentence', () => {
  assert.equal(composeAnnouncement([done('flectar-mail', 'Đã sửa lỗi gửi mail, test qua.')]), 'flectar-mail xong. Đã sửa lỗi gửi mail, test qua.');
  assert.equal(composeAnnouncement([done('Meocon')]), 'Meocon xong.');
  assert.equal(composeAnnouncement([failed('ScreencpyUI', 'Build lỗi.')]), 'ScreencpyUI cần bạn xem. Build lỗi.');
  assert.equal(composeAnnouncement([failed('ScreencpyUI')]), 'ScreencpyUI bị lỗi.');
  assert.equal(composeAnnouncement([approval('MC3D-Player')]), 'MC3D-Player đang chờ bạn duyệt.');
  assert.equal(composeAnnouncement([approval('MC3D-Player', false)]), 'MC3D-Player đang hỏi bạn.');
  assert.equal(composeAnnouncement([]), '');
});

test('a summary without closing punctuation still ends its sentence', () => {
  assert.equal(composeAnnouncement([done('A', 'Đã xong việc'), done('B')]), 'A xong. Đã xong việc. B xong.');
});

test('approvals come first, then failures, then finishes', () => {
  assert.equal(composeAnnouncement([done('A'), failed('B'), approval('C')]), 'C đang chờ bạn duyệt. B bị lỗi. A xong.');
});

test('past the limit the rest is only counted', () => {
  const events = [done('A'), done('B'), done('C'), done('D'), done('E')];
  assert.equal(composeAnnouncement(events), 'A xong. B xong. C xong. Còn 2 việc khác trên bảng.');
  assert.equal(composeAnnouncement(events, 10), 'A xong. B xong. C xong. D xong. E xong.');
});

test('two sessions of one project are told apart by name', () => {
  assert.equal(
    composeAnnouncement([done('Meocon', null, 'Sửa header'), done('Meocon', null, 'Thêm test')]),
    'Meocon, Sửa header xong. Meocon, Thêm test xong.',
  );
});

test('only the latest event of one session is told', () => {
  assert.equal(composeAnnouncement([done('Meocon', 'Lần một.', 'X', 'same'), done('Meocon', 'Lần hai.', 'X', 'same')]), 'Meocon xong. Lần hai.');
});

test('events within ten seconds become one utterance', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const spoken: string[] = [];
  const announcer = createAssistantAnnouncer({ windowMs: 10_000, isStillNews: () => true, speak: (text) => { spoken.push(text); } });
  announcer.push(done('A'));
  t.mock.timers.tick(4000);
  announcer.push(done('B'));
  t.mock.timers.tick(5999);
  assert.deepEqual(spoken, []);
  t.mock.timers.tick(1);
  assert.deepEqual(spoken, ['A xong. B xong.']);
  announcer.push(done('C'));
  t.mock.timers.tick(10_000);
  assert.deepEqual(spoken, ['A xong. B xong.', 'C xong.']);
});

test('an approval answered before the window closes is not spoken', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const spoken: string[] = [];
  const answered = new Set<string>();
  const announcer = createAssistantAnnouncer({
    windowMs: 10_000,
    isStillNews: (event) => event.kind !== 'approval' || !answered.has(event.requestId),
    speak: (text) => { spoken.push(text); },
  });
  announcer.push(approval('A', true, 'r9'));
  announcer.push(done('B'));
  answered.add('r9');
  t.mock.timers.tick(10_000);
  assert.deepEqual(spoken, ['B xong.']);
});

test('nothing is spoken when no event is still news', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const spoken: string[] = [];
  const announcer = createAssistantAnnouncer({ windowMs: 10_000, isStillNews: () => false, speak: (text) => { spoken.push(text); } });
  announcer.push(done('A'));
  t.mock.timers.tick(10_000);
  assert.deepEqual(spoken, []);
});

test('stop() cancels a pending window', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const spoken: string[] = [];
  const announcer = createAssistantAnnouncer({ windowMs: 10_000, isStillNews: () => true, speak: (text) => { spoken.push(text); } });
  announcer.push(done('A'));
  announcer.stop();
  t.mock.timers.tick(20_000);
  assert.deepEqual(spoken, []);
});

test('a failed check while speaking is logged, and the next report still comes', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const log = t.mock.method(console, 'error', () => {});
  let fails = true;
  const spoken: string[] = [];
  const announcer = createAssistantAnnouncer({
    windowMs: 10,
    isStillNews: () => { if (fails) throw new Error('database is locked'); return true; },
    speak: (text) => { spoken.push(text); },
  });
  announcer.push(done('A'));
  t.mock.timers.tick(10);
  assert.equal(log.mock.callCount(), 1);
  fails = false;
  announcer.push(done('B'));
  t.mock.timers.tick(10);
  assert.deepEqual(spoken, ['A xong. B xong.']);
});
