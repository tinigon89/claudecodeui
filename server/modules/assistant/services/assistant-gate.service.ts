import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';

import type { AnyRecord, AssistantRemembered, AssistantToolVerdict } from '@/shared/types.js';

/** What one tool call comes to. `remember` is null for what must be asked every time. */
type Classified =
  | { decision: 'allow' | 'default' }
  | { decision: 'ask'; remember: { key: string; label: string } | null; grants?: string[] };

const FREE: Classified = { decision: 'allow' };
const ALWAYS_ASK: Classified = { decision: 'ask', remember: null };

/** The assistant's own tools, as the CLI names them. */
export const ASSISTANT_TOOL_PREFIX = 'mcp__assistant__';
const MAIL_PREFIX = 'mcp__flectar-mail__';
const CHROME_PREFIX = 'mcp__claude-in-chrome__';
const MAX_LABEL_CHARS = 160;

/** They only look, or only organise the conversation itself. A subagent's own calls come through the gate too. */
const FREE_TOOLS = new Set([
  'WebSearch', 'ToolSearch', 'Skill', 'Agent', 'Task', 'TodoWrite', 'TodoRead', 'EnterPlanMode',
  'TaskCreate', 'TaskGet', 'TaskList', 'TaskUpdate', 'TaskOutput', 'TaskStop', 'BashOutput', 'KillShell',
  'ListMcpResourcesTool',
]);
/** These put their own question to the user, which already is the approval. */
const INTERACTIVE_TOOLS = new Set(['AskUserQuestion', 'ExitPlanMode']);
const FREE_ASSISTANT_TOOLS = new Set(['get_board', 'list_projects', 'list_sessions', 'read_session']);
const FREE_MAIL_TOOL = /^(list|read|search)_/;
const UNREMEMBERED_MAIL_TOOL = /^(send|delete)_|_rule$/;

const FREE_CHROME_TOOLS = new Set(['tabs_context_mcp', 'tabs_create_mcp', 'tabs_close_mcp', 'list_connected_browsers', 'resize_window']);
const CHROME_VIEW_TOOLS = new Set(['read_page', 'find', 'get_page_text', 'read_console_messages', 'read_network_requests']);
const CHROME_VIEW_ACTIONS = new Set(['screenshot', 'wait', 'scroll', 'scroll_to', 'zoom', 'hover']);
const VIEW_GRANT = 'chrome:view';
const OPERATE_GRANT = 'chrome:operate';

/** Files that hold a sign-in or a key, wherever they are. */
const SECRET_PATH = /(^|[\\/])(\.env[^\\/]*|\.claude\.json[^\\/]*|\.credentials\.json|\.git-credentials|\.npmrc|\.netrc|_netrc|\.pypirc|auth\.db[^\\/]*|id_(rsa|dsa|ecdsa|ed25519)[^\\/]*|[^\\/]*\.(pem|key|pfx|p12|ppk|kdbx)|(credentials|secrets?)(\.[^\\/]*)?)$|(^|[\\/])\.(ssh|aws|gnupg|azure|kube)([\\/]|$)/i;
/** Files that decide what Claude, git or this app may do. */
const PROTECTED_PATH = /(^|[\\/])(\.claude|\.git|\.cloudcli|\.codex)([\\/]|$)|(^|[\\/])(CLAUDE(\.local)?\.md|AGENTS\.md|\.mcp\.json)$/i;
/** A network path signs in to that machine; a device path or short name hides which file is meant. */
const OPAQUE_PATH = /^[\\/]{2}|~\d/;

