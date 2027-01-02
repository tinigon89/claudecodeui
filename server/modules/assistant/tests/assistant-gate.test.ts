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
  const clock = { now: 7, pauses: 0 };
  const gate = createAssistantGate({
    workspace: WORKSPACE,
    memoryDirectory: path.join(WORKSPACE, 'memory'),
    isFile: (file) => path.extname(file) !== '',
    realPath,
    store: { get: () => saved, set: (value) => { saved = value; } },
    onPause: () => { clock.pauses += 1; },
    now: () => clock.now,
  });
  const turn = gate.startTurn({ automatic: false });
  const decide = (tool: string, input: unknown = {}, cwd?: string) => turn.checkTool(tool, input, cwd).decision;
  return { gate, turn, clock, check: turn.checkTool, decide, level: (tool: string, input: unknown = {}, cwd?: string) => levelOf(turn.checkTool(tool, input, cwd)) };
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
    // The user's own list on their own machine, where what is removed can be brought back.
    ...['get_agenda', 'set_reminder', 'finish_reminder', 'save_note', 'remove_item'].map((name) => [own(name), {}] as [string, object]),
    [own('read_session'), { sessionId: 's1' }],
    [mail('search_messages'), { query: 'x' }],
    [mail('read_message'), { id: 1 }],
    ['PowerShell', { command: 'Get-ChildItem C:\\Users\\me\\Downloads -Recurse | Measure-Object -Property Length -Sum' }],
    ['PowerShell', { command: 'dir "D:\\My Files"' }],
    ['Bash', { command: 'ls -la "/c/My Files"' }],
    ['Bash', { command: 'git -C "H:/Projects/MC3D Player" status --short --branch' }],
    ['Bash', { command: 'git log --oneline -5' }],
  ]);
});

