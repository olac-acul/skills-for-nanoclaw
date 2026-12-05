---
name: add-opencode-rotate
description: Starts a new OpenCode session when the stored one has grown too large, as the Claude provider does. Without it an OpenCode agent resumes the same session for months (a daily scheduled task, a long chat), and every request carries all of it: slow on a local model, and more memory for OpenCode.
---

# Session rotation for OpenCode

Before each turn the agent-runner resumes the agent's stored session, unless the provider says to start a new one (`maybeRotateContinuation`, called by `poll-loop.ts`). The Claude provider starts fresh when its transcript is too large or too old; the OpenCode provider has no such rule, so its sessions are resumed for ever. A scheduled task that runs every day, or a chat that never gets a `/clear`, keeps growing: after a few dozen runs each request sends 80,000 to 120,000 tokens, most of them old turns the agent does not need. On a local model that is minutes of prompt processing per message, and OpenCode's own memory grows with it.

What it changes:

- **The rule** (`container/agent-runner/src/opencode-rotate.ts`): when the last request of the stored OpenCode session sent at least `OPENCODE_ROTATE_PROMPT_TOKENS` tokens (default 50,000), the session is not resumed and the turn starts a new one, as after `/clear`. The size is OpenCode's own count for its last reply (input plus cache reads and writes), read from its database (`$XDG_DATA_HOME/opencode/opencode.db`) without changing it. The agent-runner asks when a container starts, as it does for Claude: a scheduled task, whose container has stopped since its last run, is checked at every run; a chat kept going in a container that is still up is checked when that container next starts. There is no age limit. The old session stays in that database; the agent keeps what is in its files (`CLAUDE.md`, its memory, its notes) and loses only the conversation. `OPENCODE_ROTATE_PROMPT_TOKENS=0` turns rotation off.
- **Three anchored edits**, made by `scripts/opencode-rotate-seams.mjs`. In the agent-runner's OpenCode provider (`container/agent-runner/src/providers/opencode.ts`): an import, and the provider's `maybeRotateContinuation`, which returns the rule's reason. In the host's OpenCode provider (`src/providers/opencode.ts`): `OPENCODE_ROTATE_PROMPT_TOKENS` joins the `OPENCODE_*` variables it passes into the agent container. If upstream changes that code the script changes nothing and says which edit no longer fits.

When the database cannot be read (none yet, or a schema OpenCode changed) the session is resumed as without the skill, and the agent-runner's log says why once. Agents that use another provider are not affected. Without the OpenCode provider installed the skill installs its files and does nothing else.

Think of it before installing if an agent relies on remembering earlier turns of the same conversation without writing them down: after a rotation it no longer sees them. Scheduled tasks whose prompt says everything they need lose nothing.

## Prerequisites

- A NanoClaw install, version 2.4 or later, with the OpenCode provider (`/add-opencode`) for any effect.

## Install

```nc:run effect:check
node -e "process.exit(require('fs').existsSync('container/agent-runner/src/index.ts')?0:1)"
```

If that check fails, this is not a NanoClaw install.

```nc:copy
payload/container/agent-runner/src/opencode-rotate.test.ts -> container/agent-runner/src/opencode-rotate.test.ts
payload/container/agent-runner/src/opencode-rotate.ts -> container/agent-runner/src/opencode-rotate.ts
payload/scripts/opencode-rotate-seams.mjs -> scripts/opencode-rotate-seams.mjs
```

The three edits. This is idempotent: run again after an update of NanoClaw, it does nothing when they are in place and stops without writing anything if the code they attach to has moved.

```nc:run effect:refresh
node scripts/opencode-rotate-seams.mjs
```

```nc:run effect:test
(cd container/agent-runner && bun install --frozen-lockfile && bun test src/opencode-rotate.test.ts)
```

No image rebuild is needed: the agent-runner's source is mounted into each new container. The host's edit needs NanoClaw built and restarted (`pnpm run build`, then restart the service). Running containers keep the old code until they stop; `ncl groups restart --id <group id>` for a group in use.

## Another threshold

Set `OPENCODE_ROTATE_PROMPT_TOKENS` in NanoClaw's `.env` (or the service's environment), like `OPENCODE_MODEL`, then restart NanoClaw. It applies to every OpenCode agent of the install. A lower value keeps requests shorter; a higher one keeps more of the conversation; `0` turns rotation off.

## Verify

At the first turn of a new container whose stored session is over the threshold, the container's log has `Rotating session — its last request sent … tokens (rotation at 50000, OPENCODE_ROTATE_PROMPT_TOKENS)`, and the model server sees a request of a few thousand tokens instead of the old size.

## Updating NanoClaw

After an update with `scripts/update-install.mjs` nothing is left to do: its `prepare` step refreshes this skill and checks these edits before anything changes. After an update with upstream's `/update-nanoclaw` alone run `node scripts/opencode-rotate-seams.mjs`: a no-op when the edits are in place. If upstream rewrote the code they attach to, it prints which edit no longer fits and changes nothing; sessions are then resumed for ever again, as without the skill.

## Troubleshooting

- **`opencode rotate seams: NOTHING WAS CHANGED`**: upstream changed one of the two `providers/opencode.ts`; see *Updating NanoClaw*. If upstream gave the OpenCode provider a `maybeRotateContinuation` of its own, this skill is no longer needed: remove it (`REMOVE.md`).
- **`[opencode-rotate] Could not read the session size`** in a container's log: OpenCode changed its database; sessions are resumed as without the skill until the skill is updated.
- **The agent no longer starts after removing the skill**: `opencode.ts` still imports `opencode-rotate.ts`; see `REMOVE.md`.
