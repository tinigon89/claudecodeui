import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';

import { createAssistantGate, resolveToolPath } from '@/modules/assistant/services/assistant-gate.service.js';

/** Nothing that acts on the machine or the outside, or opens a secret, may run without the user's word. */

const HOME = path.resolve('/home/me');
const WORKSPACE = path.resolve('/work/my-agents');
const DOWNLOADS = path.join(HOME, 'Downloads');
const onWindows = { skip: process.platform !== 'win32' };

function createGate(realPath: (file: string) => string = (file) => file) {
  let saved: string | null = null;
  const gate = createAssistantGate({
    workspace: WORKSPACE,
    memoryDirectory: path.join(WORKSPACE, 'memory'),
    isFile: (file) => path.extname(file) !== '',
    realPath,
    store: { get: () => saved, set: (value) => { saved = value; } },
    now: () => 7,
  });
  const turn = gate.startTurn({ automatic: false });
  const decide = (tool: string, input: unknown = {}, cwd?: string) => turn.checkTool(tool, input, cwd).decision;
  return { gate, turn, check: turn.checkTool, decide, level: (tool: string, input: unknown = {}, cwd?: string) => levelOf(turn.checkTool(tool, input, cwd)) };
}

/** 'free', 'ask' (can be remembered) or 'always'. */
function levelOf(verdict: { decision: string; rememberLabel: string | null }): string {
  if (verdict.decision !== 'ask') return verdict.decision === 'allow' ? 'free' : verdict.decision;
  return verdict.rememberLabel === null ? 'always' : 'ask';
}

const chrome = (name: string) => `mcp__claude-in-chrome__${name}`;
const mail = (name: string) => `mcp__flectar-mail__${name}`;
const own = (name: string) => `mcp__assistant__${name}`;

function expectLevel(expected: string, calls: ReadonlyArray<readonly [string, object]>): void {
  const { level } = createGate();
  for (const [tool, input] of calls) {
    assert.equal(level(tool, input), expected, `${tool} ${JSON.stringify(input)}`);
  }
}

test('looking around is free', () => {
  expectLevel('free', [
    ['Read', { file_path: path.join(HOME, 'notes.txt') }],
    ['Read', { file_path: 'docs/a.md' }],
    ['Read', { file_path: path.join(HOME, '.claude', 'projects', 'x', 'tool-results', 'a.txt') }],
    ['Glob', { pattern: '**/*.exe', path: DOWNLOADS }],
    ['Grep', { pattern: 'x', path: DOWNLOADS }],
    ['Grep', { pattern: 'x', path: path.join(DOWNLOADS, 'a.txt'), output_mode: 'content' }],
    ['WebSearch', { query: 'thời tiết' }],
    ['Agent', { prompt: 'x', subagent_type: 'Explore' }],
    [own('get_board'), {}],
    [own('read_session'), { sessionId: 's1' }],
    [mail('search_messages'), { query: 'x' }],
    [mail('read_message'), { id: 1 }],
    ['PowerShell', { command: 'Get-ChildItem C:\\Users\\me\\Downloads -Recurse | Measure-Object -Property Length -Sum' }],
    ['PowerShell', { command: 'dir "D:\\My Files"' }],
    ['Bash', { command: 'ls -la "/c/My Files"' }],
  ]);
});

test('some actions may be remembered', () => {
  expectLevel('ask', [
    ['Bash', { command: 'npm run build' }],
    ['PowerShell', { command: 'git status --short' }],
    ['Write', { file_path: path.join(DOWNLOADS, 'a.txt'), content: 'x' }],
    ['Edit', { file_path: 'docs/a.md' }],
    ['WebFetch', { url: 'https://example.com/a' }],
    [mail('create_draft'), { to: 'a@b.c' }],
    [mail('label_messages'), { ids: [1] }],
    [own('trash_files'), { paths: [path.join(DOWNLOADS, 'a.exe'), path.join(DOWNLOADS, 'b.exe')] }],
  ]);
});

test('a question to the user is left to Claude Code, which asks it', () => {
  expectLevel('default', [['AskUserQuestion', {}], ['ExitPlanMode', {}]]);
});

test('every command that is not routine is asked every time', () => {
  expectLevel('always', [
    'rm -rf build', 'git push origin main', 'npm run deploy', 'npm test -- --watch', 'npm test && rm a', 'curl -X POST https://a.b -d @f',
    'gh pr create', 'gh pr merge 5', 'npx vercel --prod', 'find . -delete', 'robocopy a b /MIR', 'git branch -D x', 'git checkout -- .',
    'scp a b:c', '[IO.File]::Delete("a")', 'cat .env', 'cat .en*', 'printenv', 'python tidy.py', 'Remove-Item a.txt', 'git status > a', '',
  ].flatMap((command) => [['Bash', { command }], ['PowerShell', { command }]] as const));
  expectLevel('always', [['Monitor', { command: 'npm test' }]]);
});

