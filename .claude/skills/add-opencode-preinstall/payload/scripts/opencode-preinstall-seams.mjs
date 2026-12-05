#!/usr/bin/env node
/**
 * One anchored edit in the agent image's Dockerfile (`container/Dockerfile`): right after `USER node`, a step that
 * installs `@opencode-ai/plugin` (the version of the image's own `opencode`) into OpenCode's configuration directory,
 * `/home/node/.config/opencode`.
 *
 * Why: at every start OpenCode installs that package into its configuration directory, in a background task of its
 * own process. A container starts with that directory empty, so every turn in a new container runs the install, and
 * it resolves the package from npm's full metadata for `@opencode-ai/plugin` and `@opencode-ai/sdk` (about 28 MB and
 * 12,000 versions each). On OpenCode's only JavaScript thread that takes minutes and gigabytes: the server sends no
 * events, the agent-runner drops it after 60 s of silence and the turn ends with nothing sent, or the container hits
 * its memory limit. With the package already in the image, the install at start finds it and does nothing.
 *
 * Without an `opencode` command in the image (no OpenCode provider) the step does nothing.
 *
 * Built like the other skills' seams, to fail loudly rather than guess:
 *
 *   - the edit is applied only when its anchor text occurs exactly once;
 *   - an edit already in place (its marker is present) is left alone, so running it again changes nothing;
 *   - if the edit cannot be placed (upstream changed that code), nothing is written and the script exits with a
 *     message.
 *
 *   node scripts/opencode-preinstall-seams.mjs          apply (default)
 *   node scripts/opencode-preinstall-seams.mjs --check  report only; exit 1 when the edit is missing or cannot be placed
 *
 * The image must be rebuilt afterwards (`./container/build.sh`) for it to take effect.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const MARKER = '# opencode-preinstall (add-opencode-preinstall)';

export const STEP = `${MARKER}: OpenCode installs @opencode-ai/plugin into its configuration
# directory at every start, which in a fresh container blocks its server for minutes. Installed here, it is in place.
RUN if command -v opencode >/dev/null 2>&1; then \\
      v="$(opencode --version)" && mkdir -p /home/node/.config/opencode && cd /home/node/.config/opencode && \\
      npm install --no-audit --no-fund --save-exact --omit=dev "@opencode-ai/plugin@$v" && \\
      rm -rf /home/node/.npm && chmod -R a+rwX /home/node/.config; \\
    fi
`;

/** Each edit: `anchor` (exact text, once in the file), `replace` (the text that takes its place) and `marker`
 *  (text that is present only once the edit is applied). */
export const SEAMS = [
  {
    file: 'container/Dockerfile',
    edits: [
      {
        name: 'install @opencode-ai/plugin in the image',
        anchor: '\nUSER node\nWORKDIR /workspace/group\n',
        replace: `\nUSER node\n${STEP}WORKDIR /workspace/group\n`,
        marker: MARKER,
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
        console.log(`opencode preinstall seams: not applied yet in ${missing.join(', ')}`);
        process.exit(1);
      }
      console.log('opencode preinstall seams: all in place');
    } else {
      const written = apply(root);
      console.log(written.length > 0 ? `opencode preinstall seams: applied to ${written.join(', ')}` : 'opencode preinstall seams: already in place');
    }
  } catch (error) {
    console.error('opencode preinstall seams: NOTHING WAS CHANGED.\n' + error.message);
    console.error(
      '\nThe NanoClaw code these edits attach to has changed. Update this skill (or open an issue) rather than editing by hand. Until then OpenCode keeps its slow first start.',
    );
    process.exit(2);
  }
}
