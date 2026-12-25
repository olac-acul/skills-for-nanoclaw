import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { ALL_SKILLS, chooseSkills, DEFAULT_SKILLS, foldersWithVoiceSection, foreignChanges, OPTIONAL_SKILLS, parseArgs, skillPaths } from './install-skills.mjs';
import { APPLY_RUNNER } from './skill-runner.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

test('applies the skills in the order the panel needs, whatever order they are named in', () => {
  assert.equal(parseArgs(['--install', '/x']).skills, null); // chosen from what the install has
  assert.deepEqual(parseArgs(['--install', '/x', '--skills', 'add-assistant-prompt,add-voice,add-manager-panel,add-manager-backup,add-opencode-preinstall,add-opencode-rotate']).skills, DEFAULT_SKILLS);
  assert.deepEqual(parseArgs(['--install', '/x', '--skills', 'add-manager-backup']).skills, ['add-manager-backup']);
  assert.equal(parseArgs(['--install', '/x', '--no-restart']).restart, false);
  // An optional skill only when named, after the default ones.
  assert.ok(!DEFAULT_SKILLS.includes('add-signal-number') && OPTIONAL_SKILLS.includes('add-signal-number'));
  assert.deepEqual(parseArgs(['--install', '/x', '--skills', 'add-signal-number,add-voice']).skills, ['add-voice', 'add-signal-number']);
  assert.throws(() => parseArgs(['--install', '/x', '--skills', 'add-nothing']), /not a skill/);
  assert.equal(parseArgs(['--install', '/x']).commit, true);
  assert.equal(parseArgs(['--install', '/x', '--no-commit']).commit, false);
});

