import assert from 'node:assert/strict';
import test from 'node:test';

import {
  createAssistantMonitor,
  type MonitorPendingApproval,
} from '@/modules/assistant/services/assistant-monitor.service.js';

type Running = { sessionId: string; startedAt: number; background?: boolean; tasks?: Array<{ taskType: string }> };
type RunResult = { exitCode: number; aborted: boolean; completedAt: number };

/** A monitor over a world the test edits between ticks. */
function createWorld() {
  const world = {
    running: [] as Running[],
    approvals: new Map<string, MonitorPendingApproval[]>(),
    results: new Map<string, RunResult>(),
    openElsewhere: new Set<string>(),
    ignored: new Set<string>(),
    listing: null as (() => Promise<Running[]>) | null,
    askedElsewhere: [] as string[],
    outsideEndings: new Map<string, 'completed' | 'failed' | 'stopped'>(),
    finished: [] as Array<{ sessionId: string; outcome: string }>,
    requested: [] as string[],
    changes: 0,
  };
  const monitor = createAssistantMonitor({
    listRunning: async () => (world.listing ? world.listing() : world.running.map((entry) => ({ ...entry }))),
    listPendingApprovals: (sessionId) => world.approvals.get(sessionId) ?? [],
    readRunResult: (sessionId) => world.results.get(sessionId) ?? null,
    isStillOpenElsewhere: async (sessionId) => {
      world.askedElsewhere.push(sessionId);
      return world.openElsewhere.has(sessionId);
    },
    readOutsideEnding: async (sessionId) => world.outsideEndings.get(sessionId) ?? 'completed',
    isIgnored: (sessionId) => world.ignored.has(sessionId),
    onFinished: (event) => { world.finished.push(event); },
    onApprovalRequested: (event) => { world.requested.push(`${event.sessionId}:${event.requestId}`); },
    onChange: () => { world.changes += 1; },
  });
  return { world, monitor };
}

const ok = (completedAt = Date.now() + 1000): RunResult => ({ exitCode: 0, aborted: false, completedAt });
const approval = (requestId: string): MonitorPendingApproval => (
  { requestId, toolName: 'Bash', input: { command: 'ls' }, receivedAt: 1 }
);

test('the first tick is a baseline and announces nothing', async () => {
  const { world, monitor } = createWorld();
  world.running = [{ sessionId: 'a', startedAt: 10 }];
  await monitor.tick();
  assert.deepEqual(world.finished, []);
  assert.deepEqual(monitor.snapshot().running, [{ sessionId: 'a', startedAt: 10, background: false }]);
});

test('a session that leaves the running list is finished once', async () => {
  const { world, monitor } = createWorld();
  world.running = [{ sessionId: 'a', startedAt: 10 }];
  await monitor.tick();
  world.running = [];
  world.results.set('a', ok());
  await monitor.tick();
  await monitor.tick();
  assert.deepEqual(world.finished, [{ sessionId: 'a', outcome: 'completed' }]);
  assert.deepEqual(monitor.snapshot().running, []);
});

test('a run shorter than one poll is still reported through settle()', async () => {
  const { world, monitor } = createWorld();
  await monitor.tick();
  world.results.set('a', ok(Date.now()));
  await monitor.settle('a');
  await monitor.tick();
  assert.deepEqual(world.finished, [{ sessionId: 'a', outcome: 'completed' }]);
  assert.deepEqual(world.askedElsewhere, [], 'a run the app drove needs no second opinion');
});

test('a non-zero exit code is failed', async () => {
  const { world, monitor } = createWorld();
  await monitor.tick();
  world.results.set('a', { ...ok(), exitCode: 1 });
  await monitor.settle('a');
  assert.deepEqual(world.finished, [{ sessionId: 'a', outcome: 'failed' }]);
});

test('a run the user stopped is not reported', async () => {
  const { world, monitor } = createWorld();
  world.running = [{ sessionId: 'a', startedAt: 10 }];
  await monitor.tick();
  world.running = [];
  world.results.set('a', { ...ok(), aborted: true });
  await monitor.settle('a');
  await monitor.tick();
  assert.deepEqual(world.finished, []);
  assert.deepEqual(monitor.snapshot().running, []);
});

test('a short run the user stopped is not reported when its process lingers in the list', async () => {
  // The CLI process can still say `busy` for a moment after the run completed.
  const { world, monitor } = createWorld();
  await monitor.tick();
  world.results.set('a', { exitCode: 0, aborted: true, completedAt: Date.now() - 5 });
  world.running = [{ sessionId: 'a', startedAt: 10 }];
  await monitor.settle('a');
  world.running = [];
  await monitor.tick();
  assert.deepEqual(world.finished, []);
});

