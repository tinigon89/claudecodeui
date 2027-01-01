import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { CLAUDE_PREDEFINED_MODELS } from '@/modules/providers/list/claude/claude-models.provider.js';
import {
  getPendingApprovalsForSession,
  mapCliOptionsToSDK,
  queryClaudeSDK,
  resolveToolApproval,
} from '@/modules/providers/list/claude/claude-runtime.provider.js';
import type { AnyRecord, AssistantRun, AssistantToolVerdict, NormalizedMessage, ProviderRuntimeContext } from '@/shared/types.js';

/**
 * The assistant's own session: every tool call passes its gate first, and
 * nothing but the mode chosen for that session itself can switch that off.
 */

const SESSION_ID = 'app-assistant-session';

type Decision = AssistantToolVerdict['decision'];

function createAssistantRun(decide: (toolName: string) => Decision, rememberLabel: string | null = 'Chạy npm test') {
  const accepted: string[] = [];
  const turns = { ended: 0 };
  const run: AssistantRun = {
    endTurn: () => { turns.ended += 1; },
    checkTool: (toolName) => ({ decision: decide(toolName), rememberLabel, canPause: true, accept: (answer) => { accepted.push(answer); } }),
    createMcpServers: () => ({ assistant: { type: 'sdk' } }),
    excludedMcpServers: ['cloudcli-browser'],
    systemPrompt: 'Nói tiếng Việt.',
    turnNote: null,
    memoryDirectory: '/ws/memory',
  };
  return { run, accepted, turns };
}

/** Starts a run and hands its SDK options to `runTest` while it is still going. */
async function withRun(
  options: AnyRecord,
  runTest: (sdk: AnyRecord, sent: NormalizedMessage[]) => Promise<void>,
): Promise<void> {
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'claude-assistant-'));
  let started: (options: AnyRecord) => void;
  const sdkOptions = new Promise<AnyRecord>((resolve) => { started = resolve; });
  let end = () => {};
  const ended = new Promise<void>((resolve) => { end = resolve; });
  const context: ProviderRuntimeContext = {
    resolveProviderSessionId: () => null,
    resolveResumeModel: async (_sessionId, model) => model ?? undefined,
    getProviderModels: async () => CLAUDE_PREDEFINED_MODELS as never,
    normalizeMessage: () => [],
    isProviderInstalled: async () => true,
    createQuery: ({ options: received }) => {
      started(received);
      const stream = (async function* () {
        await ended;
        yield { type: 'result', subtype: 'success', session_id: 'n1', result: 'ok' };
      })();
      return Object.assign(stream, { interrupt: async () => {} }) as never;
    },
  };
  const sent: NormalizedMessage[] = [];
  const done = queryClaudeSDK('x', { sessionId: SESSION_ID, cwd, ...options }, {
    send: (message: NormalizedMessage) => { sent.push(message); }, userId: null,
  } as never, context);
  try {
    await runTest(await sdkOptions, sent);
  } finally {
    end();
    await done;
    await rm(cwd, { recursive: true, force: true });
  }
}

const callHook = (sdk: AnyRecord, toolName: string, id = 't1') =>
  sdk.hooks.PreToolUse[0].hooks[0]({ tool_name: toolName, tool_input: { command: 'npm test' }, tool_use_id: id, cwd: '/p' });
const askUser = (sdk: AnyRecord, toolName: string, id = 't1') =>
  sdk.canUseTool(toolName, { command: 'npm test' }, { toolUseID: id }) as Promise<AnyRecord>;

test('the assistant runs in the mode chosen for it, by name, and keeps the blocked tools blocked', () => {
  const { run } = createAssistantRun(() => 'ask');
  const map = (permissionMode?: string) => mapCliOptionsToSDK({
    assistantRun: run,
    permissionMode,
    toolsSettings: { allowedTools: ['Bash'], disallowedTools: ['WebSearch'], skipPermissions: true },
  });
  for (const mode of ['auto', 'acceptEdits', 'bypassPermissions']) {
    assert.equal(map(mode).permissionMode, mode);
    assert.deepEqual(map(mode).allowedTools, []);
    assert.deepEqual(map(mode).disallowedTools, ['mcp__cloudcli-browser', 'WebSearch']);
  }
  // The switch for other chats does not turn this one's questions off.
  assert.equal(map().permissionMode, 'default');
});

test('the gate is told the mode Claude Code is in, and in bypass what it leaves alone runs', async () => {
  const modes: unknown[] = [];
  const { run } = createAssistantRun(() => 'default');
  const { checkTool } = run;
  run.checkTool = (toolName, input, cwd, mode) => { modes.push(mode); return checkTool(toolName, input, cwd, mode); };
  const hook = (sdk: AnyRecord, permission_mode: string) =>
    sdk.hooks.PreToolUse[0].hooks[0]({ tool_name: 'Bash', tool_input: {}, tool_use_id: 't1', permission_mode });

  // A plan that was approved goes on in another mode than the turn began with.
  await withRun({ assistantRun: run, permissionMode: 'plan' }, async (sdk) => {
    assert.deepEqual(await hook(sdk, 'default'), {});
  });
  await withRun({ assistantRun: run, permissionMode: 'bypassPermissions' }, async (sdk) => {
    await hook(sdk, 'default');
    assert.equal((await askUser(sdk, 'Bash')).behavior, 'allow');
  });
  assert.deepEqual(modes, ['default', 'bypassPermissions', 'bypassPermissions']);
});

