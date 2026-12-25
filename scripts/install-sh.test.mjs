import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { ALL_SKILLS, DEFAULT_SKILLS } from './install-skills.mjs';
import { OUR_SKILLS } from './update-install.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const installSh = fs.readFileSync(path.join(repo, 'install.sh'), 'utf8');

/** One shell function of install.sh, as written there. */
function shellFunction(name) {
  const match = new RegExp(`^${name}\\(\\) \\{\\n[\\s\\S]*?\\n\\}\\n`, 'm').exec(installSh);
  assert.ok(match, `install.sh has no ${name}()`);
  return match[0];
}

test('install.sh, the installer, the updater and the README name the same skills', () => {
  // The updater refreshes every skill of the repository an install has, the optional ones too.
  assert.equal(OUR_SKILLS, ALL_SKILLS);
  const step = shellFunction('step_skills');
  const named = new Set([...step.matchAll(/add-[a-z-]+/g)].map((match) => match[0]));
  assert.deepEqual([...named].sort(), [...DEFAULT_SKILLS].sort());
  const readme = fs.readFileSync(path.join(repo, 'README.md'), 'utf8');
  for (const skill of ALL_SKILLS) assert.match(readme, new RegExp(`\\| \\[\`${skill}\`\\]`), `README.md has no row for ${skill}`);
});

test('the guide, STATUS.md and the README count the skills and the panel pages as they are', () => {
  const words = { two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9 };
  const number = `\\b(${Object.keys(words).join('|')})`;
  const docs = Object.fromEntries(['docs/guide.md', 'docs/STATUS.md', 'README.md'].map((rel) => [rel, fs.readFileSync(path.join(repo, rel), 'utf8')]));
  // "six default skills" and "six skills applied by default" count the defaults; "seven skills", all of them.
  let seen = 0;
  for (const [rel, text] of Object.entries(docs))
    for (const m of text.matchAll(new RegExp(`${number} (default )?skills( applied by default)?`, 'gi'))) {
      seen += 1;
      assert.equal(words[m[1].toLowerCase()], m[2] || m[3] ? DEFAULT_SKILLS.length : ALL_SKILLS.length, `${rel}: "${m[0]}"`);
    }
  assert.ok(seen >= 3, `only ${seen} counts of skills found`);
  const ui = fs.readFileSync(path.join(repo, '.claude/skills/add-manager-panel/payload/src/modules/manager-panel/ui.ts'), 'utf8');
  const pages = (/nav: \{([^}]+)\}/.exec(ui)?.[1].match(/\w+:/g) ?? []).length;
  assert.ok(pages >= 5, `the panel has ${pages} pages`);
  const pageCounts = [...docs['docs/guide.md'].matchAll(new RegExp(`${number} pages`, 'gi'))];
  assert.ok(pageCounts.length >= 1);
  for (const m of pageCounts) assert.equal(words[m[1].toLowerCase()], pages, `docs/guide.md: "${m[0]}"`);
});

