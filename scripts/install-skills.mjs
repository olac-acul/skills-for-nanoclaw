#!/usr/bin/env node
/**
 * Apply this repository's skills to a NanoClaw install with upstream's own skill engine, then record the new state
 * and restart the service. It is what `compose.mjs` does on a throw-away checkout, done on a real install.
 *
 *   node scripts/install-skills.mjs --install DIR [--skills NAME,NAME,...] [--no-restart] [--no-commit]
 *
 * Without --skills: on an install that has none of these skills yet, the default ones (DEFAULT_SKILLS); on one that
 * has some, exactly those, refreshed, and the others are only named. A skill is added by naming it.
 *
 * It is also how newer versions of these skills reach an install whose NanoClaw has not changed (when
 * `update-install.mjs` finds nothing new upstream): run it again from an updated checkout of this repository.
 *
 * Run it as the user that owns the install. Each skill checks its prerequisites, copies its files, builds and runs
 * its tests; applying one again is safe. When a skill changed the agent image's Dockerfile (add-opencode-preinstall),
 * the image is rebuilt with upstream's `container/build.sh` before the restart; NanoClaw rebuilds the images of
 * groups with their own packages on top of it when they next start.
 *
 * Then the result is committed as one local commit and NanoClaw's upgrade marker is written for that commit: the host
 * compares the marker with HEAD at every start and refuses to run when they differ, so a commit made after the marker
 * would stop the next restart. Files of these skills an earlier run left uncommitted go into the commit (see
 * skillPaths). Not when the install already had other uncommitted changes (they are not swept into the commit: commit
 * them yourself, then `pnpm exec tsx scripts/upgrade-state.ts set`), nor with --no-commit. A marker
 * that did not match already before is said out loud (upstream's setup can commit after stamping it, so a fresh
 * install may start that way; a raw `git pull` would too): see upstream's docs/upgrade-recovery.md.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { APPLY_RUNNER } from './skill-runner.mjs';
import { commitAll, markerMatches, stampMarker, uncommittedPaths } from './upgrade-marker.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DEFAULT_SKILLS = ['add-manager-backup', 'add-manager-panel', 'add-voice', 'add-assistant-prompt', 'add-opencode-preinstall', 'add-opencode-rotate'];
/** Installed only when named with --skills: a channel not every install has (it needs a number of its own). */
export const OPTIONAL_SKILLS = ['add-signal-number'];
/** Every skill of this repository, in the order the engine applies them (the panel uses the backup library). */
export const ALL_SKILLS = [...DEFAULT_SKILLS, ...OPTIONAL_SKILLS];

/** The skills of this repository installed in `dir` (each has its folder under .claude/skills), defaults and optional. */
export function installedSkills(dir) {
  return ALL_SKILLS.filter((skill) => fs.existsSync(path.join(dir, '.claude', 'skills', skill, 'SKILL.md')));
}

function fail(message) {
  console.error(`install-skills: ${message}`);
  process.exit(1);
}

/**
 * The paths applying `skill` can change in an install, read from the skill itself so that no list has to follow it:
 * its folder under .claude/skills, every file of its payload, the targets of its `nc:append` lines, and the files its
 * seams scripts edit (named in them as 'src/…' or 'container/…'). Not package.json and its lock file, which a skill's
 * dependencies change but which are also where a person's own changes go.
 */
