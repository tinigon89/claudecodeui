import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { ClaudeSessionsProvider } from '@/modules/providers/list/claude/claude-sessions.provider.js';
import { CLAUDE_PREDEFINED_MODELS } from '@/modules/providers/list/claude/claude-models.provider.js';
import {
  abortClaudeSDKSession,
  describePendingApproval,
  getPendingApprovalsForSession,
  resolveToolApproval,
  listClaudeSDKBackgroundWork,
  queryClaudeSDK,
} from '@/modules/providers/list/claude/claude-runtime.provider.js';
import type { AnyRecord, NormalizedMessage, ProviderRuntimeContext } from '@/shared/types.js';

/**
 * A message sent while a session's background work is still running joins the
 * process that work runs under, as a new turn, instead of replacing the
 * process and stopping the work. Driven with a scripted SDK stream (the seam
 * is `context.createQuery`), recording what reaches the CLI and each client.
 */

const SESSION_ID = 'app-continue-session';

// A member run starts only on Claude Code 2.1.314 or newer. A script CLI that
// says so stands in for whatever is (or is not) installed on this machine.
let fakeCliDirectory = '';
const previousCliPath = process.env.CLAUDE_CLI_PATH;
test.before(async () => {
  fakeCliDirectory = await mkdtemp(path.join(os.tmpdir(), 'claude-continue-cli-'));
  const cliPath = path.join(fakeCliDirectory, 'claude.js');
  await writeFile(cliPath, "console.log('2.1.314 (Claude Code)');\n", 'utf8');
  process.env.CLAUDE_CLI_PATH = cliPath;
});
test.after(async () => {
  if (previousCliPath === undefined) {
    delete process.env.CLAUDE_CLI_PATH;
  } else {
    process.env.CLAUDE_CLI_PATH = previousCliPath;
  }
  await rm(fakeCliDirectory, { recursive: true, force: true });
});
const NATIVE_ID = 'native-continue-session';

type CanUseTool = (toolName: string, input: unknown) => Promise<{ behavior: string }>;

function createScriptedQuery() {
  const queue: Array<Record<string, unknown> | null> = [];
  let wake: (() => void) | null = null;
  const script = {
    emit: (...messages: Array<Record<string, unknown>>) => { queue.push(...messages); wake?.(); },
    end: () => { queue.push(null); wake?.(); },
    released: false,
    stdin: [] as AnyRecord[],
    /** Every control request the runtime made, in order. */
    controls: [] as unknown[][],
    /** Makes the named control request fail the way the CLI refuses one. */
    refuse: (_name: string, _value: unknown): boolean => false,
    options: null as AnyRecord | null,
  };
  const control = (name: string) => async (value?: unknown) => {
    script.controls.push([name, value]);
    if (script.refuse(name, value)) {
      throw new Error(`refused ${name}`);
    }
  };

  const createQuery: NonNullable<ProviderRuntimeContext['createQuery']> = ({ prompt, options }) => {
    script.options = options;
    void (async () => {
      for await (const message of prompt) {
        script.stdin.push(message as AnyRecord);
      }
      script.released = true;
    })();
    const iterator = (async function* () {
      for (;;) {
        if (queue.length === 0) {
          await new Promise<void>((resolve) => { wake = resolve; });
          wake = null;
          continue;
        }
        const next = queue.shift();
        if (!next) {
          return;
        }
        yield next;
      }
    })();
    return Object.assign(iterator, {
      interrupt: async () => { script.end(); },
      stopTask: control('stopTask'),
      setPermissionMode: control('setPermissionMode'),
      setModel: control('setModel'),
      applyFlagSettings: control('applyFlagSettings'),
    });
  };
  return { createQuery, script };
}

const settle = () => new Promise((resolve) => { setTimeout(resolve, 25); });

async function waitFor(condition: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 200 && !condition(); attempt += 1) {
    await settle();
  }
  assert.ok(condition(), 'condition never became true');
}

