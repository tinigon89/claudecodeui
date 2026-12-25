import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';

import type { AnyRecord, AssistantRemembered, AssistantRun, AssistantToolVerdict } from '@/shared/types.js';

/** What one tool call comes to. `remember` is null for what must be asked every time. */
type Classified =
  | { decision: 'allow' | 'default' }
  | { decision: 'ask'; remember: { key: string; label: string } | null; grants?: string[] };

const FREE: Classified = { decision: 'allow' };
const ALWAYS_ASK: Classified = { decision: 'ask', remember: null };

/** The assistant's own tools, as the CLI names them. */
const ASSISTANT_TOOL_PREFIX = 'mcp__assistant__';
const MAIL_PREFIX = 'mcp__flectar-mail__';
const CHROME_PREFIX = 'mcp__claude-in-chrome__';

/** They only look, or only organise the conversation itself. */
const FREE_TOOLS = new Set([
  'WebSearch', 'ToolSearch', 'Skill', 'TodoWrite', 'TodoRead', 'EnterPlanMode',
  'TaskCreate', 'TaskGet', 'TaskList', 'TaskUpdate', 'TaskOutput', 'TaskStop', 'BashOutput', 'KillShell',
  'ListMcpResourcesTool',
]);
/** These put their own question to the user, which already is the approval. */
const INTERACTIVE_TOOLS = new Set(['AskUserQuestion', 'ExitPlanMode']);
const FREE_ASSISTANT_TOOLS = new Set(['get_board', 'list_projects', 'list_sessions', 'read_session']);
const FREE_MAIL_TOOL = /^(list|read|search)_/;
/** Changes that send nothing and are undone with one click. */
const REMEMBERED_MAIL_TOOLS: Record<string, string> = {
  create_draft: 'Soạn thư nháp mới (không gửi)',
  label_messages: 'Gắn hoặc bỏ nhãn thư',
  mark_messages: 'Đánh dấu thư đã đọc, chưa đọc hoặc gắn sao',
};

const FREE_CHROME_TOOLS = new Set(['tabs_context_mcp', 'tabs_create_mcp', 'tabs_close_mcp', 'list_connected_browsers', 'resize_window']);
const CHROME_VIEW_TOOLS = new Set(['read_page', 'find', 'get_page_text', 'read_console_messages', 'read_network_requests']);
const CHROME_VIEW_ACTIONS = new Set(['screenshot', 'wait', 'scroll', 'scroll_to', 'zoom', 'hover']);
const VIEW_GRANT = 'chrome:view';
const OPERATE_GRANT = 'chrome:operate';

/** Hidden folders hold sign-ins and settings; these few hold neither. */
const OPEN_HIDDEN_FOLDERS = /[\\/]\.(claude[\\/](plugins|skills|projects)|github|vscode|agents)(?=[\\/])/gi;
const HIDDEN_ENTRY = /[\\/]\./;
/** Where programs, browsers included, keep their data. */
const APP_DATA = /[\\/]AppData[\\/](?!Local[\\/]Temp[\\/])/i;
const SECRET_NAME = /(secret|credential|passw|token|api[-_]?key|private[-_]?key|service[-_]?account|adminsdk)|^(auth\.(json|db.*)|id_(rsa|dsa|ecdsa|ed25519).*|_netrc|kubeconfig|env\..*|wp-config.*|appsettings.*)$|\.(env(\..*)?|pem|key|pfx|p12|ppk|kdbx|jks|keystore|ovpn|tfstate.*|tfvars.*)$/i;
const SECRET_FOLDER = /[\\/][^\\/]*(secret|credential)[^\\/]*[\\/]/i;
/** Files that tell Claude what to do. */
const INSTRUCTION_NAME = /^(CLAUDE(\.local)?|AGENTS|GEMINI|SKILL)\.md$/i;
/** Writing more of these starts nothing. A script or a project file could be run by a command that was remembered. */
const DOCUMENT_EXTENSION = /^\.(md|txt|csv|tsv|srt|vtt|log|html|svg|png|jpe?g|webp|gif|pdf|docx|xlsx|pptx)$/i;

