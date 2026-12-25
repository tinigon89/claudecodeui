import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';

import { createAssistantGate } from '@/modules/assistant/services/assistant-gate.service.js';

/** Nothing that acts on the machine or the outside may run without the user's word. */

const WORKSPACE = path.resolve('/work/my-agents');
const DOWNLOADS = path.resolve('/home/me/Downloads');

function createGate() {
  let saved: string | null = null;
  const gate = createAssistantGate({
    workspace: WORKSPACE,
    memoryDirectory: path.join(WORKSPACE, 'memory'),
    store: { get: () => saved, set: (value) => { saved = value; } },
    now: () => 7,
  });
  gate.beginTurn({ automatic: false });
  const decide = (tool: string, input: unknown = {}, cwd?: string) => gate.check(tool, input, cwd).decision;
  /** 'free', 'ask' (can be remembered) or 'always'. */
  const level = (tool: string, input: unknown = {}, cwd?: string) => {
    const verdict = gate.check(tool, input, cwd);
    if (verdict.decision !== 'ask') return verdict.decision === 'allow' ? 'free' : verdict.decision;
    return verdict.rememberLabel === null ? 'always' : 'ask';
  };
  return { gate, decide, level };
}

const chrome = (name: string) => `mcp__claude-in-chrome__${name}`;
const mail = (name: string) => `mcp__flectar-mail__${name}`;

test('looking around is free', () => {
  const { level } = createGate();
  for (const [tool, input] of [
    ['Read', { file_path: '/home/me/notes.txt' }],
    ['Glob', { pattern: '**/*.exe', path: DOWNLOADS }],
    ['Grep', { pattern: 'x', path: DOWNLOADS }],
    ['WebSearch', { query: 'thời tiết' }],
    ['Agent', { prompt: 'x' }],
    ['mcp__assistant__get_board', {}],
    ['mcp__assistant__read_session', { sessionId: 's1' }],
    [mail('search_messages'), { query: 'x' }],
    [mail('read_message'), { id: 1 }],
    ['PowerShell', { command: 'Get-ChildItem C:\\Users\\me\\Downloads -Recurse | Measure-Object -Property Length -Sum' }],
    ['Bash', { command: 'ls -la "/c/My Files"' }],
  ] as const) {
    assert.equal(level(tool, input), 'free', `${tool} ${JSON.stringify(input)}`);
  }
});

test('actions are asked, and a tool nobody knows is an action', () => {
  const { level } = createGate();
  for (const [tool, input] of [
    ['Bash', { command: 'npm run build' }],
    ['PowerShell', { command: 'python tidy.py' }],
    ['Monitor', { command: 'ls' }],
    ['Write', { file_path: path.join(DOWNLOADS, 'a.txt'), content: 'x' }],
    ['Edit', { file_path: 'src/a.ts' }],
    ['NotebookEdit', { notebook_path: 'a.ipynb' }],
    ['WebFetch', { url: 'https://example.com/a' }],
    [mail('create_draft'), { to: 'a@b.c' }],
    ['mcp__assistant__trash_files', { paths: [path.join(DOWNLOADS, 'a.exe')] }],
    ['mcp__something__list_things', {}],
    ['CronCreate', {}],
  ] as const) {
    assert.equal(level(tool, input), 'ask', `${tool} ${JSON.stringify(input)}`);
  }
});

test('a question to the user is left to Claude Code, which asks it', () => {
  const { level } = createGate();
  assert.equal(level('AskUserQuestion'), 'default');
  assert.equal(level('ExitPlanMode'), 'default');
});