const init = (extra: AnyRecord = {}) => ({ type: 'system', subtype: 'init', session_id: NATIVE_ID, ...extra });
const say = (text: string) => ({
  type: 'assistant', session_id: NATIVE_ID, parent_tool_use_id: null,
  message: { role: 'assistant', content: [{ type: 'text', text }] },
});
const startTask = (taskId: string, taskType: string) => [
  {
    type: 'assistant', session_id: NATIVE_ID, parent_tool_use_id: null,
    message: { role: 'assistant', content: [{ type: 'tool_use', id: `toolu_${taskId}`, name: 'Bash', input: { command: 'npm run dev', run_in_background: true } }] },
  },
  { type: 'system', subtype: 'task_started', session_id: NATIVE_ID, task_id: taskId, tool_use_id: `toolu_${taskId}`, description: 'npm run dev', task_type: taskType },
];
const endTask = (taskId: string, status: string) => ({
  type: 'system', subtype: 'task_notification', session_id: NATIVE_ID, task_id: taskId, tool_use_id: `toolu_${taskId}`, status, summary: status, output_file: '',
});
const echo = (uuid: unknown) => ({
  type: 'user', session_id: NATIVE_ID, parent_tool_use_id: null, isReplay: true, uuid,
  message: { role: 'user', content: 'x' },
});
const result = () => ({ type: 'result', subtype: 'success', session_id: NATIVE_ID, result: 'ok', duration_ms: 1, num_turns: 1 });

const completes = (sent: NormalizedMessage[]) => sent.filter((message) => message.kind === 'complete');
const texts = (sent: NormalizedMessage[]) => sent.filter((message) => message.kind === 'text').map((message) => `${message.role}:${message.content}`);

type World = {
  /** The held process, and the one a turn that cannot join it starts. */
  held: ReturnType<typeof createScriptedQuery>['script'];
  fresh: ReturnType<typeof createScriptedQuery>['script'];
  first: { sent: NormalizedMessage[]; done: Promise<unknown> };
  send(command: string, options?: AnyRecord): { sent: NormalizedMessage[]; done: Promise<unknown>; settled: () => boolean };
};

/** A session whose first turn has ended with one background command running. */
async function withHeldSession(
  runTest: (world: World) => Promise<void>,
  { firstOptions = {}, initExtra = {}, taskType = 'local_bash' }: { firstOptions?: AnyRecord; initExtra?: AnyRecord; taskType?: string } = {},
): Promise<void> {
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'claude-continue-'));
  const held = createScriptedQuery();
  const fresh = createScriptedQuery();
  const sessions = new ClaudeSessionsProvider({ getLiveRunStartTime: () => null });
  let started = 0;
  const context: ProviderRuntimeContext = {
    resolveProviderSessionId: () => (started > 0 ? NATIVE_ID : null),
    resolveResumeModel: async (_sessionId, model) => model ?? undefined,
    getProviderModels: async () => CLAUDE_PREDEFINED_MODELS as never,
    normalizeMessage: (raw, sessionId) => sessions.normalizeMessage(raw, sessionId),
    isProviderInstalled: async () => true,
    createQuery: (input) => {
      started += 1;
      return (started === 1 ? held : fresh).createQuery(input);
    },
  };
  const send: World['send'] = (command, options = {}) => {
    const sent: NormalizedMessage[] = [];
    const writer = { send: (message: NormalizedMessage) => { sent.push(message); }, userId: null };
    let settled = false;
    const done = queryClaudeSDK(command, { sessionId: SESSION_ID, cwd, ...options }, writer as never, context)
      .finally(() => { settled = true; });
    return { sent, done, settled: () => settled };
  };

  const first = send('start the dev server', firstOptions);
  try {
    held.script.emit(init(initExtra), ...startTask('b1', taskType), result());
    await waitFor(() => completes(first.sent).length === 1);
    await runTest({ held: held.script, fresh: fresh.script, first, send });
  } finally {
    held.script.end();
    fresh.script.end();
    await first.done;
    await rm(cwd, { recursive: true, force: true });
  }
}