/** Anything that can start another command, write a file, or have a value or a name filled in. */
const SHELL_SYNTAX = /[;&<>`$(){}@\r\n%!^]/;
/** Only these, alone or piped into each other, run without asking. */
const LISTING_COMMAND = /^(ls|dir|pwd|gci|get-childitem|get-item|get-location|test-path|measure-object|select-object|sort-object|format-table|format-list)(\s|$)/i;
/**
 * The only commands that may be remembered. A list of what is dangerous would
 * always miss something, so whatever is not here is asked each time.
 */
const ROUTINE_COMMANDS = [
  /^(npm|pnpm|yarn)( run)? (test|build|lint|typecheck|check)$/,
  /^npx (tsc --noEmit|vitest run)$/,
  /^git (status( -s| --short)?|log( --oneline)?( -\d+)?|diff( --stat)?|fetch|pull|branch|remote -v)$/,
  /^gh (pr|issue|run) (list|status|view( \d+)?)$/,
  /^(cargo|dotnet|go) (test|build|check|clippy|vet)$/,
  /^flutter (test|analyze|doctor|build (apk|windows|web)( --(debug|release))?)$/,
  /^(pytest|docker ps|docker compose ps|adb devices)$/,
];

const isRecord = (value: unknown): value is AnyRecord => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown): string => (typeof value === 'string' ? value : '');
const isWindows = process.platform === 'win32';

/**
 * Used by the gate and by the Assistant module's recycle bin tool: the one file
 * a path means, or null when Windows could read it as another. Windows drops
 * dots and spaces at the end of a name, opens hidden streams after a colon,
 * knows files by short names, and signs in to whatever machine `\\host` names.
 */
export function resolveToolPath(value: string, base: string): string | null {
  // eslint-disable-next-line no-control-regex -- a control character is never part of an honest path
  if (!value || /[\x00-\x1f]/.test(value) || /^[\\/]{2}/.test(value) || value.startsWith('~')) {
    return null;
  }
  if (isWindows) {
    const hasDrive = /^[a-z]:[\\/]/i.test(value);
    const names = (hasDrive ? value.slice(3) : value).split(/[\\/]/);
    if ((!hasDrive && /^[\\/]/.test(value))
      || names.some((name) => name.includes(':') || /~\d/.test(name) || (/[ .]$/.test(name) && name !== '.' && name !== '..'))) {
      return null;
    }
  }
  return path.resolve(base, value);
}

/** Lists files and nothing more: no other command, no environment or registry drive, no network path. */
function isListingCommand(command: string): boolean {
  // Shells drop quotes before they read a path, so they must not hide one here.
  const bare = command.replace(/["'\u2018-\u201f]/g, '');
  const withoutDrives = bare.replace(/(^|[\s=,])[a-z]:(?=[\\/\s]|$)/gi, '$1');
  return !SHELL_SYNTAX.test(bare)
    && !withoutDrives.includes(':')
    && !/(^|[\s=,])[\\/]{2}|[\s=,]\\[\\/]/.test(bare)
    && bare.split('|').every((part) => LISTING_COMMAND.test(part.trim()));
}

/** The site a page address belongs to, with its port; null for anything that is not a web page. */
function readSite(address: unknown): string | null {
  const value = text(address).trim();
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? value : `https://${value}`);
    return /^https?:$/.test(url.protocol) && url.host ? url.host.toLowerCase() : null;
  } catch {
    return null;
  }
}

/**
 * Used by the Assistant module: decides, before any allow rule of the user's
 * own Claude settings, whether a tool call of the assistant's session may run
 * or has to be asked. Anything it does not know is asked.
 */