test('some actions may be remembered', () => {
  expectLevel('ask', [
    ['Bash', { command: 'npm run build' }],
    ['PowerShell', { command: 'git diff --stat' }],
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
  verdict.accept('always');
  assert.equal(decide('Edit', { file_path: path.join(DOWNLOADS, 'b.txt') }), 'allow');
  assert.equal(decide('Write', { file_path: path.join(DOWNLOADS, 'b.md') }), 'ask');
  assert.equal(decide('Write', { file_path: path.join(DOWNLOADS, 'sub', 'a.txt') }), 'ask');
  assert.equal(decide(own('trash_files'), { paths: [path.join(DOWNLOADS, 'a.txt')] }), 'ask');

  check(own('trash_files'), { paths: [path.join(DOWNLOADS, 'a.txt')] }).accept('always');
  assert.equal(decide(own('trash_files'), { paths: [path.join(DOWNLOADS, 'b.exe')] }), 'allow');
  assert.equal(decide(own('trash_files'), { paths: [path.join(DOWNLOADS, 'project')] }), 'ask');
  assert.equal(decide(own('trash_files'), { paths: [path.join(DOWNLOADS, '.env')] }), 'ask');

  check('Bash', { command: 'npm test' }, '/p1').accept('always');
  assert.equal(decide('Bash', { command: 'npm test' }, '/p1'), 'allow');
  assert.equal(decide('Bash', { command: 'npm test' }, '/p2'), 'ask');
  assert.equal(decide('Bash', { command: 'npm run build' }, '/p1'), 'ask');

  check('WebFetch', { url: 'http://localhost:3000/a' }).accept('always');
  assert.equal(decide('WebFetch', { url: 'http://localhost:3000/b' }), 'allow');
  assert.equal(decide('WebFetch', { url: 'http://localhost:9999/delete' }), 'ask');
});

test('allowing once is not remembering, and a remembered answer can be taken back', () => {
  const { gate, check } = createGate();
  const decideNextTurn = (command: string) => gate.startTurn({ automatic: false }).checkTool('Bash', { command }).decision;
  check('Bash', { command: 'npm test' }).accept('once');
  assert.equal(decideNextTurn('npm test'), 'ask');

  gate.startTurn({ automatic: false }).checkTool('Bash', { command: 'npm test' }).accept('always');
  check('Bash', { command: 'npm run build' }).accept('always');
  const [entry] = gate.listRemembered();
  assert.equal(gate.listRemembered().length, 2);
  gate.forget(entry.id);
  assert.equal(decideNextTurn('npm test'), 'ask');
  assert.equal(decideNextTurn('npm run build'), 'allow');
});

test('what is always asked is never remembered, whatever the client answers', () => {
  const { gate, check } = createGate();
  check('Bash', { command: 'git push' }).accept('always');
  assert.equal(gate.startTurn({ automatic: false }).checkTool('Bash', { command: 'git push' }).decision, 'ask');
  assert.deepEqual(gate.listRemembered(), []);
});

test('a turn nobody typed asks even about what was remembered, and so does what outlives a turn', () => {
  const { gate, turn, check, decide } = createGate();
  check('Bash', { command: 'npm test' }).accept('always');
  check(chrome('navigate'), { url: 'https://a.com' }).accept('once');
  const automatic = gate.startTurn({ automatic: true });
  assert.equal(levelOf(automatic.checkTool('Bash', { command: 'npm test' })), 'always');
  assert.equal(decide('Bash', { command: 'npm test' }), 'allow', 'another turn does not change this one');

  turn.endTurn();
  assert.equal(decide('Bash', { command: 'npm test' }), 'ask');
  assert.equal(decide(chrome('read_page')), 'ask');
  check(chrome('computer'), { action: 'left_click' }).accept('once');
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
  check(chrome('navigate'), { url: 'https://a.com/x' }).accept('once');
  assert.equal(decide(chrome('navigate'), { url: 'a.com/y' }), 'allow');
  assert.equal(decide(chrome('read_page')), 'allow');
  assert.equal(decide(chrome('computer'), { action: 'screenshot' }), 'allow');
  assert.equal(decide(chrome('computer'), { action: 'left_click' }), 'ask');
  assert.equal(decide(chrome('navigate'), { url: 'https://b.com' }), 'ask');

  check(chrome('computer'), { action: 'left_click' }).accept('once');
  assert.equal(decide(chrome('form_input')), 'allow');
  assert.equal(decide(chrome('navigate'), { url: 'https://b.com' }), 'ask');

  const next = gate.startTurn({ automatic: false });
  assert.equal(next.checkTool(chrome('navigate'), { url: 'https://a.com' }).decision, 'ask');
  assert.equal(next.checkTool(chrome('computer'), { action: 'left_click' }).decision, 'ask');
});

test('a Chrome batch is as strict as its strictest step', () => {
  const { check, level, decide } = createGate();
  const batch = (...actions: unknown[]) => ({ actions });
  check(chrome('navigate'), { url: 'https://a.com' }).accept('once');
  assert.equal(decide(chrome('browser_batch'), batch({ name: 'read_page', input: {} })), 'allow');
  assert.equal(decide(chrome('browser_batch'), batch({ name: 'read_page', input: {} }, { name: 'computer', input: { action: 'type' } })), 'ask');
  assert.equal(level(chrome('browser_batch'), batch({ name: 'javascript_tool', input: {} })), 'always');
  check(chrome('browser_batch'), batch({ name: 'javascript_tool', input: {} }, { name: 'computer', input: { action: 'type' } })).accept('once');
  assert.equal(decide(chrome('computer'), { action: 'type' }), 'ask', 'a mixed batch grants nothing further');
  assert.equal(decide(chrome('browser_batch'), {}), 'ask');
});

test('damaged stored answers allow nothing', () => {
  for (const damaged of ['{', '{}', '[null,1,{"key":""}]']) {
    const gate = createAssistantGate({
      workspace: WORKSPACE, memoryDirectory: WORKSPACE, isFile: () => true, realPath: (file) => file, store: { get: () => damaged, set: () => {} }, onPause: () => {}, now: () => 0,
    });
    assert.equal(gate.startTurn({ automatic: false }).checkTool('Bash', { command: 'npm test' }).decision, 'ask');
    assert.deepEqual(gate.listRemembered(), []);
  }
});

test('for half an hour nothing harmless is asked, whoever started the turn', () => {
  const { gate, check, clock, level } = createGate();
  const calls = [
    ['PowerShell', { command: "Get-PSDrive -PSProvider FileSystem | Select-Object Name, @{n='FreeGB';e={[math]::Round($_.Free/1GB,1)}}" }],
    ['PowerShell', { command: "$o=[IO.EnumerationOptions]::new(); $o.RecurseSubdirectories=$true; foreach($r in 'C:\\Users'){ Get-ChildItem $r -Force -ErrorAction Stop }" }],
    ['PowerShell', { command: 'Get-ChildItem $env:USERPROFILE -File | Sort-Object Length | Format-Table' }],
    ['PowerShell', { command: '$h.GetEnumerator() | ForEach-Object { "$($_.Value) $($_.Key)" }; exit 0' }],
    ['PowerShell', { command: "Get-CimInstance Win32_Process | Where-Object CommandLine -match 'x|EncodedCommand' | ForEach-Object { $_.Name }" }],
    ['Bash', { command: 'python tidy.py && npm install' }],
    ['Bash', { command: 'gh pr view 5' }],
    ['Write', { file_path: path.join(HOME, 'p', 'a.ts') }],
    ['Grep', { pattern: 'x', path: path.join(HOME, 'p'), output_mode: 'content' }],
    [own('trash_files'), { paths: [path.join(HOME, 'project')] }],
    ['CronCreate', {}],
    ['WebFetch', { url: 'https://a.com' }],
    [chrome('navigate'), { url: 'https://a.com' }],
    [chrome('computer'), { action: 'left_click' }],
    ['mcp__context7__query-docs', {}],
  ] as const;
  for (const [tool, input] of calls) {
    assert.notEqual(level(tool, input), 'free', `${tool} ${JSON.stringify(input)}`);
    assert.equal(check(tool, input).canPause, true, `${tool} ${JSON.stringify(input)}`);
  }

  check('Bash', { command: 'python tidy.py' }).accept('pause');
  assert.equal(clock.pauses, 1);
  assert.equal(gate.readPausedUntil(), 7 + 30 * 60_000);
  const automatic = gate.startTurn({ automatic: true });
  for (const [tool, input] of calls) {
    assert.equal(level(tool, input), 'free', `${tool} ${JSON.stringify(input)}`);
    assert.equal(automatic.checkTool(tool, input).decision, 'allow');
  }
  assert.equal(level(own('send_to_session'), { message: 'x' }), 'free');
  assert.equal(automatic.checkTool(own('send_to_session'), { message: 'x' }).decision, 'ask', 'a result does not hand out the next job');

  clock.now += 30 * 60_000;
  assert.equal(gate.readPausedUntil(), null);
  assert.equal(level('Bash', { command: 'python tidy.py --all' }), 'always');
});

test('a pause can be ended early', () => {
  const { gate, decide } = createGate();
  gate.pause();
  assert.equal(decide('Bash', { command: 'python tidy.py' }), 'allow');
  gate.resume();
  assert.equal(decide('Bash', { command: 'python tidy.py' }), 'ask');
});

test('what cannot be taken back, reaches others or opens a secret is asked during a pause too', () => {
  const { gate, check } = createGate();
  gate.pause();
  const commands = [
    'rm -rf build', 'cd a && rm b', 'Remove-Item a.txt', 'Get-ChildItem | Remove-Item', 'del a.txt', '[IO.File]::Delete("a")', 'find . -delete',
    'robocopy a b /MIR', 'format D:', 'Clear-RecycleBin', 'node -e "fs.rmSync(\'a\')"', 'python -c "import shutil; shutil.rmtree(\'a\')"',
    'git push', 'git -C a push origin main', 'git reset --hard', 'git clean -fd', 'git checkout -- .', 'git branch -D x', 'git stash drop',
    'npm publish', 'npm run deploy', 'npx vercel --prod', 'gh pr create', 'gh pr merge 5', 'gh api -X DELETE repos/a', 'docker system prune',
    'curl -X POST https://a.b', 'curl https://a.b -d @f', 'Invoke-RestMethod https://a.b -Method Post', 'scp a b:c', 'Send-MailMessage -To a',
    'Stop-Process -Id 1', 'taskkill /pid 1', 'shutdown /s', 'reg add HKCU\\a', 'iex $x', 'powershell -enc abc', 'schtasks /create',
    'cat .env', 'cat server.key', 'cat ~/.ssh/config', 'type prod.env', 'cat ~/.codex/auth.json', 'printenv', 'gci env:', 'echo $API_KEY', '',
  ];
  const calls: Array<[string, object]> = [
    ...commands.flatMap((command): Array<[string, object]> => [['Bash', { command }], ['PowerShell', { command }], ['Monitor', { command }]]),
    ['Read', { file_path: path.join(HOME, '.env') }],
    ['Grep', { pattern: 'x', path: path.join(HOME, '.claude'), output_mode: 'content' }],
    ['Glob', { pattern: '//server/share/**' }],
    ['Write', { file_path: path.join(HOME, '.claude', 'settings.json') }],
    ['Write', { file_path: 'CLAUDE.md' }],
    [own('trash_files'), { paths: [path.join(HOME, 'p', '.git')] }],
    [mail('send_draft'), {}],
    [mail('move_messages'), {}],
    ['mcp__claude_ai_Gmail__send_message', {}],
    ['mcp__claude-artifacts__delete_artifact', {}],
    ['SendMessage', {}],
    [chrome('javascript_tool'), {}],
    [chrome('file_upload'), {}],
    ['Agent', { isolation: 'remote' }],
  ];
  for (const [tool, input] of calls) {
    const verdict = check(tool, input);
    assert.equal(`${verdict.decision} ${verdict.canPause}`, 'ask false', `${tool} ${JSON.stringify(input)}`);
  }
  check('Bash', { command: 'git push' }).accept('pause');
});

test('the very same call is not asked twice in one turn, however the two are described', () => {
  const { turn, decide, check } = createGate();
  const script = { action: 'javascript_exec', tabId: 1, text: 'next(5)' };
  check('Bash', { command: 'python tidy.py', description: 'Tidy' }, '/p').accept('once');
  check(chrome('javascript_tool'), script).accept('once');

  assert.equal(decide('Bash', { command: 'python tidy.py', description: 'Tidy again' }, '/p'), 'allow');
  assert.equal(decide(chrome('javascript_tool'), script), 'allow');
  assert.equal(decide('Bash', { command: 'python tidy.py' }, '/elsewhere'), 'ask');
  assert.equal(decide('Bash', { command: 'python tidy.py --all' }, '/p'), 'ask');
  assert.equal(decide(chrome('javascript_tool'), { ...script, text: 'next(50)' }), 'ask');

  turn.endTurn();
  assert.equal(decide('Bash', { command: 'python tidy.py' }, '/p'), 'ask');
});

test('sending the same message twice is asked twice', () => {
  const { check, decide } = createGate();
  const message = { sessionId: 's1', message: 'x' };
  check(own('send_to_session'), message).accept('once');
  assert.equal(decide(own('send_to_session'), message), 'ask');
});

test('in the other modes Claude Code decides what is asked, as in any chat', () => {
  const { check } = createGate();
  const decideIn = (mode: string, tool: string, input: object = {}) => check(tool, input, undefined, mode).decision;
  for (const mode of ['auto', 'bypassPermissions', 'plan']) {
    assert.equal(decideIn(mode, 'Bash', { command: 'git push' }), 'default', mode);
    assert.equal(decideIn(mode, own('send_to_session'), { sessionId: 's1' }), 'default', mode);
    // What only looks needs nobody's judgement.
    assert.equal(decideIn(mode, own('get_board')), 'allow', mode);
  }
  assert.equal(decideIn('acceptEdits', 'Write', { file_path: 'a.ts' }), 'default');
  assert.equal(decideIn('acceptEdits', 'Bash', { command: 'python tidy.py' }), 'ask');
  // A plan changes nothing, its own notes included.
  const note = { file_path: path.join(WORKSPACE, 'memory', 'a.md') };
  assert.equal(decideIn('plan', 'Write', note), 'default');
  assert.equal(decideIn('auto', 'Write', note), 'allow');
});

test('no mode lets a result hand out the next job by itself', () => {
  const { gate } = createGate();
  const automatic = gate.startTurn({ automatic: true });
  for (const mode of ['default', 'auto', 'acceptEdits', 'bypassPermissions']) {
    assert.equal(automatic.checkTool(own('send_to_session'), { sessionId: 's1' }, undefined, mode).decision, 'ask', mode);
  }
  assert.equal(automatic.checkTool('Bash', { command: 'python tidy.py' }, undefined, 'auto').decision, 'default');
});
