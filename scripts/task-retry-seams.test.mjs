import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';

import { SEAMS as VOICE_SEAMS, apply as applyVoice } from '../.claude/skills/add-voice/payload/scripts/voice-core-seams.mjs';
import { SEAMS, apply, plan } from '../.claude/skills/add-task-retry/payload/scripts/task-retry-seams.mjs';

const script = resolve('.claude/skills/add-task-retry/payload/scripts/task-retry-seams.mjs');
const FILE = 'container/agent-runner/src/poll-loop.ts';

/** The lines of upstream's poll-loop.ts these edits (and the voice skill's) attach to. */
const POLL_LOOP = `import { isUploadTraceCommand, uploadTrace } from './upload-trace.js';

export async function runPollLoop(config) {
  while (true) {
    const query = config.provider.query({
      prompt,
      systemContext: config.systemContext,
    });
    publishReplyRoute(routing);
    const abortActiveQuery = () => query.abort();
    try {
      const result = await processQuery(
        query,
        routing,
      );
    } catch (err) {
      log(\`Query error: \${String(err)}\`);
      log(\`Errored batch will be acked completed — \${processingIds.length} message(s), no redelivery\`);
    } finally {
      clearCurrentReplyRoute();
    }

    // Ensure completed even if processQuery ended without a result event
    // (e.g. stream closed unexpectedly).
    markCompleted(processingIds);
    log(\`Completed \${ids.length} message(s)\`);
  }
}

function followUp(query, prompt) {
        query.push(prompt);
}
`;

function install(content = POLL_LOOP) {
  const root = mkdtempSync(join(tmpdir(), 'task-retry-seams-'));
  mkdirSync(dirname(join(root, FILE)), { recursive: true });
  writeFileSync(join(root, FILE), content);
  return root;
}
const read = (root) => readFileSync(join(root, FILE), 'utf8');

test('applies every edit once, and again changes nothing', () => {
  const root = install();
  try {
    assert.deepEqual(apply(root), [FILE]);
    const once = read(root);
    for (const edit of SEAMS[0].edits) assert.equal(once.split(edit.marker).length - 1, 1, edit.name);
    assert.deepEqual(apply(root), []);
    assert.equal(read(root), once);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('only a task turn is held back: a chat turn is still acked completed, as upstream does', () => {
  const root = install();
  try {
    apply(root);
    const text = read(root);
    // The flag is declared before the try, set only for task runs, and checked before markCompleted.
    const declared = text.indexOf('let retryTaskRun = false;');
    const set = text.indexOf('retryTaskRun = true;');
    const stop = text.indexOf("throw new Error('a scheduled task turn errored: stopping so the host retries it');");
    const ack = text.indexOf('markCompleted(processingIds);');
    assert.ok(declared > 0 && declared < text.indexOf('    try {') && set > declared && stop > set && ack > stop);
    assert.match(text, /if \(routing\.taskRun\) \{\n {8}\/\/ task-retry[^\n]*\n {8}retryTaskRun = true;/);
    assert.match(text, /\} else \{\n {8}log\(`Errored batch will be acked completed/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("works together with the voice skill's edits of the same file, in either order", () => {
  const voiceOnly = VOICE_SEAMS.filter((s) => s.file === FILE);
  const both = [() => apply(root), () => applyVoice(root, voiceOnly)];
  let root;
  for (const steps of [both, [...both].reverse()]) {
    root = install();
    try {
      for (const step of steps) step();
      const text = read(root);
      for (const edit of [...SEAMS[0].edits, ...voiceOnly[0].edits]) {
        const markers = [].concat(edit.marker);
        assert.equal(markers.reduce((n, m) => n + text.split(m).length - 1, 0), 1, edit.name);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test('writes nothing when an anchor has moved, and the command line says so', () => {
  const root = install(POLL_LOOP.replace('no redelivery', 'no retry'));
  try {
    assert.equal(plan(root).problems.length, 1);
    const run = spawnSync('node', [script], { cwd: root, encoding: 'utf8' });
    assert.equal(run.status, 2);
    assert.match(run.stderr, /NOTHING WAS CHANGED[\s\S]*an errored task turn is left for the host to retry/);
    assert.equal(read(root), POLL_LOOP.replace('no redelivery', 'no retry'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('--check fails before and passes after', () => {
  const root = install();
  try {
    assert.equal(spawnSync('node', [script, '--check'], { cwd: root }).status, 1);
    assert.equal(spawnSync('node', [script], { cwd: root }).status, 0);
    assert.equal(spawnSync('node', [script, '--check'], { cwd: root }).status, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