export function createAssistantGate(deps: {
  /** The folder the assistant works in; relative paths start here. */
  workspace: string;
  /** Its notes: Markdown files here are its own to write. */
  memoryDirectory: string;
  isFile(file: string): boolean;
  /** Where links on the way lead; for a file still to be made, where it will be. */
  realPath(file: string): string;
  store: { get(): string | null; set(value: string): void };
  now(): number;
}) {
  const readRemembered = (): Array<AssistantRemembered & { key: string }> => {
    try {
      const entries: unknown = JSON.parse(deps.store.get() ?? '[]');
      return Array.isArray(entries) ? entries.filter((entry) => isRecord(entry) && text(entry.key) && text(entry.id)) as never : [];
    } catch {
      return [];
    }
  };

  const samePath = (value: string) => (isWindows ? value.toLowerCase() : value);
  const resolvePath = (value: unknown, cwd?: string) => resolveToolPath(text(value), cwd || deps.workspace);

  const isSecretName = (file: string): boolean => HIDDEN_ENTRY.test(file.replace(OPEN_HIDDEN_FOLDERS, ''))
    || APP_DATA.test(file) || SECRET_FOLDER.test(file) || SECRET_NAME.test(path.basename(file));
  /** Judged by where it leads as well: Windows itself keeps links into AppData under innocent names. */
  const isSecret = (file: string): boolean => isSecretName(file) || isSecretName(deps.realPath(file));
  const isBehindLink = (file: string): boolean => samePath(deps.realPath(file)) !== samePath(file);
  /** Nothing in a hidden folder is written unasked, be it a git hook, an agent or a setting. */
  const isProtected = (file: string): boolean => isBehindLink(file) || HIDDEN_ENTRY.test(file) || isSecret(file) || INSTRUCTION_NAME.test(path.basename(file));

  const isOwnNote = (file: string): boolean => {
    const relative = path.relative(samePath(deps.realPath(deps.memoryDirectory)), samePath(deps.realPath(file)));
    return !relative.startsWith('..') && !path.isAbsolute(relative) && /\.md$/i.test(relative)
      && !HIDDEN_ENTRY.test(`/${relative}`) && !INSTRUCTION_NAME.test(path.basename(relative));
  };

  const classifyRead = (value: unknown, cwd?: string): Classified => {
    const file = resolvePath(value, cwd);
    return file && !isSecret(file) ? FREE : ALWAYS_ASK;
  };

  const classifySearch = (toolName: string, input: AnyRecord, cwd?: string): Classified => {
    if (toolName === 'Glob' && /^[\\/~]|:|\.\./.test(text(input.pattern))) {
      return ALWAYS_ASK;
    }
    if (input.path === undefined && input.output_mode !== 'content') {
      return FREE;
    }
    // Printing lines out of a whole folder prints those of any secret in it.
    if (toolName === 'Grep' && input.output_mode === 'content') {
      const file = resolvePath(input.path, cwd);
      return file && deps.isFile(file) ? classifyRead(file) : ALWAYS_ASK;
    }
    return classifyRead(input.path, cwd);
  };

  const classifyWrite = (value: unknown, cwd?: string): Classified => {
    const file = resolvePath(value, cwd);
    if (!file) {
      return ALWAYS_ASK;
    }
    if (isOwnNote(file)) {
      return FREE;
    }
    const extension = path.extname(file).toLowerCase();
    if (isProtected(file) || !DOCUMENT_EXTENSION.test(extension)) {
      return ALWAYS_ASK;
    }
    const folder = path.dirname(file);
    return {
      decision: 'ask',
      remember: { key: `write:${extension}:${samePath(folder)}`, label: `Tạo và sửa file ${extension} nằm ngay trong ${folder}` },
    };
  };

  const classifyShell = (toolName: string, input: AnyRecord, cwd?: string): Classified => {
    const command = text(input.command).trim();
    if (toolName === 'Monitor') {
      return ALWAYS_ASK;
    }
    if (isListingCommand(command)) {
      return FREE;
    }
    if (!ROUTINE_COMMANDS.some((routine) => routine.test(command))) {
      return ALWAYS_ASK;
    }
    const folder = cwd || deps.workspace;
    return { decision: 'ask', remember: { key: `shell:${toolName}:${samePath(folder)}:${command}`, label: `Chạy "${command}" trong ${folder}` } };
  };

  const classifyTrash = (input: AnyRecord): Classified => {
    const files = Array.isArray(input.paths) ? input.paths.map((entry) => resolveToolPath(text(entry), deps.workspace)) : [];
    const folders = new Set(files.map((file) => (file ? path.dirname(file) : '')));
    // A folder takes everything in it along, so only single files are ever remembered.
    if (folders.size !== 1 || files.some((file) => !file || isProtected(file) || !deps.isFile(file))) {
      return ALWAYS_ASK;
    }
    const [folder] = folders;
    return { decision: 'ask', remember: { key: `trash:${samePath(folder)}`, label: `Chuyển file nằm ngay trong ${folder} vào Thùng rác` } };
  };

  const classifyChrome = (name: string, input: AnyRecord, grants: Set<string>): Classified => {
    if (FREE_CHROME_TOOLS.has(name)) {
      return FREE;
    }
    if (name === 'browser_batch') {
      const actions = Array.isArray(input.actions) ? input.actions : [];
      const steps = actions.map((action: unknown) => (isRecord(action) && text(action.name)
        ? classifyChrome(text(action.name).replace(CHROME_PREFIX, ''), isRecord(action.input) ? action.input : {}, grants)
        : ALWAYS_ASK));
      const asked = steps.flatMap((step) => (step.decision === 'ask' ? [step] : []));
      if (steps.length === 0 || asked.some((step) => !step.grants)) {
        return ALWAYS_ASK;
      }
      return asked.length === 0 ? FREE : { decision: 'ask', remember: null, grants: asked.flatMap((step) => step.grants!) };
    }

    let needed: string[] | null = null;
    if (name === 'navigate') {
      const site = readSite(input.url);
      if (/^(back|forward)$/i.test(text(input.url).trim())) {
        needed = [VIEW_GRANT];
      } else if (site) {
        needed = [`chrome:site:${site}`, VIEW_GRANT];
      }
    } else if (CHROME_VIEW_TOOLS.has(name) || (name === 'computer' && CHROME_VIEW_ACTIONS.has(text(input.action)))) {
      needed = [VIEW_GRANT];
    } else if (name === 'computer' || name === 'form_input') {
      needed = [OPERATE_GRANT, VIEW_GRANT];
    }
    if (!needed) {
      return ALWAYS_ASK;
    }
    return needed.every((grant) => grants.has(grant)) ? FREE : { decision: 'ask', remember: null, grants: needed };
  };

  const classify = (toolName: string, input: AnyRecord, grants: Set<string>, cwd?: string): Classified => {
    if (INTERACTIVE_TOOLS.has(toolName)) {
      return { decision: 'default' };
    }
    if (FREE_TOOLS.has(toolName)) {
      return FREE;
    }
    switch (toolName) {
      case 'Agent':
      case 'Task':
        // Its calls come through this gate too, but only while it runs in this process.
        return input.isolation === undefined ? FREE : ALWAYS_ASK;
      case 'Read':
        return classifyRead(input.file_path, cwd);
      case 'Glob':
      case 'Grep':
        return classifySearch(toolName, input, cwd);
      case 'Write':
      case 'Edit':
      case 'MultiEdit':
        return classifyWrite(input.file_path, cwd);
      case 'NotebookEdit':
        return classifyWrite(input.notebook_path, cwd);
      case 'Bash':
      case 'PowerShell':
      case 'Monitor':
        return classifyShell(toolName, input, cwd);
      case 'WebFetch': {
        const site = readSite(input.url);
        return site ? { decision: 'ask', remember: { key: `web:${site}`, label: `Đọc trang ${site}` } } : ALWAYS_ASK;
      }
    }
    if (toolName.startsWith(ASSISTANT_TOOL_PREFIX)) {
      const name = toolName.slice(ASSISTANT_TOOL_PREFIX.length);
      if (FREE_ASSISTANT_TOOLS.has(name)) return FREE;
      return name === 'trash_files' ? classifyTrash(input) : ALWAYS_ASK;
    }
    if (toolName.startsWith(CHROME_PREFIX)) {
      return classifyChrome(toolName.slice(CHROME_PREFIX.length), input, grants);
    }
    if (toolName.startsWith(MAIL_PREFIX)) {
      const name = toolName.slice(MAIL_PREFIX.length);
      if (FREE_MAIL_TOOL.test(name)) return FREE;
      // An attachment takes a file out of its folder, which the label says nothing about.
      if (Object.hasOwn(REMEMBERED_MAIL_TOOLS, name) && input.attach === undefined) {
        return { decision: 'ask', remember: { key: `mail:${name}`, label: REMEMBERED_MAIL_TOOLS[name] } };
      }
    }
    return ALWAYS_ASK;
  };

  const hashKey = (key: string) => createHash('sha256').update(key).digest('hex');

  return {
    /**
     * The gate for one turn. A turn nobody typed must not act on its own, so
     * there what the user said not to ask about is asked again. Once the turn
     * ends, whatever still runs under it counts as one of those.
     */
    startTurn({ automatic }: { automatic: boolean }): Pick<AssistantRun, 'checkTool' | 'endTurn'> {
      /** What the user allowed in the browser, for this turn only. */
      const grants = new Set<string>();
      let isAutomatic = automatic;
      let isOver = false;

      const checkTool = (toolName: string, input: unknown, cwd?: string): AssistantToolVerdict => {
        const result = classify(toolName, isRecord(input) ? input : {}, grants, cwd);
        if (result.decision !== 'ask') {
          return { decision: result.decision, rememberLabel: null, accept: () => {} };
        }

        const { remember, grants: wanted } = result;
        const key = remember ? hashKey(remember.key) : null;
        if (key && !isAutomatic && readRemembered().some((entry) => entry.key === key)) {
          return { decision: 'allow', rememberLabel: null, accept: () => {} };
        }
        const rememberLabel = remember && !isAutomatic ? remember.label : null;
        return {
          decision: 'ask',
          rememberLabel,
          accept: (isRemembered) => {
            // After the turn, one "yes" is for one step only.
            if (!isOver) {
              wanted?.forEach((grant) => grants.add(grant));
            }
            if (isRemembered && rememberLabel && key) {
              const kept = readRemembered().filter((entry) => entry.key !== key);
              kept.push({ id: randomUUID(), key, label: rememberLabel, createdAt: deps.now() });
              deps.store.set(JSON.stringify(kept));
            }
          },
        };
      };

      return {
        checkTool,
        endTurn() {
          isAutomatic = true;
          isOver = true;
          grants.clear();
        },
      };
    },

    listRemembered: (): AssistantRemembered[] => readRemembered().map(({ id, label, createdAt }) => ({ id, label, createdAt })),

    forget(id: string): void {
      deps.store.set(JSON.stringify(readRemembered().filter((entry) => entry.id !== id)));
    },
  };
}
