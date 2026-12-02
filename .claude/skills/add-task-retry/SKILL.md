---
name: add-task-retry
description: A scheduled task whose turn errors (the model did not answer, the provider process was killed for memory) is retried by the host with backoff and, after the last try, counted as failed, instead of being acked completed with nothing sent and no trace.
---

# Retry of failed scheduled tasks

Upstream's agent runner acks a turn that errored as completed, with no redelivery. For a chat that is fine: the
person is told and can ask again. For a scheduled task nobody is told: the run counts as completed, it leaves no line
in the task's run log, and the next occurrence is armed as if it had worked. A morning summary whose model was being
restarted, or whose agent was killed at the container's memory limit, is simply never sent.

What it changes, with three anchored edits in `container/agent-runner/src/poll-loop.ts` (made by
`scripts/task-retry-seams.mjs`):

- a turn of **scheduled tasks only** (the runner's `routing.taskRun`) that errors is not acked completed: its claim
  stays and the runner stops (its `main` exits on that error, the container stops with it);
- the host's own sweep (`reconcile-session.ts`) then finds the claim of a container that is not running and retries
  the task with its backoff (5 s, 10 s, 20 s, 40 s, 80 s), at most 5 times, and marks it **failed** after the last try.
  `ncl tasks` counts failed runs, and the next occurrence of the series is armed after a failed run too;
- chats keep upstream's behaviour.

If upstream changes that code the script changes nothing and says which edit no longer fits.

## Prerequisites

- A NanoClaw install, version 2.4 or later.

## Install

```nc:run effect:check
node -e "process.exit(require('fs').existsSync('container/agent-runner/src/poll-loop.ts')?0:1)"
```

If that check fails, this is not a NanoClaw install.

```nc:copy
payload/scripts/task-retry-seams.mjs -> scripts/task-retry-seams.mjs
```

The three edits. This is idempotent: run again after an update of NanoClaw, it does nothing when they are in place and
stops without writing anything if the code they attach to has moved.

```nc:run effect:refresh
node scripts/task-retry-seams.mjs
```

Running containers keep the old runner until they restart: `ncl groups restart --id <group id>` for each group, or
restart NanoClaw.

## Verify

`node scripts/task-retry-seams.mjs --check` says `all in place`. When a task errors, the agent's log shows
`Errored task turn left for the host to retry`, NanoClaw's log `Reset stale message with backoff` and, after the last
try, `Message marked as failed after max retries`; `ncl tasks list` then counts it under FAILED.

## Updating NanoClaw

After an update with `scripts/update-install.mjs` nothing is left to do: its `prepare` step refreshes this skill and
checks these edits. After an update with upstream's `/update-nanoclaw` alone run `node scripts/task-retry-seams.mjs`.
If upstream rewrote the code they attach to, it prints which edit no longer fits and changes nothing; tasks then
behave as upstream's again (an errored run counts as completed).

## Troubleshooting

- **`task retry seams: NOTHING WAS CHANGED`**: upstream changed `poll-loop.ts`; see *Updating NanoClaw*.