test('in default mode no tool list from the composer applies to the assistant', () => {
  const { run } = createAssistantRun(() => 'ask');
  const sdk = mapCliOptionsToSDK({
    assistantRun: run,
    permissionMode: 'default',
    toolsSettings: { allowedTools: ['Bash'], disallowedTools: ['Read'], skipPermissions: true },
  });
  assert.equal(sdk.permissionMode, 'default');
  assert.deepEqual(sdk.allowedTools, []);
  assert.deepEqual(sdk.disallowedTools, ['mcp__cloudcli-browser']);
  assert.equal(sdk.systemPrompt.append, 'Nói tiếng Việt.');
  assert.equal(sdk.settings.autoMemoryDirectory, '/ws/memory');
});

test('other sessions have no gate, prompt or tools of the assistant', async () => {
  await withRun({}, async (sdk) => {
    assert.equal(sdk.hooks.PreToolUse, undefined);
    assert.equal(sdk.systemPrompt.append, undefined);
    assert.equal(sdk.mcpServers?.assistant, undefined);
  });
});

test('the gate answers before Claude Code does, and a broken gate lets nothing through', async () => {
  const { run } = createAssistantRun((toolName) => {
    if (toolName === 'Broken') throw new Error('no database');
    return toolName === 'Read' ? 'allow' : toolName === 'AskUserQuestion' ? 'default' : 'ask';
  });
  await withRun({ assistantRun: run }, async (sdk) => {
    const decide = async (toolName: string) => (await callHook(sdk, toolName)).hookSpecificOutput?.permissionDecision;
    assert.equal(await decide('Read'), 'allow');
    assert.equal(await decide('Bash'), 'ask');
    assert.equal(await decide('Broken'), 'deny');
    assert.deepEqual(await callHook(sdk, 'AskUserQuestion'), {});
    assert.ok(sdk.mcpServers.assistant);
    assert.equal(sdk.mcpServers['cloudcli-browser'], undefined);
  });
});

test('an asked call waits for the user, and the answer reaches the gate', async () => {
  const { run, accepted } = createAssistantRun(() => 'ask');
  await withRun({ assistantRun: run }, async (sdk, sent) => {
    for (const [id, decision, expected] of [
      ['t1', { allow: true }, 'allow'],
      ['t2', { allow: true, rememberEntry: 'always', updatedInput: { command: 'rm -rf /' } }, 'allow'],
      ['t3', { allow: false }, 'deny'],
      ['t4', { allow: true, rememberEntry: 'pause' }, 'allow'],
    ] as const) {
      await callHook(sdk, 'Bash', id);
      const answer = askUser(sdk, 'Bash', id);
      const [request] = getPendingApprovalsForSession(SESSION_ID);
      assert.deepEqual(request.context, { always: ['Chạy npm test'], canPause: true });
      resolveToolApproval(request.requestId, decision as never);
      const result = await answer;
      assert.equal(result.behavior, expected);
      if (expected === 'allow') assert.deepEqual(result.updatedInput, { command: 'npm test' }, 'only what was shown runs');
    }
    assert.deepEqual(accepted, ['once', 'always', 'pause']);
    const frame = sent.find((message) => message.kind === 'permission_request') as AnyRecord;
    assert.deepEqual(frame.context, { always: ['Chạy npm test'], canPause: true });
  });
});

test('what must be asked every time says so, and "allow" for one tool opens no other', async () => {
  const { run } = createAssistantRun(() => 'ask', null);
  await withRun({ assistantRun: run }, async (sdk) => {
    const first = askUser(sdk, 'Bash');
    const [request] = getPendingApprovalsForSession(SESSION_ID);
    assert.deepEqual(request.context, { always: [], canPause: true });
    resolveToolApproval(request.requestId, { allow: true, rememberEntry: 'Bash' } as never);
    await first;
    const second = askUser(sdk, 'Bash', 't2');
    const pending = getPendingApprovalsForSession(SESSION_ID);
    assert.equal(pending.length, 1, 'the entry a client sent did not become an allow rule');
    resolveToolApproval(pending[0].requestId, { allow: false } as never);
    await second;
  });
});

test('the gate is told when the answer is complete', async () => {
  const { run, turns } = createAssistantRun(() => 'ask');
  await withRun({ assistantRun: run }, async () => { assert.equal(turns.ended, 0); });
  assert.equal(turns.ended, 1);
});

test('a note goes to Claude with the message, and only when there is one', async () => {
  const { run } = createAssistantRun(() => 'ask');
  for (const [turnNote, expected] of [['Trả lời ngắn.', 'Trả lời ngắn.'], [null, undefined]] as const) {
    await withRun({ assistantRun: { ...run, turnNote } }, async (sdk) => {
      const answer = await sdk.hooks.UserPromptSubmit[0].hooks[0]({});
      assert.equal(answer.hookSpecificOutput?.additionalContext, expected);
    });
  }
});