export function skillPaths(skill) {
  const root = path.join(repo, '.claude', 'skills', skill);
  const paths = { files: new Set(), prefixes: [`.claude/skills/${skill}/`] };
  const payload = path.join(root, 'payload');
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else paths.files.add(path.relative(payload, full).split(path.sep).join('/'));
    }
  };
  if (fs.existsSync(payload)) walk(payload);
  for (const match of (readIfExists(path.join(root, 'SKILL.md')) ?? '').matchAll(/```nc:append to:(\S+)/g)) paths.files.add(match[1]);
  const scripts = path.join(payload, 'scripts');
  for (const name of fs.existsSync(scripts) ? fs.readdirSync(scripts) : [])
    if (name.endsWith('-seams.mjs') || name === 'panel-barrel.mjs')
      for (const match of (readIfExists(path.join(scripts, name)) ?? '').matchAll(/['`]((?:src|container)\/[\w./-]+)['`]/g)) paths.files.add(match[1]);
  return paths;
}

/**
 * The uncommitted paths of `install` that none of `skills` could have changed: what a run must not sweep into its
 * commit. Empty when everything uncommitted is skill files (an earlier run stopped before its commit). Null when Git
 * cannot tell.
 */
export function foreignChanges(install, skills = ALL_SKILLS) {
  const uncommitted = uncommittedPaths(install);
  if (uncommitted === null) return null;
  const owned = skills.map(skillPaths);
  return uncommitted.filter((rel) => !owned.some(({ files, prefixes }) => files.has(rel) || prefixes.some((prefix) => rel.startsWith(prefix))));
}

/**
 * The skills a run applies. Named ones as given; otherwise the ones the install already has (an update must not add
 * the voice channel to an install that turned it down), or the defaults on an install that has none yet.
 */
export function chooseSkills(install, named) {
  const skills = named ?? (installedSkills(install).length ? installedSkills(install) : DEFAULT_SKILLS);
  if (skills.includes('add-manager-panel') && !skills.includes('add-manager-backup'))
    throw new Error('add-manager-panel needs add-manager-backup');
  return ALL_SKILLS.filter((s) => skills.includes(s));
}

export function parseArgs(argv) {
  const flags = { install: null, skills: null, restart: true, commit: true };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--install') flags.install = argv[++i];
    else if (arg === '--skills') flags.skills = (argv[++i] ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    else if (arg === '--no-restart') flags.restart = false;
    else if (arg === '--no-commit') flags.commit = false;
    else throw new Error(`unknown argument ${JSON.stringify(arg)}`);
  }
  if (!flags.install) throw new Error('--install DIR is required');
  if (flags.skills) {
    const unknown = flags.skills.filter((s) => !ALL_SKILLS.includes(s));
    if (unknown.length) throw new Error(`not a skill of this repository: ${unknown.join(', ')}`);
    flags.skills = chooseSkills(null, flags.skills);
  }
  return flags;
}

const readIfExists = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null);

function run(command, args, cwd, quiet = false) {
  if (!quiet) console.log(`\n$ ${command} ${args.join(' ')}`);
  const result = spawnSync(command, args, { cwd, stdio: quiet ? ['ignore', 'ignore', 'inherit'] : 'inherit' });
  if (result.status !== 0) fail(`"${command} ${args.join(' ')}" failed (${result.status ?? result.signal})`);
}

/** Group folders whose instructions already carry the voice channel's section (marker of the add-voice skill). */
export function foldersWithVoiceSection(install) {
  const groups = path.join(install, 'groups');
  if (!fs.existsSync(groups)) return [];
  return fs
    .readdirSync(groups, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .filter((name) => {
      const file = path.join(groups, name, 'instructions.prepend.md');
      return fs.existsSync(file) && fs.readFileSync(file, 'utf8').includes('<!-- nanovoice:begin');
    })
    .sort();
}

/**
 * One run at a time on an install: two runs at once (one interrupted on the terminal goes on on the server) copy over
 * each other's files and one commits the other's half-done work. The lock lives in data/, which Git ignores; one left
 * by a run that is gone is taken over.
 */
export function holdInstallLock(install) {
  const dir = path.join(install, 'data');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, '.install-skills.lock');
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      fs.writeFileSync(file, `${process.pid}\n`, { flag: 'wx' });
      process.on('exit', () => {
        try {
          if (fs.readFileSync(file, 'utf8').trim() === String(process.pid)) fs.rmSync(file, { force: true });
        } catch {
          // already gone
        }
      });
      return;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const holder = Number.parseInt(fs.readFileSync(file, 'utf8'), 10);
      let alive = false;
      try {
        process.kill(holder, 0);
        alive = true;
      } catch (probe) {
        alive = probe.code === 'EPERM';
      }
      if (alive && holder !== process.pid) fail(`another install-skills is running on this install (pid ${holder}): wait for it to finish`);
      fs.rmSync(file, { force: true }); // left by a run that no longer exists
    }
  }
  fail(`could not take the lock ${file}`);
}

