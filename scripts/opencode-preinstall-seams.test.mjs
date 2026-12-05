import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';

import { MARKER, SEAMS, apply, plan } from '../.claude/skills/add-opencode-preinstall/payload/scripts/opencode-preinstall-seams.mjs';

const script = resolve('.claude/skills/add-opencode-preinstall/payload/scripts/opencode-preinstall-seams.mjs');
const FILE = 'container/Dockerfile';

/** The end of upstream's container/Dockerfile, where the edit attaches. */
const DOCKERFILE = `RUN find / -xdev -perm -4000 -type f -exec chmod u-s {} + || true

USER node
WORKDIR /workspace/group

ENTRYPOINT ["/usr/bin/tini", "--", "/app/entrypoint.sh"]
`;

function install(content = DOCKERFILE) {
  const root = mkdtempSync(join(tmpdir(), 'preinstall-seams-'));
  mkdirSync(dirname(join(root, FILE)), { recursive: true });
  writeFileSync(join(root, FILE), content);
  return root;
}
const read = (root) => readFileSync(join(root, FILE), 'utf8');

test('adds the step once, as the node user and before WORKDIR, and again changes nothing', () => {
  const root = install();
  try {
    assert.deepEqual(apply(root), [FILE]);
    const once = read(root);
    assert.equal(once.split(MARKER).length - 1, 1);
    const user = once.indexOf('\nUSER node\n');
    const step = once.indexOf(MARKER);
    const workdir = once.indexOf('\nWORKDIR /workspace/group\n');
    assert.ok(user < step && step < workdir, 'the step sits between USER node and WORKDIR');
    assert.match(once, /npm install [^\n]*--save-exact[^\n]*"@opencode-ai\/plugin@\$v"/);
    assert.match(once, /if command -v opencode >\/dev\/null 2>&1; then/);
    assert.deepEqual(apply(root), []);
    assert.equal(read(root), once);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the RUN step is one shell command: every line but the last ends with a backslash', () => {
  const lines = SEAMS[0].edits[0].replace.split('\n');
  const run = lines.slice(lines.findIndex((l) => l.startsWith('RUN ')));
  const body = run.slice(0, run.findIndex((l) => l.trim() === 'fi') + 1);
  assert.ok(body.length >= 3);
  for (const line of body.slice(0, -1)) assert.ok(line.endsWith(' \\'), line);
});

test('changes nothing and names the edit when upstream moved the anchor', () => {
  const root = install(DOCKERFILE.replace('WORKDIR /workspace/group', 'WORKDIR /workspace/agent'));
  try {
    const { problems } = plan(root);
    assert.equal(problems.length, 1);
    assert.match(problems[0], /install @opencode-ai\/plugin in the image/);
    assert.throws(() => apply(root));
    assert.equal(read(root), DOCKERFILE.replace('WORKDIR /workspace/group', 'WORKDIR /workspace/agent'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the command line: --check reports, apply writes, exit codes', () => {
  const root = install();
  try {
    const run = (...args) => spawnSync(process.execPath, [script, ...args], { cwd: root, encoding: 'utf8' });
    assert.equal(run('--check').status, 1);
    assert.equal(read(root), DOCKERFILE);
    assert.equal(run().status, 0);
    assert.equal(run('--check').status, 0);
    writeFileSync(join(root, FILE), 'FROM scratch\n');
    assert.equal(run().status, 2);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
