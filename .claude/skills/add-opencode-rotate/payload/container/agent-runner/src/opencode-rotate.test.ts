import { Database } from 'bun:sqlite';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';

import {
  DEFAULT_ROTATE_PROMPT_TOKENS,
  lastPromptTokens,
  openCodeDatabasePath,
  rotateOpenCodeContinuation,
  rotateThreshold,
} from './opencode-rotate.js';

let dataHome: string;
let env: NodeJS.ProcessEnv;

/** A database with OpenCode's message table, holding the given messages (oldest first) of session `ses_a`. */
function seed(messages: Array<Record<string, unknown> | string>, session = 'ses_a'): void {
  const file = openCodeDatabasePath(env);
  mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  db.run(
    'CREATE TABLE IF NOT EXISTS message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT)',
  );
  messages.forEach((message, i) => {
    const data = typeof message === 'string' ? message : JSON.stringify(message);
    db.run('INSERT INTO message VALUES (?, ?, ?, ?, ?)', [`msg_${session}_${i}`, session, 1000 + i, 1000 + i, data]);
  });
  db.close();
}

const reply = (input: number, read = 0, write = 0) => ({ role: 'assistant', tokens: { input, output: 50, cache: { read, write } } });

beforeEach(() => {
  dataHome = mkdtempSync(path.join(tmpdir(), 'opencode-rotate-'));
  env = { XDG_DATA_HOME: dataHome };
});
afterEach(() => rmSync(dataHome, { recursive: true, force: true }));

describe('rotateThreshold', () => {
  test('50,000 by default, the variable when it is a whole number, 0 to turn it off', () => {
    expect(rotateThreshold({})).toBe(DEFAULT_ROTATE_PROMPT_TOKENS);
    expect(DEFAULT_ROTATE_PROMPT_TOKENS).toBe(50_000);
    expect(rotateThreshold({ OPENCODE_ROTATE_PROMPT_TOKENS: ' 30000 ' })).toBe(30_000);
    expect(rotateThreshold({ OPENCODE_ROTATE_PROMPT_TOKENS: '0' })).toBe(0);
  });

  test('a value that is not a whole number keeps the default', () => {
    for (const raw of ['', 'abc', '-5', '1.5'])
      expect(rotateThreshold({ OPENCODE_ROTATE_PROMPT_TOKENS: raw })).toBe(DEFAULT_ROTATE_PROMPT_TOKENS);
  });
});

describe('lastPromptTokens', () => {
  test('counts input plus cache reads and writes of the newest reply that recorded tokens', () => {
    seed([reply(10_000), { role: 'user' }, reply(40_000, 15_000, 1_000), { role: 'user' }]);
    expect(lastPromptTokens(openCodeDatabasePath(env), 'ses_a')).toBe(56_000);
  });

  test('skips replies of failed turns (all zeros) and unreadable rows', () => {
    seed([reply(70_000), reply(0), 'not json', { role: 'assistant' }]);
    expect(lastPromptTokens(openCodeDatabasePath(env), 'ses_a')).toBe(70_000);
  });

  test('looks only at the given session, and returns null when nothing recorded tokens', () => {
    seed([reply(90_000)], 'ses_other');
    seed([{ role: 'user' }, reply(0)]);
    expect(lastPromptTokens(openCodeDatabasePath(env), 'ses_a')).toBeNull();
  });
});

describe('rotateOpenCodeContinuation', () => {
  test('rotates at or above the threshold, with the size in the reason', () => {
    seed([reply(50_000)]);
    const reason = rotateOpenCodeContinuation('ses_a', env);
    expect(reason).toContain('50000 tokens');
    expect(reason).toContain('OPENCODE_ROTATE_PROMPT_TOKENS');
  });

  test('resumes below the threshold', () => {
    seed([reply(49_999)]);
    expect(rotateOpenCodeContinuation('ses_a', env)).toBeNull();
  });

  test('follows the variable, and 0 never rotates', () => {
    seed([reply(120_000)]);
    expect(rotateOpenCodeContinuation('ses_a', { ...env, OPENCODE_ROTATE_PROMPT_TOKENS: '0' })).toBeNull();
    expect(rotateOpenCodeContinuation('ses_a', { ...env, OPENCODE_ROTATE_PROMPT_TOKENS: '200000' })).toBeNull();
    expect(rotateOpenCodeContinuation('ses_a', { ...env, OPENCODE_ROTATE_PROMPT_TOKENS: '100000' })).not.toBeNull();
  });

  test('resumes when there is no database yet, or one it cannot read', () => {
    expect(rotateOpenCodeContinuation('ses_a', env)).toBeNull();
    const file = openCodeDatabasePath(env);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, 'this is not a database');
    expect(rotateOpenCodeContinuation('ses_a', env)).toBeNull();
  });

  test('resumes when OpenCode changed its schema', () => {
    const file = openCodeDatabasePath(env);
    mkdirSync(path.dirname(file), { recursive: true });
    const db = new Database(file);
    db.run('CREATE TABLE messages (id TEXT, body TEXT)');
    db.close();
    expect(rotateOpenCodeContinuation('ses_a', env)).toBeNull();
  });
});
