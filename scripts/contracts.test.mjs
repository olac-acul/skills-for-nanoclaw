import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

/**
 * The panel, the voice channel and the backup are separate skills on purpose (the panel depends on nothing of the
 * voice skill), so each keeps its own copy of what they share: a file format, a constant, a file name. Each skill
 * tests only its half. These tests read the sources of both halves and fail when the copies stop agreeing.
 */
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const skills = path.join(repo, '.claude', 'skills');
const read = (rel) => fs.readFileSync(path.join(skills, rel), 'utf8');

const phone = read('add-manager-panel/payload/src/modules/manager-panel/phone.ts');
const panelAtomic = read('add-manager-panel/payload/src/modules/manager-panel/atomic-file.ts');
const store = read('add-voice/payload/src/channels/voice-store.ts');
const install = read('add-voice/payload/src/channels/voice-install.ts');
const channel = read('add-voice/payload/src/channels/voice.ts');
const frames = read('add-voice/payload/src/channels/voice-frames.ts');
const bundle = read('add-manager-backup/payload/src/modules/manager-backup/bundle.ts');
const installSh = fs.readFileSync(path.join(repo, 'install.sh'), 'utf8');

/** The one match group of [pattern] in [text]; fails with [what] when it is not there. */
function one(text, pattern, what) {
  const match = pattern.exec(text);
  assert.ok(match, `${what}: not found (${pattern})`);
  return match[1];
}

/** A regular-expression literal of a TypeScript source, as a RegExp. */
function regexLiteral(text, name) {
  const source = one(text, new RegExp(`const ${name} = /(.+)/([a-z]*);`), name);
  return new RegExp(source, one(text, new RegExp(`const ${name} = /.+/([a-z]*);`), `${name} flags`));
}

/** The fields an object literal written to disk names, or the `data.x` / `parsed.x` fields a reader takes. */
const names = (text, pattern) => new Set([...text.matchAll(pattern)].map((m) => m[1]));

test('the token: the same minimum length in the panel, the channel and its setup, and new tokens long enough', () => {
  const min = Number(one(store, /export const MIN_TOKEN_LENGTH = (\d+);/, 'channel minimum'));
  assert.equal(Number(one(phone, /export const MIN_TOKEN_LENGTH = (\d+);/, 'panel minimum')), min);
  assert.equal(Number(one(install, /\{(\d+),\d+\}\$\/\.test\(token\)/, 'setup minimum')), min);
  for (const [who, text] of [['panel', phone], ['voice setup', install]]) {
    const bytes = Number(one(text, /randomBytes\((\d+)\)\.toString\('hex'\)/, `${who} new token`));
    assert.ok(bytes * 2 >= min, `${who} makes tokens of ${bytes * 2} characters, the channel wants ${min}`);
  }
});