test('a failed listing keeps the previous state and reports nothing', async () => {
  const { world, monitor } = createWorld();
  world.running = [{ sessionId: 'a', startedAt: 10 }, { sessionId: 'b', startedAt: 20 }];
  await monitor.tick();
  world.listing = async () => { throw new Error('registry unreadable'); };
  await monitor.tick();
  assert.deepEqual(world.finished, []);
  assert.equal(monitor.snapshot().running.length, 2);
  world.listing = null;
  await monitor.tick();
  assert.deepEqual(world.finished, []);
});

test('a session that settled while the listing failed is reported by the next tick', async () => {
  const { world, monitor } = createWorld();
  await monitor.tick();
  world.results.set('a', ok());
  world.listing = async () => { throw new Error('registry unreadable'); };
  await monitor.settle('a');
  assert.deepEqual(world.finished, []);
  world.listing = null;
  await monitor.tick();
  assert.deepEqual(world.finished, [{ sessionId: 'a', outcome: 'completed' }]);
});

test('a session that settled and is already running again is not finished', async () => {
  const { world, monitor } = createWorld();
  world.running = [{ sessionId: 'a', startedAt: 10 }];
  await monitor.tick();
  world.results.set('a', ok());
  world.running = [{ sessionId: 'a', startedAt: 500 }];
  await monitor.settle('a');
  await monitor.tick();
  assert.deepEqual(world.finished, []);
  assert.equal(monitor.snapshot().running[0].startedAt, 10, 'one stretch of work keeps its first start');
});

test('a turn that ended with background work finishes when that work leaves the list', async () => {
  const { world, monitor } = createWorld();
  world.running = [{ sessionId: 'a', startedAt: 10 }];
  await monitor.tick();
  world.results.set('a', ok());
  world.running = [{ sessionId: 'a', startedAt: 40, background: true }];
  await monitor.settle('a');
  assert.deepEqual(world.finished, []);
  assert.deepEqual(monitor.snapshot().running, [{ sessionId: 'a', startedAt: 10, background: true }]);
  world.running = [];
  await monitor.tick();
  assert.deepEqual(world.finished, [{ sessionId: 'a', outcome: 'completed' }]);
});

test('a turn that leaves only a command running is finished at once, every time', async () => {
  // A dev server never ends; the session has answered and waits for the user.
  const devServer = { sessionId: 'a', startedAt: 40, background: true, tasks: [{ taskType: 'local_bash' }] };
  const { world, monitor } = createWorld();
  world.running = [{ sessionId: 'a', startedAt: 10 }];
  await monitor.tick();
  world.results.set('a', ok());
  world.running = [devServer];
  await monitor.settle('a');
  await monitor.tick();
  assert.deepEqual(world.finished, [{ sessionId: 'a', outcome: 'completed' }]);
  assert.deepEqual(monitor.snapshot().running, [], 'and it is listed as finished, not as running');

  world.running = [{ sessionId: 'a', startedAt: 50, tasks: devServer.tasks }];
  await monitor.tick();
  assert.equal(monitor.snapshot().running.length, 1, 'a new turn counts, whatever runs beside it');
  world.results.set('a', ok(Date.now() + 2000));
  world.running = [devServer];
  await monitor.settle('a');
  assert.equal(world.finished.length, 2);

  world.running = [];
  await monitor.tick();
  assert.equal(world.finished.length, 2, 'stopping the server is not another finish');
});

test('a command beside an agent does not make the session finished', async () => {
  const { world, monitor } = createWorld();
  world.running = [{ sessionId: 'a', startedAt: 10 }];
  await monitor.tick();
  world.results.set('a', ok());
  world.running = [{ sessionId: 'a', startedAt: 40, background: true, tasks: [{ taskType: 'local_bash' }, { taskType: 'local_agent' }] }];
  await monitor.settle('a');
  assert.deepEqual(world.finished, []);
});

test('a run result older than the current activity is ignored', async () => {
  const { world, monitor } = createWorld();
  await monitor.tick();
  // The app's own run failed a minute ago; since then the user works in a terminal.
  world.results.set('a', { exitCode: 1, aborted: false, completedAt: Date.now() - 60_000 });
  world.running = [{ sessionId: 'a', startedAt: 10 }];
  await monitor.tick();
  world.running = [];
  await monitor.tick();
  assert.deepEqual(world.finished, [{ sessionId: 'a', outcome: 'completed' }]);
  assert.deepEqual(world.askedElsewhere, ['a']);
});

test('an outside session waiting for approval is not finished', async () => {
  const { world, monitor } = createWorld();
  world.running = [{ sessionId: 'a', startedAt: 10 }];
  await monitor.tick();
  world.running = [];
  world.openElsewhere.add('a');
  await monitor.tick();
  assert.deepEqual(world.finished, []);
  assert.deepEqual(monitor.snapshot().running.map((entry) => entry.sessionId), ['a']);
  world.openElsewhere.clear();
  await monitor.tick();
  assert.deepEqual(world.finished, [{ sessionId: 'a', outcome: 'completed' }]);
});

