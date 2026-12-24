import fsp from 'node:fs/promises';

import type { AnyRecord } from '@/shared/types.js';

/**
 * How the latest turn in a Claude transcript ended. `failed`: with an API
 * error. `unfinished`: no reply yet, because the turn is still going, its reply
 * is not written yet, or its process died.
 */
type ClaudeTurnEnding = 'replied' | 'failed' | 'interrupted' | 'unfinished';

/** Transcripts grow to many megabytes, and the ending is almost always in the last few records. */
const TAIL_BYTES = 256 * 1024;

const INTERRUPTED_PREFIX = '[Request interrupted by user';
/** What the CLI notes about its own commands: `/model`, `!ls` and their output. */
const LOCAL_COMMAND_PREFIX = /^<(command-|local-command-|bash-)/;

/** Null for a record that says nothing about how the turn ended. */
function readEnding(line: string): ClaudeTurnEnding | null {
  let record: AnyRecord;
  try {
    record = JSON.parse(line);
  } catch {
    // The last record can be half written, and the first one of a tail cut.
    return null;
  }
  if (record?.isMeta || record?.isSidechain || record?.isCompactSummary) {
    return null;
  }

  if (record?.type === 'assistant') {
    if (record.isApiErrorMessage) return 'failed';
    const stopReason = record.message?.stop_reason;
    return stopReason && stopReason !== 'tool_use' ? 'replied' : 'unfinished';
  }
  if (record?.type === 'user') {
    const content = record.message?.content;
    const text = typeof content === 'string'
      ? content
      : String((Array.isArray(content) ? content : []).find((block: AnyRecord) => block?.type === 'text')?.text ?? '');
    if (text.startsWith(INTERRUPTED_PREFIX)) return 'interrupted';
    return LOCAL_COMMAND_PREFIX.test(text) ? null : 'unfinished';
  }
  return null;
}

/**
 * Used by the Assistant module for sessions that ran in a terminal, where no
 * run result exists. It reads the raw transcript because the chat history
 * leaves interruptions out.
 */
export async function readClaudeTurnEnding(transcriptPath: string): Promise<ClaudeTurnEnding> {
  const file = await fsp.open(transcriptPath, 'r');
  try {
    const { size } = await file.stat();
    for (let length = Math.min(TAIL_BYTES, size); ; length = Math.min(length * 8, size)) {
      const { buffer, bytesRead } = await file.read(Buffer.alloc(length), 0, length, size - length);
      const lines = buffer.toString('utf8', 0, bytesRead).split('\n');
      for (const line of lines.reverse()) {
        const ending = readEnding(line);
        if (ending) return ending;
      }
      if (length === size) return 'unfinished';
    }
  } finally {
    await file.close();
  }
}
