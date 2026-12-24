import assert from 'node:assert/strict';
import test from 'node:test';

import { buildClaudeSdkEnv, mapCliOptionsToSDK } from '@/modules/providers/list/claude/claude-runtime.provider.js';

// Claude Code turns the Artifact tools off for SDK-driven sessions unless
// CLAUDE_CODE_ARTIFACT is set, so a UI session would lose them mid-conversation.
test('SDK sessions opt into the Artifact tools by default', () => {
  assert.equal(buildClaudeSdkEnv({}).CLAUDE_CODE_ARTIFACT, '1');
});

test('a host CLAUDE_CODE_ARTIFACT value wins over the default', () => {
  assert.equal(buildClaudeSdkEnv({ CLAUDE_CODE_ARTIFACT: '0' }).CLAUDE_CODE_ARTIFACT, '0');
});

test('SDK sessions are labeled claudecodeui, and a host value wins', () => {
  assert.equal(buildClaudeSdkEnv({}).CLAUDE_CODE_ENTRYPOINT, 'claudecodeui');
  assert.equal(buildClaudeSdkEnv({ CLAUDE_CODE_ENTRYPOINT: 'x' }).CLAUDE_CODE_ENTRYPOINT, 'x');
});

test('host env vars are still forwarded', () => {
  assert.equal(buildClaudeSdkEnv({ ANTHROPIC_BASE_URL: 'http://proxy' }).ANTHROPIC_BASE_URL, 'http://proxy');
});

// Claude in Chrome loads only when the CLI starts with --chrome: its "enabled by
// default" setting covers interactive sessions, never SDK-driven ones.
async function extraArgsWith(value: string | undefined) {
  const previous = process.env.CLAUDE_IN_CHROME;
  if (value === undefined) {
    delete process.env.CLAUDE_IN_CHROME;
  } else {
    process.env.CLAUDE_IN_CHROME = value;
  }
  try {
    return mapCliOptionsToSDK({}).extraArgs;
  } finally {
    if (previous === undefined) {
      delete process.env.CLAUDE_IN_CHROME;
    } else {
      process.env.CLAUDE_IN_CHROME = previous;
    }
  }
}

test('CLAUDE_IN_CHROME starts SDK sessions with Claude in Chrome', async () => {
  for (const value of ['1', 'true', 'TRUE', ' yes ', 'on']) {
    assert.deepEqual(await extraArgsWith(value), { chrome: null }, `value ${JSON.stringify(value)}`);
  }
});

test('SDK sessions leave Claude in Chrome off unless CLAUDE_IN_CHROME turns it on', async () => {
  for (const value of [undefined, '', '0', 'false', 'off', 'no']) {
    assert.equal((await extraArgsWith(value))?.chrome, undefined, `value ${JSON.stringify(value)}`);
  }
});

// A member of a shared project may only write inside that project's folder.
test('member sessions block writes outside the project and run in acceptEdits', () => {
  const sdkOptions = mapCliOptionsToSDK({
    memberRestricted: true,
    permissionMode: 'bypassPermissions',
    toolsSettings: { skipPermissions: true },
  });
  assert.equal(sdkOptions.permissionMode, 'acceptEdits');
  assert.equal(sdkOptions.settings.permissions.blockWritesOutsideWorkingDirectories, true);
  assert.deepEqual(sdkOptions.settingSources, ['project', 'user', 'local']);
});

test('member sessions never get Claude in Chrome', () => {
  const previous = process.env.CLAUDE_IN_CHROME;
  process.env.CLAUDE_IN_CHROME = '1';
  try {
    assert.equal(mapCliOptionsToSDK({ memberRestricted: true }).extraArgs?.chrome, undefined);
  } finally {
    if (previous === undefined) {
      delete process.env.CLAUDE_IN_CHROME;
    } else {
      process.env.CLAUDE_IN_CHROME = previous;
    }
  }
});

test('member settings keep ultracode settings', () => {
  const { settings } = mapCliOptionsToSDK({ memberRestricted: true, model: 'opus', effort: 'ultracode' });
  assert.equal(settings.ultracode, true);
  assert.equal(settings.enableWorkflows, true);
  assert.equal(settings.permissions.blockWritesOutsideWorkingDirectories, true);
});

test('admin sessions are unchanged', () => {
  assert.equal(mapCliOptionsToSDK({}).settings, undefined);
  const { settings, permissionMode } = mapCliOptionsToSDK({
    model: 'opus', effort: 'ultracode', toolsSettings: { skipPermissions: true },
  });
  assert.equal(settings.permissions, undefined);
  assert.equal(permissionMode, 'bypassPermissions');
});