test('a message sent over background work is a turn on the same process, and the work goes on', async () => {
  await withHeldSession(async ({ held, fresh, first, send }) => {
    const firstEvents = first.sent.length;
    const second = send('change the title');
    await waitFor(() => held.stdin.length === 2);
    assert.deepEqual(held.stdin[1].message, { role: 'user', content: 'change the title' });
    assert.equal(fresh.options, null, 'no second process is started');
    assert.equal(completes(second.sent).length, 0, 'the turn is running');

    held.emit(init(), echo(held.stdin[1].uuid), say('done'), result());
    await second.done;

    assert.deepEqual(texts(second.sent), ['assistant:done'], 'the reply goes to the new turn, and its prompt is not repeated');
    assert.equal(completes(second.sent).length, 1);
    assert.equal(completes(second.sent)[0].exitCode, 0);
    assert.equal(first.sent.length, firstEvents, 'the earlier turn hears nothing more');
    assert.equal(held.released, false, 'the process is still held for the command');
    assert.equal(held.controls.some(([name]) => name === 'stopTask'), false);
    assert.deepEqual(listClaudeSDKBackgroundWork().map((entry) => entry.tasks.map((task) => task.taskId)), [['b1']]);

    // And again: the session can be talked to for as long as the work runs.
    const third = send('and the footer');
    await waitFor(() => held.stdin.length === 3);
    held.emit(init(), echo(held.stdin[2].uuid), say('footer done'), result());
    await third.done;
    assert.deepEqual(texts(third.sent), ['assistant:footer done']);
  });
});

test('the process is let go once a turn ends with the work over', async () => {
  await withHeldSession(async ({ held, send }) => {
    const second = send('stop the server');
    await waitFor(() => held.stdin.length === 2);
    held.emit(init(), echo(held.stdin[1].uuid), endTask('b1', 'stopped'));
    await settle();
    assert.equal(held.released, false, 'not in the middle of the turn');
    held.emit(say('stopped it'), result());
    await second.done;
    await waitFor(() => held.released);
  });
});

test('a message sent while the work reports back is not ended by that turn', async () => {
  await withHeldSession(async ({ held, send }) => {
    held.emit(endTask('b2', 'completed'), init(), say('b2 finished'));
    await settle();
    const second = send('one more thing');
    await waitFor(() => held.stdin.length === 2);
    held.emit(result());
    await settle();
    assert.equal(completes(second.sent).length, 0, 'that result belongs to the report');

    held.emit(init(), echo(held.stdin[1].uuid), say('sure'), result());
    await second.done;
    assert.equal(completes(second.sent).length, 1);
  });
});

test('the turn runs with the model, effort and permission mode it was sent with', async () => {
  await withHeldSession(async ({ held, send }) => {
    const second = send('plan it', { model: 'sonnet', effort: 'high', permissionMode: 'plan' });
    await waitFor(() => held.stdin.length === 2);
    assert.deepEqual(held.controls, [
      ['setModel', 'sonnet'],
      ['setPermissionMode', 'plan'],
      ['applyFlagSettings', { effortLevel: 'high', ultracode: null }],
    ]);
    held.emit(init(), echo(held.stdin[1].uuid), result());
    await second.done;

    // Back to the first turn's choices: the mode its settings gave it.
    held.controls.length = 0;
    const third = send('go', { model: 'opus' });
    await waitFor(() => held.stdin.length === 3);
    assert.deepEqual(held.controls.slice(0, 2), [['setModel', 'opus'], ['setPermissionMode', 'acceptEdits']]);
    assert.deepEqual(held.controls[2], ['applyFlagSettings', { effortLevel: null, ultracode: null }]);
    held.emit(init(), echo(held.stdin[2].uuid), result());
    await third.done;
  }, { firstOptions: { model: 'opus' }, initExtra: { permissionMode: 'acceptEdits' } });
});

test('permission rules tightened since the process started are honoured', async () => {
  const toolsSettings = (allowedTools: string[], disallowedTools: string[]) => ({ allowedTools, disallowedTools, skipPermissions: false });
  await withHeldSession(async ({ held, send }) => {
    const second = send('go', { toolsSettings: toolsSettings(['Bash(git status:*)'], ['Write']) });
    await waitFor(() => held.stdin.length === 2);
    assert.deepEqual(held.controls.filter(([name]) => name === 'applyFlagSettings'), [
      ['applyFlagSettings', { permissions: { ask: ['Bash(npm:*)'], deny: ['Write'] } }],
    ]);
    const { canUseTool } = held.options as { canUseTool: CanUseTool };
    assert.equal((await canUseTool('Write', {})).behavior, 'deny');
    assert.equal((await canUseTool('Bash', { command: 'git status' })).behavior, 'allow');
    held.emit(init(), echo(held.stdin[1].uuid), result());
    await second.done;
  }, { firstOptions: { toolsSettings: toolsSettings(['Bash(npm:*)', 'Bash(git status:*)'], []) } });
});