test('without --skills refreshes what the install has, Signal included, and adds nothing it turned down', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'choose-skills-'));
  try {
    assert.deepEqual(chooseSkills(dir, null), DEFAULT_SKILLS); // nothing of ours yet: the defaults
    for (const name of ['add-signal-number', 'add-manager-panel', 'add-manager-backup']) {
      fs.mkdirSync(path.join(dir, '.claude', 'skills', name), { recursive: true });
      fs.writeFileSync(path.join(dir, '.claude', 'skills', name, 'SKILL.md'), '');
    }
    assert.deepEqual(chooseSkills(dir, null), ['add-manager-backup', 'add-manager-panel', 'add-signal-number']);
    assert.deepEqual(chooseSkills(dir, ['add-voice']), ['add-voice']); // named: as named
    assert.deepEqual(ALL_SKILLS, [...DEFAULT_SKILLS, ...OPTIONAL_SKILLS]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('knows which files each skill changes, from the skill itself: payload, appends and the files its seams edit', () => {
  const voice = skillPaths('add-voice');
  assert.ok(voice.files.has('src/channels/voice.ts')); // payload
  assert.ok(voice.files.has('src/channels/index.ts')); // nc:append
  assert.ok(voice.files.has('src/delivery.ts')); // edited by voice-core-seams.mjs
  assert.ok(skillPaths('add-manager-panel').files.has('src/modules/index.ts')); // panel-barrel.mjs
  assert.ok(skillPaths('add-opencode-preinstall').files.has('container/Dockerfile'));
  assert.ok(!voice.files.has('package.json'));
  assert.deepEqual(voice.prefixes, ['.claude/skills/add-voice/']);
});

test('sweeps into its commit what an earlier run left uncommitted, and nothing else', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'foreign-'));
  const git = (...args) => spawnSync('git', args, { cwd: dir, encoding: 'utf8' });
  try {
    git('init', '-q');
    fs.mkdirSync(path.join(dir, 'src', 'channels'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'src', 'delivery.ts'), 'a\n');
    fs.writeFileSync(path.join(dir, 'package.json'), '{}\n');
    git('add', '-A');
    git('-c', 'user.name=t', '-c', 'user.email=t@example.test', 'commit', '-q', '-m', 'base');
    assert.deepEqual(foreignChanges(dir), []);
    // Left by a run that stopped: a seam's edit, new payload files in a new folder, the skill's own folder.
    fs.writeFileSync(path.join(dir, 'src', 'delivery.ts'), 'b\n');
    fs.writeFileSync(path.join(dir, 'src', 'channels', 'voice.ts'), '');
    fs.mkdirSync(path.join(dir, '.claude', 'skills', 'add-voice'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.claude', 'skills', 'add-voice', 'SKILL.md'), '');
    assert.deepEqual(foreignChanges(dir), []);
    assert.deepEqual(foreignChanges(dir, ['add-manager-backup']).sort(), ['.claude/skills/add-voice/SKILL.md', 'src/channels/voice.ts', 'src/delivery.ts']);
    // A person's own changes are not a skill's.
    fs.writeFileSync(path.join(dir, 'package.json'), '{"x":1}\n');
    fs.writeFileSync(path.join(dir, 'src', 'channels', 'mine.ts'), '');
    assert.deepEqual(foreignChanges(dir).sort(), ['package.json', 'src/channels/mine.ts']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('refuses what it cannot do', () => {
  assert.throws(() => parseArgs([]), /--install/);
  assert.throws(() => parseArgs(['--install', '/x', '--skills', 'add-telegram']), /not a skill of this repository/);
  assert.throws(() => parseArgs(['--install', '/x', '--skills', 'add-manager-panel']), /needs add-manager-backup/);
  assert.throws(() => parseArgs(['--install', '/x', '--frobnicate']), /unknown argument/);
});

test('every skill it knows exists in this repository', () => {
  for (const name of ALL_SKILLS) assert.ok(fs.existsSync(path.join(here, '..', '.claude', 'skills', name, 'SKILL.md')), name);
});

test('the runner uses the engine of the install and fails on work it cannot do alone', () => {
  assert.match(APPLY_RUNNER, /from '\.\/skill-apply\.js'/);
  assert.match(APPLY_RUNNER, /process\.argv\[3\] === 'refresh' \? 'refresh' : 'install'/);
  assert.match(APPLY_RUNNER, /^\s+mode,$/m);
  assert.match(APPLY_RUNNER, /process\.exit\(3\)/);
});

test('stops before touching a folder that is not a NanoClaw install', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'install-skills-'));
  try {
    const result = spawnSync(process.execPath, [path.join(here, 'install-skills.mjs'), '--install', dir], { encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /is not a NanoClaw install/);
    assert.deepEqual(fs.readdirSync(dir), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('install.sh knows every step it runs and is valid bash', () => {
  const script = fs.readFileSync(path.join(here, '..', 'install.sh'), 'utf8');
  const loop = /for step in ([a-z ]+); do/.exec(script);
  assert.ok(loop, 'the step loop');
  for (const step of loop[1].trim().split(/\s+/)) assert.match(script, new RegExp(`^step_${step}\\(\\) \\{`, 'm'), step);
  assert.equal(spawnSync('bash', ['-n', path.join(here, '..', 'install.sh')]).status, 0);
});

test('finds the groups whose instructions carry the voice section, and only those', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'install-skills-'));
  try {
    const write = (folder, text) => {
      fs.mkdirSync(path.join(dir, 'groups', folder), { recursive: true });
      if (text !== null) fs.writeFileSync(path.join(dir, 'groups', folder, 'instructions.prepend.md'), text);
    };
    write('main', 'Persona.\n\n<!-- nanovoice:begin (managed by the add-voice skill) -->\nVoice.\n<!-- nanovoice:end -->\n');
    write('other', 'Persona only.\n');
    write('empty', null);
    assert.deepEqual(foldersWithVoiceSection(dir), ['main']);
    assert.deepEqual(foldersWithVoiceSection(path.join(dir, 'missing')), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('two runs on one install: the second one stops while the first holds the lock', () => {
  const install = fs.mkdtempSync(path.join(os.tmpdir(), 'install-lock-'));
  try {
    fs.mkdirSync(path.join(install, 'data'));
    // a live holder (this test process's parent stands in for the first run)
    fs.writeFileSync(path.join(install, 'data', '.install-skills.lock'), `${process.ppid}\n`);
    const script = `import { holdInstallLock } from ${JSON.stringify(path.join(here, 'install-skills.mjs'))}; holdInstallLock(${JSON.stringify(install)}); console.log('took it');`;
    const busy = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8' });
    assert.notEqual(busy.status, 0);
    assert.match(busy.stderr, /another install-skills is running/);
    // a lock left by a run that is gone is taken over, and released at exit
    fs.writeFileSync(path.join(install, 'data', '.install-skills.lock'), '999999999\n');
    const free = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8' });
    assert.equal(free.status, 0, free.stderr);
    assert.match(free.stdout, /took it/);
    assert.equal(fs.existsSync(path.join(install, 'data', '.install-skills.lock')), false);
  } finally {
    fs.rmSync(install, { recursive: true, force: true });
  }
});