test("install.sh's set_env replaces or appends one key, keeps the other lines and leaves .env private", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'set-env-'));
  try {
    fs.writeFileSync(path.join(dir, '.env'), '# comment\nKEEP=1\nPANEL_BIND=127.0.0.1\nPANEL_BINDING=x\n', { mode: 0o644 });
    const script = `in_install() { (cd "$INSTALL_DIR" && bash -c "$1"); }\n${shellFunction('set_env')}\nset_env PANEL_BIND 0.0.0.0\nset_env OPENCODE_MODEL_CONTEXT_LIMIT 65536\n`;
    const result = spawnSync('bash', ['-c', script], { env: { ...process.env, INSTALL_DIR: dir }, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(
      fs.readFileSync(path.join(dir, '.env'), 'utf8'),
      '# comment\nKEEP=1\nPANEL_BINDING=x\nPANEL_BIND=0.0.0.0\nOPENCODE_MODEL_CONTEXT_LIMIT=65536\n',
    );
    assert.equal(fs.statSync(path.join(dir, '.env')).mode & 0o777, 0o600);
    assert.deepEqual(fs.readdirSync(dir), ['.env']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/** Runs the sudo helpers of install.sh against a temporary sudoers file, answering the one question with [answer]. */
function sudoHelpers(body, answer = '') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'install-sudo-'));
  const helpers = installSh.slice(installSh.indexOf('# The passwordless sudo'), installSh.indexOf('trap warn_sudo_left EXIT'));
  const script = [
    'set -euo pipefail',
    `SUDOERS='${dir}/sudoers'; NC_USER=nanoclaw`,
    'note() { printf "%s\\n" "$*"; }',
    `ask_no() { [[ ! '${answer}' =~ ^[Nn] ]]; }`,
    'visudo() { return 0; }',
    helpers,
    'trap warn_sudo_left EXIT',
    body,
  ].join('\n');
  const result = spawnSync('bash', ['-c', script], { encoding: 'utf8' });
  const left = fs.existsSync(path.join(dir, 'sudoers'));
  fs.rmSync(dir, { recursive: true, force: true });
  return { ...result, left };
}

test('install.sh says the sudo is still there when it stops before the end', () => {
  const stopped = sudoHelpers('grant_sudo; exit 1');
  assert.equal(stopped.status, 1);
  assert.equal(stopped.left, true);
  assert.match(stopped.stderr, /still has passwordless sudo .*\n.*rm .*sudoers/);
  const finished = sudoHelpers('grant_sudo; take_away_sudo');
  assert.equal(finished.status, 0);
  assert.equal(finished.left, false);
  assert.equal(finished.stderr, '');
});

test('install.sh asks to take the sudo away after a --redo that gave it again, and keeps it when told to', () => {
  const steps = shellFunction('step_finish');
  assert.match(steps, /take_away_sudo/);
  assert.match(installSh, /\nif \[\[ "\$GRANTED" == 1 && "\$FINISHED" == 0 \]\]; then take_away_sudo; fi\n/);
  assert.match(shellFunction('step_base'), /^\s+grant_sudo$/m);
  assert.doesNotMatch(installSh.replace(/grant_sudo\(\) \{[\s\S]*?\n\}\n/, ''), /NOPASSWD/);
  // Kept on purpose: the answer is respected and nothing is said at the exit.
  const kept = sudoHelpers('grant_sudo; take_away_sudo', 'n');
  assert.equal(kept.left, true);
  assert.match(kept.stdout, /kept/);
  assert.equal(kept.stderr, '');
});

test('set_env makes a missing .env private from the start', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'set-env-'));
  try {
    const script = `in_install() { (cd "$INSTALL_DIR" && bash -c "$1"); }\n${shellFunction('set_env')}\nset_env PANEL_BIND 127.0.0.1\n`;
    const result = spawnSync('bash', ['-c', script], { env: { ...process.env, INSTALL_DIR: dir }, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(fs.readFileSync(path.join(dir, '.env'), 'utf8'), 'PANEL_BIND=127.0.0.1\n');
    assert.equal(fs.statSync(path.join(dir, '.env')).mode & 0o777, 0o600);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * Runs install.sh functions with [answers] given one by one to `ask`, and the other helpers replaced by [fakes]
 * (shell lines). What went to the terminal goes to stderr.
 */
function withAnswers(names, answers, fakes, body) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'install-ask-'));
  fs.writeFileSync(path.join(dir, 'answers'), answers.map((a) => `${a}\n`).join(''));
  const script = [
    `exec 3<'${dir}/answers'`,
    'ask() { local a; IFS= read -r a <&3; printf "%s" "$a"; }',
    'note() { printf "%s\\n" "$*"; }',
    'mark() { printf "marked %s\\n" "$1"; }',
    /^again\(\) .*$/m.exec(installSh)[0],
    ...names.map((name) => shellFunction(name)),
    ...fakes,
    body,
  ]
    .join('\n')
    .replaceAll('>/dev/tty', '>&2');
  const result = spawnSync('bash', ['-c', script], { encoding: 'utf8' });
  fs.rmSync(dir, { recursive: true, force: true });
  return result;
}

test('install.sh asks the address again after an answer that is not a choice', () => {
  const addresses = "addresses() { printf '198.51.100.5\\teth0\\n100.64.0.9\\ttailscale0\\n'; }";
  const result = withAnswers(['choose_address'], ['7', 'x', '2'], [addresses], 'choose_address "the panel"');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, '100.64.0.9\n');
  assert.equal((result.stderr.match(/Not one of the choices/g) ?? []).length, 2);
  assert.equal(withAnswers(['choose_address'], [''], [addresses], 'choose_address x').stdout, '127.0.0.1\n');
});

test('install.sh --redo panel keeps an administrator that exists and asks for no setup code', () => {
  const fakes = [
    'choose_address() { echo 100.64.0.9; }',
    'set_env() { :; }',
    `in_install() { case "$1" in *status*) echo 'Administrator:  set up' ;; *setup-code*) echo SETUP-CODE ;; esac; }`,
    'say() { :; }',
  ];
  const kept = withAnswers(['step_panel'], [], fakes, 'step_panel');
  assert.equal(kept.status, 0, kept.stderr);
  assert.doesNotMatch(kept.stdout, /SETUP-CODE/);
  assert.match(kept.stdout, /already exists: only the address changed[\s\S]*marked panel/);
  const fresh = withAnswers(['step_panel'], [''], [...fakes.slice(0, 2), `in_install() { case "$1" in *status*) echo 'Administrator:  not set up yet' ;; *setup-code*) echo SETUP-CODE ;; esac; }`, fakes[3]], 'step_panel');
  assert.match(fresh.stdout, /SETUP-CODE[\s\S]*marked panel/);
});

test('install.sh --redo backups keeps the key, asks again after a wrong day or time, and takes lower case', () => {
  const fakes = [
    'say() { :; }',
    'ask_no() { return 0; }',
    'as_user() { [[ "$1" == "test -f ~/.config/nanoclaw/scheduled-backup.key" ]]; }',
    'in_install() { printf "ran: %s\\n" "$1"; }',
  ];
  const result = withAnswers(['step_backups'], ['sunday', 'sun', '25:00', '04:15', '0', '5'], fakes, 'step_backups');
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stdout, /init-key/);
  assert.match(result.stdout, /key already exists and is kept/);
  assert.match(result.stdout, /schedule install --keep 5 --weekday Sun --time 04:15/);
  assert.match(result.stderr, /first three letters[\s\S]*HH:MM[\s\S]*from 1 to 99/);
});