// The CLI replaces the whole `permissions` object it is sent, so rules sent to a
// member's process must carry the write block, or they would lift it.
test("rules sent to a member's held process keep the write block", async () => {
  const toolsSettings = (allowedTools: string[], disallowedTools: string[]) => ({ allowedTools, disallowedTools, skipPermissions: false });
  await withHeldSession(async ({ held, send }) => {
    const second = send('go', { memberRestricted: true, toolsSettings: toolsSettings([], ['Write']) });
    await waitFor(() => held.stdin.length === 2);
    assert.deepEqual(held.controls.filter(([name]) => name === 'applyFlagSettings'), [
      ['applyFlagSettings', { permissions: { ask: ['Bash(npm:*)'], deny: ['Write'], blockWritesOutsideWorkingDirectories: true } }],
    ]);
    held.emit(init(), echo(held.stdin[1].uuid), result());
    await second.done;

    // Unchanged rules are not sent again.
    held.controls.length = 0;
    const third = send('again', { memberRestricted: true, toolsSettings: toolsSettings([], ['Write']) });
    await waitFor(() => held.stdin.length === 3);
    assert.deepEqual(held.controls.filter(([name]) => name === 'applyFlagSettings'), []);
    held.emit(init(), echo(held.stdin[2].uuid), result());
    await third.done;
  }, { firstOptions: { memberRestricted: true, toolsSettings: toolsSettings(['Bash(npm:*)'], []) } });
});

test("a member's held process is sent no rules while they are unchanged", async () => {
  await withHeldSession(async ({ held, send }) => {
    const second = send('go', { memberRestricted: true });
    await waitFor(() => held.stdin.length === 2);
    assert.deepEqual(held.controls.filter(([name]) => name === 'applyFlagSettings'), []);
    held.emit(init(), echo(held.stdin[1].uuid), result());
    await second.done;
  }, { firstOptions: { memberRestricted: true } });
});

test('bypass, which a process not started with it refuses, is answered here instead', async () => {
  await withHeldSession(async ({ held, send }) => {
    held.refuse = (name, value) => name === 'setPermissionMode' && value === 'bypassPermissions';
    const second = send('go', { permissionMode: 'bypassPermissions' });
    await waitFor(() => held.stdin.length === 2);
    assert.deepEqual(held.controls.filter(([name]) => name === 'setPermissionMode'), [
      ['setPermissionMode', 'bypassPermissions'], ['setPermissionMode', 'default'],
    ]);
    const { canUseTool } = held.options as { canUseTool: CanUseTool };
    assert.equal((await canUseTool('Write', {})).behavior, 'allow');
    held.emit(init(), echo(held.stdin[1].uuid), result());
    await second.done;
  });
});

test('a turn whose settings cannot be applied is not sent, and says so', async () => {
  await withHeldSession(async ({ held, fresh, send }) => {
    held.refuse = (name) => name === 'setPermissionMode';
    const second = send('go', { permissionMode: 'plan' });
    await second.done;
    assert.equal(held.stdin.length, 1, 'the message never runs under the wrong permissions');
    assert.ok(second.sent.some((message) => message.kind === 'error' && String(message.content).includes('refused setPermissionMode')));
    assert.deepEqual(completes(second.sent).map((message) => message.exitCode), [1]);
    assert.equal(fresh.options, null);
    assert.equal(held.released, false, 'the background work is untouched');

    held.refuse = () => false;
    const third = send('go', { permissionMode: 'plan' });
    await waitFor(() => held.stdin.length === 2);
    held.emit(init(), echo(held.stdin[1].uuid), result());
    await third.done;
    assert.deepEqual(completes(third.sent).map((message) => message.exitCode), [0]);
  });
});

