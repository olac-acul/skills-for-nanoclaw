#!/usr/bin/env node
/**
 * Three anchored edits in the agent runner's poll loop (`container/agent-runner/src/poll-loop.ts`), which no skill
 * directive can express as a copy or an append.
 *
 * Upstream acks a turn that errored as completed, with no redelivery: right for a chat (the person is told and can ask
 * again), wrong for a scheduled task, where nobody is told: the run counts as completed, leaves no run-log line, and
 * the next occurrence is armed as if it had worked (a morning summary is simply never sent). With these edits a task
 * turn that errored (the model did not answer, the provider process was killed for memory) is left claimed and the
 * runner stops; the host's sweep then sees the container gone and retries the task with its own backoff
 * (reconcile-session.ts: 5 s, 10 s, 20 s… at most 5 times), and marks it failed after the last try, which `ncl
 * tasks` counts and the next occurrence still follows. Chats are not changed.
 *
 * Built like the voice skill's seams, to fail loudly rather than guess:
 *
 *   - an edit is applied only when its anchor text occurs exactly once;
 *   - an edit already in place (its marker is present) is left alone, so running it again changes nothing;
 *   - if any edit cannot be placed (upstream changed that code), nothing is written and the script exits with a
 *     message naming the edit.
 *
 *   node scripts/task-retry-seams.mjs          apply (default)
 *   node scripts/task-retry-seams.mjs --check  report only; exit 1 when an edit is missing or cannot be placed
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Each edit: `anchor` (exact text, once in the file), `replace` (the text that takes its place) and `marker`
 *  (text that is present only once the edit is applied). */
export const SEAMS = [
  {
    file: 'container/agent-runner/src/poll-loop.ts',
    edits: [
      {
        name: 'a flag for an errored task turn',
        anchor: '    try {\n      const result = await processQuery(\n',
        replace:
          '    let retryTaskRun = false; // task-retry: a scheduled task whose turn errored\n' +
          '    try {\n      const result = await processQuery(\n',
        marker: 'let retryTaskRun = false;',
      },
      {
        name: 'an errored task turn is left for the host to retry',
        anchor:
          '      log(`Errored batch will be acked completed — ${processingIds.length} message(s), no redelivery`);\n',
        replace:
          '      if (routing.taskRun) {\n' +
          '        // task-retry: a scheduled task is not acked completed (nobody would know it failed): see below.\n' +
          '        retryTaskRun = true;\n' +
          '        log(`Errored task turn left for the host to retry — ${processingIds.length} message(s)`);\n' +
          '      } else {\n' +
          '        log(`Errored batch will be acked completed — ${processingIds.length} message(s), no redelivery`);\n' +
          '      }\n',
        marker: 'retryTaskRun = true;',
      },
      {
        name: 'the runner stops so the host retries the task',
        anchor:
          '    // Ensure completed even if processQuery ended without a result event\n' +
          '    // (e.g. stream closed unexpectedly).\n' +
          '    markCompleted(processingIds);\n',
        replace:
          '    if (retryTaskRun) {\n' +
          '      // task-retry: the claim stays and the runner stops (main exits on this error, the container with it); the\n' +
          "      // host's sweep then retries the task with backoff and marks it failed after its last try.\n" +
          "      throw new Error('a scheduled task turn errored: stopping so the host retries it');\n" +
          '    }\n' +
          '    // Ensure completed even if processQuery ended without a result event\n' +
          '    // (e.g. stream closed unexpectedly).\n' +
          '    markCompleted(processingIds);\n',
        marker: 'stopping so the host retries it',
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
        console.log(`task retry seams: not applied yet in ${missing.join(', ')}`);
        process.exit(1);
      }
      console.log('task retry seams: all in place');
    } else {
      const written = apply(root);
      console.log(written.length > 0 ? `task retry seams: applied to ${written.join(', ')}` : 'task retry seams: already in place');
    }
  } catch (error) {
    console.error('task retry seams: NOTHING WAS CHANGED.\n' + error.message);
    console.error(
      '\nThe NanoClaw code these edits attach to has changed. Update this skill (or open an issue) rather than editing by hand.',
    );
    process.exit(2);
  }
}