function main() {
  let flags;
  try {
    flags = parseArgs(process.argv.slice(2));
  } catch (error) {
    fail(error.message);
  }
  const install = path.resolve(flags.install);
  for (const file of ['package.json', 'scripts/skill-apply.ts', 'scripts/skill-directives.ts', 'src/cli/client.ts'])
    if (!fs.existsSync(path.join(install, file))) fail(`${install} is not a NanoClaw install (${file} is missing)`);
  const named = flags.skills !== null;
  try {
    flags.skills = chooseSkills(install, flags.skills);
  } catch (error) {
    fail(error.message);
  }
  const others = ALL_SKILLS.filter((s) => !flags.skills.includes(s));
  if (!named && others.length)
    console.log(`install-skills: refreshing ${flags.skills.join(', ')}; not installed here: ${others.join(', ')} (add one with --skills)`);
  process.umask(0o022); // some of upstream's tests depend on it; a login shell often has 002
  holdInstallLock(install);
  // Read before anything changes: whether the skills can be committed alone (files an earlier run of these skills left
  // uncommitted go with them; anything else is not swept in), and whether the marker was in order.
  const foreign = foreignChanges(install, [...new Set([...installedSkills(install), ...flags.skills])]);
  const wasClean = foreign !== null && foreign.length === 0;
  const leftovers = uncommittedPaths(install)?.length ?? 0;
  const markerWasCurrent = markerMatches(install);
  const dockerfileBefore = readIfExists(path.join(install, 'container', 'Dockerfile'));

  fs.mkdirSync(path.join(install, '.claude', 'skills'), { recursive: true });
  // A skill already installed is refreshed first (the engine's install mode never replaces a file that exists).
  const installed = new Set(flags.skills.filter((name) => fs.existsSync(path.join(install, '.claude', 'skills', name, 'SKILL.md'))));
  for (const name of flags.skills) {
    const target = path.join(install, '.claude', 'skills', name);
    fs.rmSync(target, { recursive: true, force: true });
    fs.cpSync(path.join(repo, '.claude', 'skills', name), target, { recursive: true });
  }
  const runner = path.join(install, 'scripts', '__apply-skill.mts');
  fs.writeFileSync(runner, APPLY_RUNNER);
  try {
    for (const name of flags.skills) {
      console.log(`\n=== ${name}`);
      run('pnpm', ['exec', 'tsx', 'scripts/skill-directives.ts', `.claude/skills/${name}/SKILL.md`], install, true);
      // Refresh replaces its files and dependencies; install then runs its checks, builds and tests.
      if (installed.has(name)) run('pnpm', ['exec', 'tsx', 'scripts/__apply-skill.mts', name, 'refresh'], install);
      run('pnpm', ['exec', 'tsx', 'scripts/__apply-skill.mts', name], install);
      console.log(`install-skills: ${name} ${installed.has(name) ? 'refreshed' : 'applied'}`);
    }
  } finally {
    fs.rmSync(runner, { force: true });
  }

  // A newer add-voice can change the agent's voice instructions: bring them up to date where they are in use.
  if (flags.skills.includes('add-voice'))
    for (const folder of foldersWithVoiceSection(install))
      run('pnpm', ['exec', 'tsx', 'scripts/voice-setup.ts', 'instructions', '--folder', folder], install);

  run('pnpm', ['run', 'build'], install);

  // The marker belongs to HEAD: commit the skills first, then record that commit.
  if (!markerWasCurrent) {
    console.warn(
      '\ninstall-skills: NOTE: the upgrade marker did not match this checkout already before the skills were installed. ' +
        'Right after upstream\'s setup that is expected; otherwise the code changed outside the sanctioned paths ' +
        '(a raw `git pull`?): check `git log` against `pnpm exec tsx scripts/upgrade-state.ts get` (docs/upgrade-recovery.md).',
    );
  }
  if (!flags.commit) {
    console.log('\ninstall-skills: --no-commit: commit the changes, then run `pnpm exec tsx scripts/upgrade-state.ts set`.');
  } else if (!wasClean) {
    console.log(
      '\ninstall-skills: the install had other uncommitted changes, so nothing was committed. Commit them together with ' +
        'the skills, then run `pnpm exec tsx scripts/upgrade-state.ts set` before the next restart. Not skill files:\n  ' +
        (foreign ?? ['(git status failed)']).slice(0, 20).join('\n  '),
    );
  } else {
    const repoHead = spawnSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: repo, encoding: 'utf8' }).stdout.trim() || 'unknown';
    const committed = commitAll(install, `local: skills installed with install-skills.mjs (${flags.skills.join(', ')}; skills-for-nanoclaw ${repoHead})`);
    if (committed) fail(`the skills are applied but could not be committed: ${committed}`);
    const stamped = stampMarker(install, 'skills');
    if (stamped) fail(`the skills are committed but the upgrade marker could not be written: ${stamped}`);
    if (leftovers) console.log(`\ninstall-skills: ${leftovers} skill file(s) an earlier run left uncommitted are in the commit too`);
    console.log('\ninstall-skills: committed (if anything changed), and the upgrade marker records HEAD');
  }
  if (readIfExists(path.join(install, 'container', 'Dockerfile')) !== dockerfileBefore) {
    console.log('\ninstall-skills: the agent image\'s Dockerfile changed: rebuilding the image');
    run('bash', ['container/build.sh'], install);
  }
  if (flags.restart) {
    if (!fs.existsSync(path.join(install, 'setup', 'lib', 'restart.sh'))) fail('setup/lib/restart.sh is missing: restart NanoClaw by hand');
    run('bash', ['setup/lib/restart.sh'], install);
  }
  console.log(`\ninstall-skills: ${flags.skills.join(', ')} installed in ${install}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