test('what cannot be undone, sends something out or opens a secret is asked every time', () => {
  const { level } = createGate();
  for (const [tool, input] of [
    ['Bash', { command: 'rm -rf build' }],
    ['Bash', { command: 'git push origin main' }],
    ['Bash', { command: 'npm run deploy' }],
    ['Bash', { command: 'cat .env' }],
    ['PowerShell', { command: 'Remove-Item a.txt' }],
    ['PowerShell', { command: 'Get-Content "C:\\p\\.env.local"' }],
    ['Bash', { command: '' }],
    ['Read', { file_path: 'C:\\p\\.env' }],
    ['Read', { file_path: '/home/me/.claude.json' }],
    ['Read', { file_path: '/home/me/.ssh/config' }],
    ['Read', { file_path: '/home/me/.cloudcli/auth.db' }],
    ['Read', { file_path: '\\\\evil\\share\\a.txt' }],
    ['Grep', { pattern: 'KEY', glob: '.env*' }],
    ['Write', { file_path: '/home/me/.claude/settings.json' }],
    ['Write', { file_path: 'CLAUDE.md' }],
    ['Write', { file_path: '/p/.git/hooks/pre-commit' }],
    ['Write', {}],
    [mail('send_draft'), { id: 1 }],
    [mail('create_rule'), {}],
    ['mcp__assistant__send_to_session', { sessionId: 's1', message: 'x' }],
    ['mcp__assistant__trash_files', { paths: [] }],
    ['mcp__assistant__trash_files', { paths: [path.join(DOWNLOADS, 'a'), path.resolve('/other/b')] }],
    [chrome('javascript_tool'), { text: '1' }],
    [chrome('file_upload'), {}],
    ['WebFetch', { url: 'file:///etc/passwd' }],
  ] as const) {
    assert.equal(level(tool, input), 'always', `${tool} ${JSON.stringify(input)}`);
  }
});

test('a listing command is free only when it can do nothing else', () => {
  const { level } = createGate();
  for (const command of [
    'ls; npm test', 'ls && npm test', 'ls > out.txt', 'ls $(whoami)', 'ls `whoami`', 'ls\nnpm test', 'ls | xargs touch',
    'Get-ChildItem | ForEach-Object { $_ }', 'Get-ChildItem Env:', 'dir \\\\evil\\share', 'ls //evil/share', 'lsof', 'dir %TEMP%',
    'Get-Item HKLM:\\Software',
  ]) {
    assert.notEqual(level('Bash', { command }), 'free', command);
  }
});

test('its own notes are free to write, everything around them is not', () => {
  const { level } = createGate();
  assert.equal(level('Write', { file_path: path.join(WORKSPACE, 'memory', 'MEMORY.md') }), 'free');
  assert.equal(level('Edit', { file_path: 'memory/thoi-quen.md' }), 'free');
  assert.equal(level('Write', { file_path: 'memory/run.ps1' }), 'ask');
  assert.equal(level('Write', { file_path: 'memory/../other.md' }), 'ask');
  assert.equal(level('Write', { file_path: 'memory/a.md:evil.md' }), 'ask');
});

test('a remembered answer covers the same thing and nothing beside it', () => {
  const { gate, decide } = createGate();
  gate.check('Write', { file_path: path.join(DOWNLOADS, 'a.txt') }).accept(true);
  assert.equal(decide('Write', { file_path: path.join(DOWNLOADS, 'b.txt') }), 'allow');
  assert.equal(decide('Edit', { file_path: path.join(DOWNLOADS, 'a.txt') }), 'allow');
  assert.equal(decide('Write', { file_path: path.join(DOWNLOADS, 'sub', 'a.txt') }), 'ask');
  assert.equal(decide('Write', { file_path: path.join(DOWNLOADS, '.env') }), 'ask');
  assert.equal(decide('mcp__assistant__trash_files', { paths: [path.join(DOWNLOADS, 'a.txt')] }), 'ask');

  gate.check('Bash', { command: 'npm test' }, '/p1').accept(true);
  assert.equal(decide('Bash', { command: 'npm test' }, '/p1'), 'allow');
  assert.equal(decide('Bash', { command: 'npm test' }, '/p2'), 'ask');
  assert.equal(decide('Bash', { command: 'npm test -- --watch' }, '/p1'), 'ask');

  gate.check(mail('label_messages'), { ids: [1], label: 'a' }).accept(true);
  assert.equal(decide(mail('label_messages'), { label: 'a', ids: [1] }), 'allow');
  assert.equal(decide(mail('label_messages'), { label: 'a', ids: [2] }), 'ask');
});