test('an outside session that ended without a reply is failed', async () => {
  const { world, monitor } = createWorld();
  world.running = [{ sessionId: 'a', startedAt: 10 }];
  await monitor.tick();
  world.running = [];
  world.outsideEndings.set('a', 'failed');
  await monitor.tick();
  assert.deepEqual(world.finished, [{ sessionId: 'a', outcome: 'failed' }]);
});

test('an outside session the user interrupted is not reported', async () => {
  const { world, monitor } = createWorld();
  world.running = [{ sessionId: 'a', startedAt: 10 }];
  await monitor.tick();
  world.running = [];
  world.outsideEndings.set('a', 'stopped');
  await monitor.tick();
  await monitor.tick();
  assert.deepEqual(world.finished, []);
  assert.deepEqual(monitor.snapshot().running, []);
});

test('each approval request is reported once and leaves the snapshot when answered', async () => {
  const { world, monitor } = createWorld();
  world.running = [{ sessionId: 'a', startedAt: 10 }];
  await monitor.tick();
  world.approvals.set('a', [approval('r1')]);
  await monitor.tick();
  await monitor.tick();
  assert.deepEqual(world.requested, ['a:r1']);
  assert.deepEqual(monitor.snapshot().waiting, [{ sessionId: 'a', ...approval('r1') }]);
  world.approvals.set('a', [approval('r2')]);
  await monitor.tick();
  assert.deepEqual(world.requested, ['a:r1', 'a:r2']);
  world.approvals.clear();
  await monitor.tick();
  assert.deepEqual(monitor.snapshot().waiting, []);
});

test('ignored sessions appear nowhere', async () => {
  const { world, monitor } = createWorld();
  world.ignored.add('a');
  world.running = [{ sessionId: 'a', startedAt: 10 }];
  world.approvals.set('a', [approval('r1')]);
  await monitor.tick();
  await monitor.tick();
  world.results.set('a', ok());
  world.running = [];
  await monitor.settle('a');
  assert.deepEqual(monitor.snapshot(), { running: [], waiting: [] });
  assert.deepEqual([world.finished, world.requested], [[], []]);
});

test('overlapping ticks do not report twice', async () => {
  const { world, monitor } = createWorld();
  world.running = [{ sessionId: 'a', startedAt: 10 }];
  await monitor.tick();
  let listings = 0;
  world.results.set('a', ok());
  world.listing = async () => { listings += 1; await new Promise((resolve) => { setTimeout(resolve, 5); }); return []; };
  await Promise.all([monitor.tick(), monitor.tick(), monitor.settle('a'), monitor.tick()]);
  assert.deepEqual(world.finished, [{ sessionId: 'a', outcome: 'completed' }]);
  assert.equal(listings, 2, 'calls made during a tick share one follow-up tick');
});

test('onChange fires only when the board would look different', async () => {
  const { world, monitor } = createWorld();
  world.running = [{ sessionId: 'a', startedAt: 10 }];
  await monitor.tick();
  const after = world.changes;
  await monitor.tick();
  assert.equal(world.changes, after);
  world.approvals.set('a', [approval('r1')]);
  await monitor.tick();
  assert.equal(world.changes, after + 1);
});

test('a subscriber that throws does not stop the others from being reported', async () => {
  const finished: string[] = [];
  let running: Running[] = [{ sessionId: 'a', startedAt: 1 }, { sessionId: 'b', startedAt: 1 }];
  const monitor = createAssistantMonitor({
    listRunning: async () => running,
    listPendingApprovals: () => [],
    readRunResult: () => ok(),
    isStillOpenElsewhere: async () => false,
    readOutsideEnding: async () => 'completed',
    isIgnored: () => false,
    onFinished: ({ sessionId }) => { finished.push(sessionId); if (sessionId === 'a') throw new Error('database is locked'); },
    onApprovalRequested: () => {},
    onChange: () => {},
  });
  await monitor.tick();
  running = [];
  await monitor.tick();
  assert.deepEqual(finished, ['a', 'b']);
});

test('a look that fails is logged, never thrown, and what settled during it is still reported', async (t) => {
  const log = t.mock.method(console, 'error', () => {});
  let fails = true;
  const finished: string[] = [];
  const monitor = createAssistantMonitor({
    listRunning: async () => [{ sessionId: 'other', startedAt: 1 }],
    listPendingApprovals: () => [],
    readRunResult: () => ok(),
    isStillOpenElsewhere: async () => false,
    readOutsideEnding: async () => 'completed',
    isIgnored: () => { if (fails) throw new Error('database is locked'); return false; },
    onFinished: ({ sessionId }) => { finished.push(sessionId); },
    onApprovalRequested: () => {},
    onChange: () => {},
  });
  await monitor.settle('a');
  assert.equal(log.mock.callCount(), 1);
  fails = false;
  await monitor.tick();
  assert.deepEqual(finished, ['a']);
});