test('the port: every default of VOICE_CHANNEL_PORT is the same, and install.sh says it', () => {
  const defaults = [phone, install, channel].flatMap((text) => [...text.matchAll(/VOICE_CHANNEL_PORT'?\)?\s*(?:\?\?|\|\|)\s*'(\d+)'/g)].map((m) => m[1]));
  assert.ok(defaults.length >= 3, `found ${defaults.length} defaults`);
  assert.deepEqual([...new Set(defaults)], ['8767']);
  assert.match(installSh, /port 8767/);
});

test('the pairing code the panel makes is one the channel accepts, and both keep its SHA-256', () => {
  const alphabet = one(phone, /const CODE_ALPHABET = '([^']+)'/, 'panel alphabet');
  const length = Number(one(phone, /randomBytes\((\d+)\), \(byte\) => CODE_ALPHABET/, 'panel code length'));
  assert.equal(alphabet.length, 32); // byte & 31 picks one of 32
  const accepted = regexLiteral(channel, 'PAIR_CODE');
  for (let start = 0; start < alphabet.length; start += 1) {
    const code = Array.from({ length }, (_, i) => alphabet[(start + i) % alphabet.length]).join('');
    assert.match(code, accepted);
  }
  // The channel hashes the code as typed after upper-casing and dropping spaces and dashes; the panel's code has none.
  assert.match(frames, /return raw\.toUpperCase\(\)\.replace\(\/\[\\s-\]\/g, ''\);/);
  assert.match(phone, /createHash\('sha256'\)\.update\(code\)\.digest\('hex'\)/);
  assert.match(frames, /createHash\('sha256'\)\.update\(canonicalPairingCode\(raw\)\)\.digest\('hex'\)/);
});

test('the pairing file: the panel writes the fields the channel reads, with the timestamp as text', () => {
  const written = names(one(phone, /JSON\.stringify\((\{ hash:[^\n]+\})\)/, 'panel pairing file'), /(\w+):/g);
  written.add('expiresAt'); // shorthand property
  const reader = one(store, /export function readPairing[^{]+\{([\s\S]+?)\n\}/, 'readPairing');
  const read_ = names(reader, /parsed\.(\w+)/g);
  assert.deepEqual([...read_].sort(), ['attempts', 'expiresAt', 'hash']);
  for (const field of read_) assert.ok(written.has(field), `the panel does not write ${field}`);
  assert.ok(/const expiresAt = new Date\(.+\)\.toISOString\(\);/.test(phone), 'the panel writes expiresAt as ISO text');
  assert.match(reader, /typeof parsed\.expiresAt === 'string' \? Date\.parse\(parsed\.expiresAt\)/);
});

test('the status file: every field the panel reads is one the channel writes', () => {
  const writer = one(channel, /function writeStatus[\s\S]+?writePrivateJson\(opts\.statusPath, \{([\s\S]+?)\}\);/, 'writeStatus');
  const written = names(writer, /^\s*(\w+)[,:]/gm);
  const reader = one(phone, /export function readRecordedStatus[\s\S]+?\{([\s\S]+?)\n\}/, 'readRecordedStatus');
  const read_ = names(reader, /data\.(\w+)/g);
  assert.ok(read_.size >= 7, `the panel reads ${read_.size} fields`);
  for (const field of read_) assert.ok(written.has(field), `the channel does not write ${field}`);
});

test('the settings: the panel edits only VOICE_* keys the channel reads', () => {
  const keys = JSON.parse(one(phone, /export const ENV_KEYS = (\[[^\]]+\]) as const;/, 'ENV_KEYS').replaceAll("'", '"'));
  const readByChannel = names(channel, /get\('(VOICE_[A-Z_]+)'\)/g);
  for (const key of keys) assert.ok(readByChannel.has(key), `the channel does not read ${key}`);
});

test("a backup leaves out the voice files' temporary copies, as the channel and the panel name them today", () => {
  const temporary = regexLiteral(bundle, 'VOICE_TEMPORARY');
  /** A name made from the template literal of [text] that writes `${file}.….tmp`, every other placeholder filled. */
  const sample = (text, file) => {
    const template = one(text, /`(\$\{file\}\.[^`]*\.tmp)`/, 'temporary name');
    return template.replace('${file}', file).replace(/\$\{[^}]+\}/g, () => crypto.randomBytes(3).toString('hex'));
  };
  for (const file of ['voice-status.json', 'voice-pairing.json'])
    for (const text of [store, panelAtomic]) assert.match(sample(text, file), temporary);
  assert.doesNotMatch('voice-push.json.1.tmp', temporary); // the wake-up address is backed up, temporaries aside
});

// The app is another repository: this runs where a checkout of it sits next to this one (the maintainer's machine)
// and is reported as skipped elsewhere.
const appStrings = path.join(repo, '..', 'nanovoice', 'app', 'src', 'main', 'res', 'values', 'strings.xml');
test("every switch the channel names to the agent is a switch of the app's settings", { skip: !fs.existsSync(appStrings) && 'no nanovoice checkout next to this one' }, () => {
  const strings = fs.readFileSync(appStrings, 'utf8').replaceAll("\\'", "'");
  const labels = new Set([...strings.matchAll(/<string name="[^"]+">([^<]+)<\/string>/g)].map((m) => m[1]));
  const table = one(frames, /const SWITCH_OF[^\n]*\n(?:[^\n]*\n)*?for \(const \[label, names\] of \[([\s\S]+?)\] as const\)/, 'SWITCH_OF');
  const named = [...table.matchAll(/«([^»]+)»/g)].map((m) => m[1]);
  assert.ok(named.length >= 10, `found ${named.length} names`);
  for (const name of named) assert.ok(labels.has(name), `the app has no setting called «${name}»`);
});