/** Deletes, sends or publishes. Never remembered, even word for word. */
const RISKY_COMMAND = /\b(rm|rmdir|rd|del|erase|ri|unlink|shred|format|diskpart|remove-[a-z]+|clear-[a-z]+|push|deploy|publish|release|send-[a-z]+|reset|clean|kill|taskkill|stop-[a-z]+|shutdown|restart-[a-z]+|reg|set-executionpolicy|iex|invoke-expression)\b/i;
/** Only these, alone or piped into each other, run without asking. */
const LISTING_COMMAND = /^(ls|dir|pwd|gci|get-childitem|get-item|get-location|test-path|measure-object|select-object|sort-object|format-table|format-list)(\s|$)/i;
/** Anything that can start another command, write a file or expand a value. */
const SHELL_SYNTAX = /[;&<>`$(){}@\r\n%!]/;

const isRecord = (value: unknown): value is AnyRecord => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown): string => (typeof value === 'string' ? value : '');
const shorten = (label: string) => (label.length <= MAX_LABEL_CHARS ? label : `${label.slice(0, MAX_LABEL_CHARS - 1)}…`);

/** The same call always gives the same text, whatever order its fields came in. */
function stableJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(stableJson).join(',')}]`;
  }
  if (isRecord(value)) {
    return `{${Object.keys(value).sort().map((name) => `${JSON.stringify(name)}:${stableJson(value[name])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/** Lists files and nothing more: no other command, no environment or registry drive, no network path. */
function isListingCommand(command: string): boolean {
  return !SHELL_SYNTAX.test(command)
    && !/(^|[\s"'=,])[\\/]{2}/.test(command)
    && !/(?<![a-z])[a-z]{2,}:/i.test(command.replace(/https?:/gi, 'xx:'))
    && command.split('|').every((part) => LISTING_COMMAND.test(part.trim()));
}

/** The site a page address belongs to; null for anything that is not a web page. */
function readDomain(address: unknown): string | null {
  const value = text(address).trim();
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? value : `https://${value}`);
    return /^https?:$/.test(url.protocol) && url.hostname ? url.hostname.toLowerCase() : null;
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
  store: { get(): string | null; set(value: string): void };
  now(): number;
}) {
  /** What the user allowed in the browser. Good for one task, so a new turn starts without. */
  const grants = new Set<string>();
  let isAutomatic = false;

  const readRemembered = (): Array<AssistantRemembered & { key: string }> => {
    try {
      const entries: unknown = JSON.parse(deps.store.get() ?? '[]');
      return Array.isArray(entries) ? entries.filter((entry) => isRecord(entry) && text(entry.key) && text(entry.id)) as never : [];
    } catch {
      return [];
    }
  };

  const samePath = (value: string) => (process.platform === 'win32' ? value.toLowerCase() : value);
  const resolvePath = (value: string, cwd?: string) => path.resolve(cwd || deps.workspace, value);

  const isOwnNote = (file: string): boolean => {
    const relative = path.relative(samePath(deps.memoryDirectory), samePath(file));
    return Boolean(relative) && !relative.startsWith('..') && !path.isAbsolute(relative) && /^[^:]+\.md$/i.test(relative);
  };

  const classifyRead = (value: unknown, cwd?: string): Classified => {
    const target = text(value);
    return OPAQUE_PATH.test(target) || SECRET_PATH.test(target) || (target && SECRET_PATH.test(resolvePath(target, cwd))) ? ALWAYS_ASK : FREE;
  };

  const classifyWrite = (value: unknown, cwd?: string): Classified => {
    const target = text(value);
    if (!target || OPAQUE_PATH.test(target)) {
      return ALWAYS_ASK;
    }
    const file = resolvePath(target, cwd);
    if (isOwnNote(file)) {
      return FREE;
    }
    if (SECRET_PATH.test(file) || PROTECTED_PATH.test(file)) {
      return ALWAYS_ASK;
    }
    const folder = path.dirname(file);
    return { decision: 'ask', remember: { key: `write:${samePath(folder)}`, label: `Sửa file trong ${folder}` } };
  };

  const classifyShell = (toolName: string, input: AnyRecord, cwd?: string): Classified => {
    const command = text(input.command).trim();
    if (toolName !== 'Monitor' && isListingCommand(command)) {
      return FREE;
    }
    if (!command || RISKY_COMMAND.test(command) || SECRET_PATH.test(command.replace(/["']/g, '')) || /\.env\b/i.test(command)) {
      return ALWAYS_ASK;
    }
    const folder = cwd || deps.workspace;
    return { decision: 'ask', remember: { key: `shell:${toolName}:${samePath(folder)}:${command}`, label: `Chạy ${command} trong ${folder}` } };
  };

  const classifyTrash = (input: AnyRecord): Classified => {
    const paths = Array.isArray(input.paths) ? input.paths.map(text) : [];
    const folders = new Set(paths.map((entry) => path.dirname(resolvePath(entry))));
    if (paths.length === 0 || folders.size !== 1 || paths.some((entry) => !entry || OPAQUE_PATH.test(entry)
      || SECRET_PATH.test(resolvePath(entry)) || PROTECTED_PATH.test(resolvePath(entry)))) {
      return ALWAYS_ASK;
    }
    const [folder] = folders;
    return { decision: 'ask', remember: { key: `trash:${samePath(folder)}`, label: `Chuyển file trong ${folder} vào Thùng rác` } };
  };

  const classifyChrome = (name: string, input: AnyRecord): Classified => {
    if (FREE_CHROME_TOOLS.has(name)) {
      return FREE;
    }
    if (name === 'browser_batch') {
      const actions = Array.isArray(input.actions) ? input.actions : [];
      const steps = actions.map((action: unknown) => (isRecord(action) && text(action.name)
        ? classifyChrome(text(action.name).replace(CHROME_PREFIX, ''), isRecord(action.input) ? action.input : {})
        : ALWAYS_ASK));
      const asked = steps.flatMap((step) => (step.decision === 'ask' ? [step] : []));
      if (steps.length === 0 || asked.some((step) => !step.grants)) {
        return ALWAYS_ASK;
      }
      return asked.length === 0 ? FREE : { decision: 'ask', remember: null, grants: asked.flatMap((step) => step.grants!) };
    }

    let needed: string[] | null = null;
    if (name === 'navigate') {
      const domain = readDomain(input.url);
      if (/^(back|forward)$/i.test(text(input.url).trim())) {
        needed = [VIEW_GRANT];
      } else if (domain) {
        needed = [`chrome:site:${domain}`, VIEW_GRANT];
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

  const classify = (toolName: string, input: AnyRecord, cwd?: string): Classified => {
    if (INTERACTIVE_TOOLS.has(toolName)) {
      return { decision: 'default' };
    }
    if (FREE_TOOLS.has(toolName)) {
      return FREE;
    }
    switch (toolName) {
      case 'Read':
        return classifyRead(input.file_path, cwd);
      case 'Glob':
        return classifyRead(input.path, cwd);
      case 'Grep':
        return SECRET_PATH.test(text(input.glob)) || /\.env\b/i.test(text(input.glob)) ? ALWAYS_ASK : classifyRead(input.path, cwd);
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
        const domain = readDomain(input.url);
        return domain ? { decision: 'ask', remember: { key: `web:${domain}`, label: `Đọc trang ${domain}` } } : ALWAYS_ASK;
      }
    }
    if (toolName.startsWith(ASSISTANT_TOOL_PREFIX)) {
      const name = toolName.slice(ASSISTANT_TOOL_PREFIX.length);
      if (FREE_ASSISTANT_TOOLS.has(name)) return FREE;
      return name === 'trash_files' ? classifyTrash(input) : ALWAYS_ASK;
    }
    if (toolName.startsWith(CHROME_PREFIX)) {
      return classifyChrome(toolName.slice(CHROME_PREFIX.length), input);
    }
    if (toolName.startsWith(MAIL_PREFIX)) {
      const name = toolName.slice(MAIL_PREFIX.length);
      if (FREE_MAIL_TOOL.test(name)) return FREE;
      if (UNREMEMBERED_MAIL_TOOL.test(name)) return ALWAYS_ASK;
    }
    // Remembered only for exactly this call: what else the tool can do is unknown.
    const content = stableJson(input);
    return { decision: 'ask', remember: { key: `tool:${toolName}:${content}`, label: `${toolName.replace(/^mcp__/, '')} ${content}` } };
  };

  const hashKey = (key: string) => createHash('sha256').update(key).digest('hex');

  return {
    /**
     * Called as each turn starts. A turn nobody typed must not act on its own,
     * so what the user told it to stop asking about is asked again there.
     */
    beginTurn({ automatic }: { automatic: boolean }): void {
      grants.clear();
      isAutomatic = automatic;
    },

    check(toolName: string, input: unknown, cwd?: string): AssistantToolVerdict {
      const result = classify(toolName, isRecord(input) ? input : {}, cwd);
      if (result.decision !== 'ask') {
        return { decision: result.decision, rememberLabel: null, accept: () => {} };
      }

      const { remember, grants: wanted } = result;
      const key = remember ? hashKey(remember.key) : null;
      if (key && !isAutomatic && readRemembered().some((entry) => entry.key === key)) {
        return { decision: 'allow', rememberLabel: null, accept: () => {} };
      }
      return {
        decision: 'ask',
        rememberLabel: remember && !isAutomatic ? shorten(remember.label) : null,
        accept: (isRemembered) => {
          wanted?.forEach((grant) => grants.add(grant));
          if (isRemembered && remember && key && !isAutomatic) {
            const kept = readRemembered().filter((entry) => entry.key !== key);
            kept.push({ id: randomUUID(), key, label: shorten(remember.label), createdAt: deps.now() });
            deps.store.set(JSON.stringify(kept));
          }
        },
      };
    },

    listRemembered: (): AssistantRemembered[] => readRemembered().map(({ id, label, createdAt }) => ({ id, label, createdAt })),

    forget(id: string): void {
      deps.store.set(JSON.stringify(readRemembered().filter((entry) => entry.id !== id)));
    },
  };
}