test('a process that exits before reading the message leaves it to a new process', async () => {
  await withHeldSession(async ({ held, fresh, send }) => {
    const second = send('still there?');
    await waitFor(() => held.stdin.length === 2);
    held.end();
    await waitFor(() => fresh.stdin.length === 1);
    assert.deepEqual(fresh.stdin[0].message, { role: 'user', content: 'still there?' });
    assert.equal(completes(second.sent).length, 0, 'the turn has not ended, it moved');
    fresh.emit(init(), say('yes'), result());
    await waitFor(() => completes(second.sent).length === 1);
    fresh.end();
    await second.done;
    assert.deepEqual(texts(second.sent), ['assistant:yes']);
  });
});

test('stopping a turn sent over background work ends it, without starting another process', async () => {
  await withHeldSession(async ({ held, fresh, send }) => {
    const second = send('long one');
    await waitFor(() => held.stdin.length === 2);
    assert.equal(await abortClaudeSDKSession(SESSION_ID), true);
    await second.done;
    assert.equal(fresh.options, null);
    assert.equal(completes(second.sent).length, 0, 'the abort handler sends the terminal event');
  });
});

for (const [name, options] of [
  ['an edited message', { resumeAnchorId: 'row-1' }],
  ['a turn in another folder', { cwd: os.tmpdir() }],
] as const) {
  test(`${name} cannot join the running conversation and replaces the process`, async () => {
    await withHeldSession(async ({ held, fresh, send }) => {
      const second = send('again', options);
      await waitFor(() => fresh.stdin.length === 1);
      assert.deepEqual(held.controls, [['stopTask', 'b1']]);
      assert.equal(held.released, true);
      held.end();
      fresh.emit(init(), result());
      fresh.end();
      await second.done;
    });
  });
}

// The launch options hold a member inside the project folder, and a later turn
// cannot change them, so a turn joins only a process started for the same kind of user.
test("a member turn does not join a process started without the member limits", async () => {
  await withHeldSession(async ({ held, fresh, send }) => {
    const second = send('change the title', { memberRestricted: true });
    await waitFor(() => fresh.options !== null);
    assert.equal(held.stdin.length, 1, 'nothing is written to the held process');
    assert.equal(fresh.options?.settings?.permissions?.blockWritesOutsideWorkingDirectories, true);
    fresh.emit(init(), say('done'), result());
    await waitFor(() => completes(second.sent).length === 1);
  });
});

test('an admin turn does not join a process started for a member', async () => {
  await withHeldSession(async ({ held, fresh, send }) => {
    const second = send('change the title');
    await waitFor(() => fresh.options !== null);
    assert.equal(held.stdin.length, 1);
    fresh.emit(init(), say('done'), result());
    await waitFor(() => completes(second.sent).length === 1);
  }, { firstOptions: { memberRestricted: true } });
});

test("a member's next turn joins the member's own held process", async () => {
  await withHeldSession(async ({ held, fresh, send }) => {
    const second = send('change the title', { memberRestricted: true });
    await waitFor(() => held.stdin.length === 2);
    assert.equal(fresh.options, null);
    held.emit(init(), echo(held.stdin[1].uuid), say('done'), result());
    await second.done;
  }, { firstOptions: { memberRestricted: true } });
});

// The websocket gateway lets a member answer only the prompts of a member's run.
test('a pending approval says whether its process runs under the member limits', async () => {
  for (const memberRestricted of [true, false]) {
    await withHeldSession(async ({ held, first }) => {
      const canUseTool = held.options?.canUseTool as CanUseTool;
      const answer = canUseTool('Bash', { command: 'ls' });
      const [pending] = getPendingApprovalsForSession(SESSION_ID);
      const requestId = pending.requestId as string;
      // The frame itself says so too: it is sent before the request is listed.
      const prompt = first.sent.find((message) => message.kind === 'permission_request');
      assert.equal(prompt?.memberRestricted === true, memberRestricted);
      assert.deepEqual(describePendingApproval(requestId), { sessionId: SESSION_ID, memberRestricted });
      resolveToolApproval(requestId, { allow: false });
      await answer;
      assert.equal(describePendingApproval(requestId), null);
    }, { firstOptions: { memberRestricted } });
  }
});
