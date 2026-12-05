import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';

import { SEAMS, apply, plan } from '../.claude/skills/add-opencode-rotate/payload/scripts/opencode-rotate-seams.mjs';

const script = resolve('.claude/skills/add-opencode-rotate/payload/scripts/opencode-rotate-seams.mjs');
const FILE = 'container/agent-runner/src/providers/opencode.ts';
const HOST = 'src/providers/opencode.ts';

/** The lines of upstream's providers/opencode.ts these edits attach to. */
const OPENCODE = `import { registerProvider } from './provider-registry.js';
import { prepareOpenCodeMemory, type OpenCodeMemorySessionHook } from './opencode-memory.js';
import type { AgentProvider } from './types.js';

export class OpenCodeProvider implements AgentProvider {
  readonly supportsNativeSlashCommands = false;

  isSessionInvalid(error: unknown): boolean {
    return false;
  }
}
`;

/** The lines of upstream's host-side src/providers/opencode.ts the third edit attaches to. */
const HOST_OPENCODE = `const PASSTHROUGH_KEYS = [
  'OPENCODE_PROVIDER',
  'OPENCODE_MODEL',
  'OPENCODE_NATIVE_ATTACHMENT_MAX_COUNT',
  'OPENCODE_NATIVE_ATTACHMENT_MAX_BYTES',
] as const;
const AUTH_MODE_KEY = 'OPENCODE_AUTH_MODE';
`;

function install(content = OPENCODE, host = HOST_OPENCODE) {
  const root = mkdtempSync(join(tmpdir(), 'rotate-seams-'));
  for (const [file, text] of [[FILE, content], [HOST, host]]) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  return root;
}
const read = (root, file = FILE) => readFileSync(join(root, file), 'utf8');

test('applies every edit once, and again changes nothing', () => {
  const root = install();
  try {
    assert.deepEqual(apply(root).sort(), [FILE, HOST].sort());
    const once = read(root);
    for (const edit of SEAMS[0].edits) assert.equal(once.split(edit.marker).length - 1, 1, edit.name);
    assert.match(read(root, HOST), /'OPENCODE_NATIVE_ATTACHMENT_MAX_BYTES',\n {2}'OPENCODE_ROTATE_PROMPT_TOKENS',\n\] as const;/);
    assert.match(
      once,
      /\n {2}maybeRotateContinuation\(continuation: string, _cwd: string\): string \| null \{\n {4}return rotateOpenCodeContinuation\(continuation\);\n {2}\}\n\n {2}isSessionInvalid\(error: unknown\): boolean \{\n/,
    );
    assert.match(once, /opencode-memory\.js';\nimport \{ rotateOpenCodeContinuation \} from '\.\.\/opencode-rotate\.js';\n/);
    const host = read(root, HOST);
    assert.deepEqual(apply(root), []);
    assert.equal(read(root), once);
    assert.equal(read(root, HOST), host);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('without the OpenCode provider there is nothing to do', () => {
  const root = mkdtempSync(join(tmpdir(), 'rotate-seams-'));
  try {
    assert.deepEqual(plan(root).problems, []);
    assert.deepEqual(apply(root), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a moved anchor in either file writes nothing and exits 2', () => {
  const root = install(OPENCODE, HOST_OPENCODE.replace('const AUTH_MODE_KEY', 'const AUTH_KEY'));
  try {
    const before = [read(root), read(root, HOST)];
    const result = spawnSync(process.execPath, [script], { cwd: root, encoding: 'utf8' });
    assert.equal(result.status, 2);
    assert.match(result.stderr, /NOTHING WAS CHANGED/);
    assert.match(result.stderr, /OPENCODE_ROTATE_PROMPT_TOKENS/);
    assert.deepEqual([read(root), read(root, HOST)], before);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a moved anchor writes nothing and exits 2', () => {
  const root = install(OPENCODE.replace('isSessionInvalid(error: unknown)', 'isSessionInvalid(err: unknown)'));
  try {
    const before = read(root);
    const result = spawnSync(process.execPath, [script], { cwd: root, encoding: 'utf8' });
    assert.equal(result.status, 2);
    assert.match(result.stderr, /NOTHING WAS CHANGED/);
    assert.match(result.stderr, /maybeRotateContinuation/);
    assert.equal(read(root), before);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the command line: --check fails before, passes after', () => {
  const root = install();
  try {
    const run = (...args) => spawnSync(process.execPath, [script, ...args], { cwd: root, encoding: 'utf8' });
    assert.equal(run('--check').status, 1);
    assert.equal(run().status, 0);
    assert.equal(run('--check').status, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