test('allowing once is not remembering, and a remembered answer can be taken back', () => {
  const { gate, decide } = createGate();
  gate.check('Bash', { command: 'npm test' }).accept(false);
  assert.equal(decide('Bash', { command: 'npm test' }), 'ask');

  gate.check('Bash', { command: 'npm test' }).accept(true);
  gate.check('Bash', { command: 'npm test' }).accept(true);
  const [entry, ...others] = gate.listRemembered();
  assert.equal(others.length, 0);
  assert.match(entry.label, /npm test/);
  gate.forget(entry.id);
  assert.equal(decide('Bash', { command: 'npm test' }), 'ask');
});

test('what is always asked is never remembered', () => {
  const { gate, decide } = createGate();
  gate.check('Bash', { command: 'git push' }).accept(true);
  assert.equal(decide('Bash', { command: 'git push' }), 'ask');
  assert.deepEqual(gate.listRemembered(), []);
});

test('a turn nobody typed asks even about what was remembered', () => {
  const { gate, level } = createGate();
  gate.check('Bash', { command: 'npm test' }).accept(true);
  gate.beginTurn({ automatic: true });
  assert.equal(level('Bash', { command: 'npm test' }), 'always');
  gate.beginTurn({ automatic: false });
  assert.equal(level('Bash', { command: 'npm test' }), 'free');
});

test('Chrome is allowed per site and per task, looking apart from acting', () => {
  const { gate, decide } = createGate();
  assert.equal(decide(chrome('tabs_context_mcp')), 'allow');
  gate.check(chrome('navigate'), { url: 'https://a.com/x' }).accept(false);
  assert.equal(decide(chrome('navigate'), { url: 'a.com/y' }), 'allow');
  assert.equal(decide(chrome('read_page')), 'allow');
  assert.equal(decide(chrome('computer'), { action: 'screenshot' }), 'allow');
  assert.equal(decide(chrome('computer'), { action: 'left_click' }), 'ask');
  assert.equal(decide(chrome('navigate'), { url: 'https://b.com' }), 'ask');

  gate.check(chrome('computer'), { action: 'left_click' }).accept(false);
  assert.equal(decide(chrome('form_input')), 'allow');
  assert.equal(decide(chrome('navigate'), { url: 'https://b.com' }), 'ask');

  gate.beginTurn({ automatic: false });
  assert.equal(decide(chrome('navigate'), { url: 'https://a.com' }), 'ask');
  assert.equal(decide(chrome('computer'), { action: 'left_click' }), 'ask');
});

test('a Chrome batch is as strict as its strictest step', () => {
  const { gate, level, decide } = createGate();
  const batch = (...actions: unknown[]) => ({ actions });
  gate.check(chrome('navigate'), { url: 'https://a.com' }).accept(false);
  assert.equal(decide(chrome('browser_batch'), batch({ name: 'read_page', input: {} })), 'allow');
  assert.equal(decide(chrome('browser_batch'), batch({ name: 'read_page', input: {} }, { name: 'computer', input: { action: 'type' } })), 'ask');
  assert.equal(level(chrome('browser_batch'), batch({ name: 'javascript_tool', input: {} })), 'always');
  gate.check(chrome('browser_batch'), batch({ name: 'javascript_tool', input: {} }, { name: 'computer', input: { action: 'type' } })).accept(false);
  assert.equal(decide(chrome('computer'), { action: 'type' }), 'ask', 'a mixed batch grants nothing further');
  assert.equal(decide(chrome('browser_batch'), {}), 'ask');
});

test('damaged stored answers allow nothing', () => {
  for (const damaged of ['{', '{}', '[null,1,{"key":""}]']) {
    const gate = createAssistantGate({
      workspace: WORKSPACE, memoryDirectory: WORKSPACE, store: { get: () => damaged, set: () => {} }, now: () => 0,
    });
    assert.equal(gate.check('Bash', { command: 'npm test' }).decision, 'ask');
    assert.deepEqual(gate.listRemembered(), []);
  }
});
