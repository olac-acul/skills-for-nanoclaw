#!/usr/bin/env node
/**
 * Three anchored edits, which no skill directive can express as a copy or an append. In the agent-runner's OpenCode
 * provider (`container/agent-runner/src/providers/opencode.ts`): an import, and the provider's
 * `maybeRotateContinuation`, the hook the agent-runner's poll-loop already calls before resuming a stored session (the
 * Claude provider has its own). It
 * returns the reason from `rotateOpenCodeContinuation()` (`opencode-rotate.ts`): a session whose last request sent
 * OPENCODE_ROTATE_PROMPT_TOKENS tokens or more (default 50,000) is not resumed, and the next turn starts a new one.
 * In the host's provider (`src/providers/opencode.ts`): that variable joins the ones passed into the container.
 *
 * The files exist only where the OpenCode provider is installed (`/add-opencode`); without them there is nothing to do
 * (not an error).
 *
 * Built like the other skills' seams, to fail loudly rather than guess:
 *
 *   - an edit is applied only when its anchor text occurs exactly once;
 *   - an edit already in place (its marker is present) is left alone, so running it again changes nothing;
 *   - if any edit cannot be placed (upstream changed that code), nothing is written and the script exits with a
 *     message naming the edit.
 *
 *   node scripts/opencode-rotate-seams.mjs          apply (default)
 *   node scripts/opencode-rotate-seams.mjs --check  report only; exit 1 when an edit is missing or cannot be placed
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Each edit: `anchor` (exact text, once in the file), `replace` (the text that takes its place) and `marker`
 *  (text that is present only once the edit is applied). A file marked `optional` is left alone when it is absent. */
export const SEAMS = [
  {
    file: 'container/agent-runner/src/providers/opencode.ts',
    optional: true,
    edits: [
      {
        name: 'import rotateOpenCodeContinuation',
        anchor: "import { prepareOpenCodeMemory, type OpenCodeMemorySessionHook } from './opencode-memory.js';\n",
        replace:
          "import { prepareOpenCodeMemory, type OpenCodeMemorySessionHook } from './opencode-memory.js';\n" +
          "import { rotateOpenCodeContinuation } from '../opencode-rotate.js';\n",
        marker: "import { rotateOpenCodeContinuation } from '../opencode-rotate.js';",
      },
      {
        name: "the provider's maybeRotateContinuation",
        anchor: '  isSessionInvalid(error: unknown): boolean {\n',
        replace:
          '  maybeRotateContinuation(continuation: string, _cwd: string): string | null {\n' +
          '    return rotateOpenCodeContinuation(continuation);\n' +
          '  }\n' +
          '\n' +
          '  isSessionInvalid(error: unknown): boolean {\n',
        marker: 'return rotateOpenCodeContinuation(continuation);',
      },
    ],
  },
  {
    // The host side of the provider passes only the OPENCODE_* variables it lists into the agent container; with this
    // one listed, OPENCODE_ROTATE_PROMPT_TOKENS can be set in NanoClaw's `.env` like the others.
    file: 'src/providers/opencode.ts',
    optional: true,
    edits: [
      {
        name: 'pass OPENCODE_ROTATE_PROMPT_TOKENS into the container',
        anchor: "\n] as const;\nconst AUTH_MODE_KEY = 'OPENCODE_AUTH_MODE';\n",
        replace: "\n  'OPENCODE_ROTATE_PROMPT_TOKENS',\n] as const;\nconst AUTH_MODE_KEY = 'OPENCODE_AUTH_MODE';\n",
        marker: "  'OPENCODE_ROTATE_PROMPT_TOKENS',\n",
      },
    ],
  },
];

const count = (text, needle) => (needle === '' ? 0 : text.split(needle).length - 1);

/**
 * Work out every file's new content without writing anything.
 * Returns `{ files: [{file, content, changed}], problems: [string] }`.
 */
export function plan(root, seams = SEAMS) {
  const files = [];
  const problems = [];
  for (const { file, edits, optional } of seams) {
    const full = path.join(root, file);
    if (!fs.existsSync(full)) {
      if (!optional) problems.push(`${file}: file not found (is this a NanoClaw install?)`);
      continue;
    }
    let content = fs.readFileSync(full, 'utf8');
    let changed = false;
    for (const edit of edits) {
      if (content.includes(edit.marker)) continue; // already in place
      const found = count(content, edit.anchor);
      if (found !== 1) {
        problems.push(
          `${file}: cannot place "${edit.name}": its anchor text occurs ${found} time(s), expected exactly 1. ` +
            'Upstream changed this code; the edit must be reviewed by hand.',
        );
        continue;
      }
      content = content.replace(edit.anchor, () => edit.replace);
      changed = true;
    }
    files.push({ file, content, changed });
  }
  return { files, problems };
}

/** Apply every edit, or none. Returns the files written. */
export function apply(root, seams = SEAMS) {
  const { files, problems } = plan(root, seams);
  if (problems.length > 0) {
    const error = new Error(problems.join('\n'));
    error.problems = problems;
    throw error;
  }
  const written = [];
  for (const { file, content, changed } of files) {
    if (!changed) continue;
    const full = path.join(root, file);
    const temp = `${full}.seams-tmp`;
    fs.writeFileSync(temp, content);
    fs.renameSync(temp, full);
    written.push(file);
  }
  return written;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = process.cwd();
  const checkOnly = process.argv.includes('--check');
  try {
    if (checkOnly) {
      const { files, problems } = plan(root);
      if (problems.length > 0) throw Object.assign(new Error(problems.join('\n')), { problems });
      const missing = files.filter((f) => f.changed).map((f) => f.file);
      if (missing.length > 0) {
        console.log(`opencode rotate seams: not applied yet in ${missing.join(', ')}`);
        process.exit(1);
      }
      console.log('opencode rotate seams: all in place');
    } else {
      const written = apply(root);
      console.log(written.length > 0 ? `opencode rotate seams: applied to ${written.join(', ')}` : 'opencode rotate seams: already in place');
    }
  } catch (error) {
    console.error('opencode rotate seams: NOTHING WAS CHANGED.\n' + error.message);
    console.error(
      '\nThe NanoClaw code these edits attach to has changed. Update this skill (or open an issue) rather than editing by hand. Until then OpenCode sessions are resumed without rotation, as before.',
    );
    process.exit(2);
  }
}