test('other things that act, send or are unknown are asked every time', () => {
  expectLevel('always', [
    ['Write', { file_path: path.join(HOME, '.claude', 'settings.json') }],
    ['Write', { file_path: 'CLAUDE.md' }],
    ['Write', { file_path: path.join(HOME, 'p', 'package.json') }],
    ['Write', { file_path: 'run.ps1' }],
    ['Write', { file_path: path.join(HOME, 'p', '.git', 'hooks', 'a.md') }],
    ['Write', { file_path: path.join(HOME, 'p', '.claude', 'plugins', 'a.md') }],
    ['Write', {}],
    ['NotebookEdit', { notebook_path: 'a.ipynb' }],
    ['Agent', { prompt: 'x', isolation: 'remote' }],
    ['Agent', { prompt: 'x', isolation: 'worktree' }],
    ['CronCreate', {}],
    ['mcp__something__list_things', {}],
    ['mcp__claude_ai_Gmail__send_message', {}],
    [mail('send_draft'), { id: 1 }],
    [mail('move_messages'), {}],
    [mail('create_draft'), { to: 'a@b.c', attach: ['C:\\p\\a.txt'] }],
    [mail('create_rule'), {}],
    [mail('constructor'), {}],
    [own('send_to_session'), { sessionId: 's1', message: 'x' }],
    [own('trash_files'), { paths: [] }],
    [own('trash_files'), { paths: [path.join(DOWNLOADS, 'a.txt'), path.join(HOME, 'b.txt')] }],
    [own('trash_files'), { paths: [path.join(HOME, 'project')] }],
    [chrome('javascript_tool'), { text: '1' }],
    [chrome('file_upload'), {}],
    ['WebFetch', { url: 'file:///etc/passwd' }],
  ]);
});

test('files that hold a sign-in are asked, by whatever name they are found', () => {
  const secrets = [
    ['p', '.env'], ['p', '.env.local'], ['p', 'prod.env'], ['.claude.json'], ['.claude', '.credentials.json'], ['.claude', 'settings.json'],
    ['.ssh', 'config'], ['.cloudcli', 'auth.db'], ['.codex', 'auth.json'], ['.local', 'share', 'opencode', 'auth.json'], ['.docker', 'config.json'],
    ['.config', 'gh', 'hosts.yml'], ['AppData', 'Roaming', 'gcloud', 'x.json'], ['p', 'client_secret_1.json'], ['p', 'server.pem'], ['p', 'id_ed25519'],
    ['.claude', 'plugins', '.env'], ['p', 'secrets', 'db.txt'], ['p', 'service-account.json'], ['p', 'prod.env.local'], ['p', 'env.production'],
    ['p', 'terraform.tfvars'], ['p', 'appsettings.Production.json'],
  ].map((parts) => path.join(HOME, ...parts));
  expectLevel('always', secrets.flatMap((file) => [
    ['Read', { file_path: file }], ['Grep', { pattern: 'x', path: file, output_mode: 'content' }], ['Write', { file_path: file }],
  ] as const));
});

test('a search never prints lines from files nobody named', () => {
  expectLevel('always', [
    ['Grep', { pattern: 'KEY', output_mode: 'content' }],
    ['Grep', { pattern: '.', path: path.join(HOME, 'p'), glob: '.e*', output_mode: 'content' }],
    ['Grep', { pattern: 'accessToken', path: path.join(HOME, '.claude'), output_mode: 'content' }],
    ['Glob', { pattern: '//server/share/**' }],
    ['Glob', { pattern: '../../**' }],
  ]);
});

test('Windows spellings of a path do not get past the gate', onWindows, () => {
  expectLevel('always', [
    'C:\\p\\a.md::$DATA', 'C:\\p\\.credentials.json ', 'C:\\p\\a.txt.', 'C:\\p\\ENV~1', '\\\\evil\\share\\a.txt', '//evil/share/a.txt',
    '\\\\?\\C:\\p\\.env', '/p/a.txt', 'C:a.txt', '~/a.txt', 'memory/a.md:evil.md', 'C:\\p\\ \\a.txt',
  ].flatMap((file) => [['Read', { file_path: file }], ['Write', { file_path: file }], [own('trash_files'), { paths: [file] }]] as const));
  assert.equal(resolveToolPath('D:/proj/../a b/x.txt', WORKSPACE), 'D:\\a b\\x.txt');
  assert.equal(resolveToolPath('D:\\proj\\ ', WORKSPACE), null);
  assert.equal(resolveToolPath('D:\\proj\\...', WORKSPACE), null);
});

