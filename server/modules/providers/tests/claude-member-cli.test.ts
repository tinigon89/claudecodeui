import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { CLAUDE_PREDEFINED_MODELS } from '@/modules/providers/list/claude/claude-models.provider.js';
import {
  findMemberCliProblem,
  queryClaudeSDK,
} from '@/modules/providers/list/claude/claude-runtime.provider.js';
import type { AnyRecord, CliVersionProbe, NormalizedMessage, ProviderRuntimeContext } from '@/shared/types.js';

/**
 * A member's limit on writes outside the project is a Claude Code setting
 * (`permissions.blockWritesOutsideWorkingDirectories`) that releases before
 * 2.1.314 ignore without a word, as does the SDK's bundled 2.1.311 that runs
 * when no CLI resolves. A member run therefore refuses to start on such a CLI;
 * an admin's run is not affected.
 *
 * The CLI is a script handed over through CLAUDE_CLI_PATH, which both the
 * resolver and the probe run with Node on every platform, so no real CLI on
 * this machine decides the outcome. The SDK itself is never spawned: the
 * query is scripted through `context.createQuery`.
 */

let directory = '';
let cliCount = 0;

test.before(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'claude-member-cli-'));
});

test.after(async () => {
  await rm(directory, { recursive: true, force: true });
});

/** A fresh CLI path that prints `version` (each path is probed on its own). */
async function fakeCli(version: string): Promise<string> {
  cliCount += 1;
  const cliPath = path.join(directory, `claude-${cliCount}.js`);
  await writeFile(cliPath, `console.log(${JSON.stringify(`${version} (Claude Code)`)});\n`, 'utf8');
  return cliPath;
}

async function runWithCli(cliPath: string, options: AnyRecord) {
  const previous = process.env.CLAUDE_CLI_PATH;
  process.env.CLAUDE_CLI_PATH = cliPath;
  const sent: NormalizedMessage[] = [];
  let launched: AnyRecord | null = null;
  const context: ProviderRuntimeContext = {
    resolveProviderSessionId: () => null,
    resolveResumeModel: async (_sessionId, model) => model ?? undefined,
    getProviderModels: async () => CLAUDE_PREDEFINED_MODELS as never,
    normalizeMessage: () => [],
    // Claims the CLI is missing, so the refusal must not be replaced by the generic install hint.
    isProviderInstalled: async () => false,
    createQuery: ({ options: sdkOptions }) => {
      launched = sdkOptions;
      const iterator = (async function* () {
        yield { type: 'system', subtype: 'init', session_id: 'native-member-cli' };
        yield { type: 'result', subtype: 'success', session_id: 'native-member-cli', result: 'ok', duration_ms: 1, num_turns: 1 };
      })();
      return Object.assign(iterator, { interrupt: async () => undefined });
    },
  };
  try {
    await queryClaudeSDK(
      'change the title',
      { sessionId: `member-cli-${cliCount}`, cwd: directory, ...options },
      { send: (message: NormalizedMessage) => { sent.push(message); }, userId: null } as never,
      context,
    );
  } finally {
    if (previous === undefined) {
      delete process.env.CLAUDE_CLI_PATH;
    } else {
      process.env.CLAUDE_CLI_PATH = previous;
    }
  }
  return { sent, launched: launched as AnyRecord | null };
}

const errors = (sent: NormalizedMessage[]) => sent.filter((message) => message.kind === 'error').map((message) => String(message.content));
const completes = (sent: NormalizedMessage[]) => sent.filter((message) => message.kind === 'complete');

test('a member run on a CLI older than 2.1.314 is refused with a run error, and no CLI starts', async () => {
  const { sent, launched } = await runWithCli(await fakeCli('2.1.311'), { memberRestricted: true });

  assert.equal(launched, null, 'the CLI must not start');
  const [error] = errors(sent);
  assert.match(error, /2\.1\.314/);
  assert.match(error, /2\.1\.311/);
  assert.equal(completes(sent).length, 1);
  assert.equal((completes(sent)[0] as AnyRecord).exitCode, 1);
});

test('a member run on 2.1.314 or newer starts, with the write block', async () => {
  for (const version of ['2.1.314', '2.2.0']) {
    const { sent, launched } = await runWithCli(await fakeCli(version), { memberRestricted: true });
    assert.deepEqual(errors(sent), []);
    assert.equal(launched?.settings?.permissions?.blockWritesOutsideWorkingDirectories, true);
  }
});

test("an admin's run is not held to the member minimum", async () => {
  const { sent, launched } = await runWithCli(await fakeCli('2.1.311'), {});
  assert.deepEqual(errors(sent), []);
  assert.ok(launched);
});

test('no CLI found, or one that will not say its version, is a reason to refuse', () => {
  assert.match(findMemberCliProblem(undefined) ?? '', /not found/i);

  const silent = (): CliVersionProbe => ({ installed: true, exitCode: 1, version: null });
  assert.match(findMemberCliProblem('/no/such/claude-silent', silent) ?? '', /could not tell/i);

  const missing = (): CliVersionProbe => ({ installed: false, exitCode: null, version: null });
  assert.match(findMemberCliProblem('/no/such/claude-missing', missing) ?? '', /could not be started/i);
});

test('a CLI that is new enough is probed once per path; one that is not is probed again', () => {
  let probes = 0;
  const current = (): CliVersionProbe => { probes += 1; return { installed: true, exitCode: 0, version: '2.1.320' }; };
  assert.equal(findMemberCliProblem('/cache/claude-current', current), null);
  assert.equal(findMemberCliProblem('/cache/claude-current', current), null);
  assert.equal(probes, 1);
  assert.equal(findMemberCliProblem('/cache/claude-other', current), null);
  assert.equal(probes, 2);

  // An old CLI may be updated in place, which must take effect without a restart.
  let oldProbes = 0;
  const old = (): CliVersionProbe => { oldProbes += 1; return { installed: true, exitCode: 0, version: '2.1.300' }; };
  assert.ok(findMemberCliProblem('/cache/claude-old', old));
  assert.ok(findMemberCliProblem('/cache/claude-old', old));
  assert.equal(oldProbes, 2);
});
