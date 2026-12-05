/**
 * Session rotation for the OpenCode provider (skill add-opencode-rotate).
 *
 * The agent-runner asks its provider, before resuming a stored session, whether to start fresh instead
 * (`maybeRotateContinuation` in poll-loop.ts). The Claude provider rotates a transcript that grew too large or old;
 * OpenCode has no such rule, so a session that is resumed for months (a daily scheduled task) keeps growing, and so
 * does every request: after about seventy runs the prompt is 80-120k tokens, slow to process on a local model, and
 * OpenCode itself needs far more memory.
 *
 * This rule: when the last request of the stored OpenCode session sent at least OPENCODE_ROTATE_PROMPT_TOKENS tokens
 * (default 50,000; 0 turns rotation off), the session is not resumed and the next turn starts a new one, as after
 * `/clear`. The old session stays in OpenCode's database. The size comes from OpenCode's own record of the last
 * reply's tokens (input plus cache reads and writes), read from its database without changing it. Anything it cannot
 * read (no database yet, a schema OpenCode changed) means no rotation, said once in the log.
 */
import { Database } from 'bun:sqlite';
import { existsSync } from 'fs';
import { homedir } from 'os';
import path from 'path';

export const DEFAULT_ROTATE_PROMPT_TOKENS = 50_000;
/** How many of the session's newest messages are looked at for the last reply that counted its tokens. */
const SCAN_LIMIT = 200;

function log(message: string): void {
  console.error(`[opencode-rotate] ${message}`);
}

/** The threshold in tokens; 0 is off. A value that is not a whole number keeps the default (and says so). */
export function rotateThreshold(environment: NodeJS.ProcessEnv = process.env): number {
  const raw = environment.OPENCODE_ROTATE_PROMPT_TOKENS;
  if (raw === undefined || raw.trim() === '') return DEFAULT_ROTATE_PROMPT_TOKENS;
  const value = Number(raw.trim());
  if (!Number.isInteger(value) || value < 0) {
    log(`Ignoring OPENCODE_ROTATE_PROMPT_TOKENS=${JSON.stringify(raw)}: not a whole number of tokens`);
    return DEFAULT_ROTATE_PROMPT_TOKENS;
  }
  return value;
}

/** OpenCode's database: XDG_DATA_HOME/opencode/opencode.db (NanoClaw pins XDG_DATA_HOME per session). */
export function openCodeDatabasePath(environment: NodeJS.ProcessEnv = process.env): string {
  const dataHome = environment.XDG_DATA_HOME || path.join(homedir(), '.local', 'share');
  return path.join(dataHome, 'opencode', 'opencode.db');
}

type Tokens = { input?: unknown; cache?: { read?: unknown; write?: unknown } };
const count = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0);

/** Tokens the last request of a session sent, from its newest assistant message that recorded any; null if none. */
export function lastPromptTokens(databasePath: string, sessionId: string): number | null {
  const db = new Database(databasePath, { readonly: true });
  try {
    const rows = db
      .query('SELECT data FROM message WHERE session_id = ? ORDER BY time_created DESC LIMIT ?')
      .all(sessionId, SCAN_LIMIT) as Array<{ data: string }>;
    for (const { data } of rows) {
      let message: { role?: unknown; tokens?: Tokens };
      try {
        message = JSON.parse(data);
      } catch {
        continue;
      }
      if (message.role !== 'assistant' || !message.tokens) continue;
      const tokens = message.tokens;
      const total = count(tokens.input) + count(tokens.cache?.read) + count(tokens.cache?.write);
      // A turn that failed before the model answered records zeros: look further back.
      if (total > 0) return total;
    }
    return null;
  } finally {
    db.close();
  }
}

/** The reason to start a new session instead of resuming `continuation`, or null to resume it. */
export function rotateOpenCodeContinuation(
  continuation: string,
  environment: NodeJS.ProcessEnv = process.env,
): string | null {
  const threshold = rotateThreshold(environment);
  if (threshold === 0) return null;
  const databasePath = openCodeDatabasePath(environment);
  if (!existsSync(databasePath)) return null;
  let tokens: number | null;
  try {
    tokens = lastPromptTokens(databasePath, continuation);
  } catch (error) {
    log(`Could not read the session size, so it is resumed: ${error instanceof Error ? error.message : String(error)}`);
    return null;
  }
  if (tokens === null || tokens < threshold) return null;
  return `its last request sent ${tokens} tokens (rotation at ${threshold}, OPENCODE_ROTATE_PROMPT_TOKENS)`;
}