test('a listing command is free only when it can do nothing else', () => {
  const { level } = createGate();
  for (const command of [
    'ls; npm test', 'ls && npm test', 'ls > out.txt', 'ls $(whoami)', 'ls `whoami`', 'ls\nnpm test', 'ls | xargs touch',
    'Get-ChildItem | ForEach-Object { $_ }', 'Get-ChildItem Env:', 'gci Env":"', 'gci "Env":\\PATH', 'gci -Path:Env:', 'gci \u201cEnv\u201d:',
    'dir \\\\evil\\share', 'ls //evil/share', 'ls "/"/evil/share', 'ls \\/\\/evil/share', 'lsof', 'dir %TEMP%', 'Get-Item HKLM:\\Software',
    'gci Microsoft.PowerShell.Core\\Environment::',
  ]) {
    assert.equal(level('Bash', { command }), 'always', command);
    assert.equal(level('PowerShell', { command }), 'always', command);
  }
});

test('its own notes are free to write, everything around them is not', () => {
  const { level } = createGate();
  assert.equal(level('Write', { file_path: path.join(WORKSPACE, 'memory', 'MEMORY.md') }), 'free');
  assert.equal(level('Edit', { file_path: 'memory/thói quen.md' }), 'free');
  for (const file of ['memory/run.ps1', 'memory/.claude/agents/x.md', 'memory/CLAUDE.md', 'memory/../CLAUDE.md']) {
    assert.equal(level('Write', { file_path: file }), 'always', file);
  }
  assert.equal(level('Write', { file_path: 'memory/../other.md' }), 'ask');
});

test('a remembered answer covers what its label says and nothing beside it', () => {
  const { check, decide } = createGate();
  const verdict = check('Write', { file_path: path.join(DOWNLOADS, 'a.txt') });
  assert.match(verdict.rememberLabel!, /\.txt.*Downloads/);
  verdict.accept(true);
  assert.equal(decide('Edit', { file_path: path.join(DOWNLOADS, 'b.txt') }), 'allow');
  assert.equal(decide('Write', { file_path: path.join(DOWNLOADS, 'b.md') }), 'ask');
  assert.equal(decide('Write', { file_path: path.join(DOWNLOADS, 'sub', 'a.txt') }), 'ask');
  assert.equal(decide(own('trash_files'), { paths: [path.join(DOWNLOADS, 'a.txt')] }), 'ask');

  check(own('trash_files'), { paths: [path.join(DOWNLOADS, 'a.txt')] }).accept(true);
  assert.equal(decide(own('trash_files'), { paths: [path.join(DOWNLOADS, 'b.exe')] }), 'allow');
  assert.equal(decide(own('trash_files'), { paths: [path.join(DOWNLOADS, 'project')] }), 'ask');
  assert.equal(decide(own('trash_files'), { paths: [path.join(DOWNLOADS, '.env')] }), 'ask');

  check('Bash', { command: 'npm test' }, '/p1').accept(true);
  assert.equal(decide('Bash', { command: 'npm test' }, '/p1'), 'allow');
  assert.equal(decide('Bash', { command: 'npm test' }, '/p2'), 'ask');
  assert.equal(decide('Bash', { command: 'npm run build' }, '/p1'), 'ask');

  check('WebFetch', { url: 'http://localhost:3000/a' }).accept(true);
  assert.equal(decide('WebFetch', { url: 'http://localhost:3000/b' }), 'allow');
  assert.equal(decide('WebFetch', { url: 'http://localhost:9999/delete' }), 'ask');
});

test('allowing once is not remembering, and a remembered answer can be taken back', () => {
  const { gate, check, decide } = createGate();
  check('Bash', { command: 'npm test' }).accept(false);
  assert.equal(decide('Bash', { command: 'npm test' }), 'ask');

  check('Bash', { command: 'npm test' }).accept(true);
  check('Bash', { command: 'npm run build' }).accept(true);
  const [entry] = gate.listRemembered();
  assert.equal(gate.listRemembered().length, 2);
  gate.forget(entry.id);
  assert.equal(decide('Bash', { command: 'npm test' }), 'ask');
  assert.equal(decide('Bash', { command: 'npm run build' }), 'allow');
});

test('what is always asked is never remembered, whatever the client answers', () => {
  const { gate, check, decide } = createGate();
  check('Bash', { command: 'git push' }).accept(true);
  assert.equal(decide('Bash', { command: 'git push' }), 'ask');
  assert.deepEqual(gate.listRemembered(), []);
});

test('a turn nobody typed asks even about what was remembered, and so does what outlives a turn', () => {
  const { gate, turn, check, decide } = createGate();
  check('Bash', { command: 'npm test' }).accept(true);
  check(chrome('navigate'), { url: 'https://a.com' }).accept(false);
  const automatic = gate.startTurn({ automatic: true });
  assert.equal(levelOf(automatic.checkTool('Bash', { command: 'npm test' })), 'always');
  assert.equal(decide('Bash', { command: 'npm test' }), 'allow', 'another turn does not change this one');

  turn.endTurn();
  assert.equal(decide('Bash', { command: 'npm test' }), 'ask');
  assert.equal(decide(chrome('read_page')), 'ask');
  check(chrome('computer'), { action: 'left_click' }).accept(false);
  assert.equal(decide(chrome('computer'), { action: 'left_click' }), 'ask', 'one yes is for one step there');
});

test('a link does not hide where a file really is', () => {
  const link = path.join(HOME, 'Local Settings');
  const { level } = createGate((file) => file.replace(link, path.join(HOME, 'AppData', 'Local')));
  const file = path.join(link, 'Chrome', 'State.txt');
  assert.equal(level('Read', { file_path: file }), 'always');
  assert.equal(level('Glob', { pattern: '*', path: path.join(link, 'Chrome') }), 'always');
  assert.equal(level('Write', { file_path: file }), 'always');
  assert.equal(level(own('trash_files'), { paths: [file] }), 'always');

  const elsewhere = createGate((entry) => entry.replace(DOWNLOADS, path.join(HOME, 'other')));
  assert.equal(elsewhere.level('Read', { file_path: path.join(DOWNLOADS, 'a.txt') }), 'free');
  assert.equal(elsewhere.level('Write', { file_path: path.join(DOWNLOADS, 'a.txt') }), 'always', 'its label would name the wrong folder');
});

test('Chrome is allowed per site and per task, looking apart from acting', () => {
  const { gate, check, decide } = createGate();
  assert.equal(decide(chrome('tabs_context_mcp')), 'allow');
  check(chrome('navigate'), { url: 'https://a.com/x' }).accept(false);
  assert.equal(decide(chrome('navigate'), { url: 'a.com/y' }), 'allow');
  assert.equal(decide(chrome('read_page')), 'allow');
  assert.equal(decide(chrome('computer'), { action: 'screenshot' }), 'allow');
  assert.equal(decide(chrome('computer'), { action: 'left_click' }), 'ask');
  assert.equal(decide(chrome('navigate'), { url: 'https://b.com' }), 'ask');

  check(chrome('computer'), { action: 'left_click' }).accept(false);
  assert.equal(decide(chrome('form_input')), 'allow');
  assert.equal(decide(chrome('navigate'), { url: 'https://b.com' }), 'ask');

  const next = gate.startTurn({ automatic: false });
  assert.equal(next.checkTool(chrome('navigate'), { url: 'https://a.com' }).decision, 'ask');
  assert.equal(next.checkTool(chrome('computer'), { action: 'left_click' }).decision, 'ask');
});

test('a Chrome batch is as strict as its strictest step', () => {
  const { check, level, decide } = createGate();
  const batch = (...actions: unknown[]) => ({ actions });
  check(chrome('navigate'), { url: 'https://a.com' }).accept(false);
  assert.equal(decide(chrome('browser_batch'), batch({ name: 'read_page', input: {} })), 'allow');
  assert.equal(decide(chrome('browser_batch'), batch({ name: 'read_page', input: {} }, { name: 'computer', input: { action: 'type' } })), 'ask');
  assert.equal(level(chrome('browser_batch'), batch({ name: 'javascript_tool', input: {} })), 'always');
  check(chrome('browser_batch'), batch({ name: 'javascript_tool', input: {} }, { name: 'computer', input: { action: 'type' } })).accept(false);
  assert.equal(decide(chrome('computer'), { action: 'type' }), 'ask', 'a mixed batch grants nothing further');
  assert.equal(decide(chrome('browser_batch'), {}), 'ask');
});

test('damaged stored answers allow nothing', () => {
  for (const damaged of ['{', '{}', '[null,1,{"key":""}]']) {
    const gate = createAssistantGate({
      workspace: WORKSPACE, memoryDirectory: WORKSPACE, isFile: () => true, realPath: (file) => file, store: { get: () => damaged, set: () => {} }, now: () => 0,
    });
    assert.equal(gate.startTurn({ automatic: false }).checkTool('Bash', { command: 'npm test' }).decision, 'ask');
    assert.deepEqual(gate.listRemembered(), []);
  }
});
