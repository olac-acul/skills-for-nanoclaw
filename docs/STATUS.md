# Project status

What works, what has been tested, and what is known to be missing. This is the one list of tests and limits: the
README and the guide link here instead of keeping their own. Updated when something changes.

## What it does

Six skills applied by default to a clean upstream NanoClaw install, and one applied only when named, without a fork
and without a Compose stack of their own:

- **`add-manager-backup`**: encrypted, verified backups and restores, with rollback, a rehearsal mode,
  and weekly scheduled backups with a retention count; a scheduled backup that fails alerts the phone app.
- **`add-manager-panel`**: a web panel (overview, agents, the model provider for all agents and its credentials,
  the phone app, backups, a built-in guide).
- **`add-voice`**: a voice channel for the NanoVoice Android app, with phone tools, choices, weather and photos.
- **`add-assistant-prompt`**: a short assistant prompt for OpenCode agents in place of OpenCode's coding prompt.
- **`add-opencode-preinstall`**: OpenCode's plugin package installed in the agent image, so that a fresh container
  does not install it at start.
- **`add-opencode-rotate`**: a new OpenCode session when the stored one has grown too large.
- **`add-signal-number`** (optional): Signal with a number of its own for the assistant.

Model access itself comes from upstream's OpenCode provider (`/add-opencode`) and the credential gateway
from upstream's OneCLI skill; the panel configures them, it does not replace them.

## Design decisions

- A repository of skills only; no fork of upstream. Updates go through upstream's transactional updater, driven by
  `scripts/update-install.mjs`, which also refreshes the skills an install has (all of them, the optional one
  included, and no others) and checks their core edits.
- Upstream's credential gateway (OneCLI) at upstream's pin. Gateway credentials are **not** part of a backup
  and are entered again after a restore; a restore lists the credential names to re-enter.
- One provider for all agents (an OpenAI-compatible endpoint, ChatGPT, or Claude); a different provider per
  agent is not offered.
- Panel reachable from localhost and, if you choose, the local network; HTTPS is optional and configured by
  the operator. Default bind is localhost. UI language: English, with the strings in one file.
- Backups from the panel wait a limited time for agents that are mid-message and then go ahead, recording
  whether the copy was `quiescent` or `best-effort`. Restores run from the terminal with the service stopped.
- Scheduled backups use one key of their own, kept in a private file; each manual backup has its own key shown
  once.

## Tested

- **With upstream's engine.** Every skill applies with upstream's own skill engine to a clean checkout and passes
  upstream's build, upstream's tests and the skills' own (over 600); a nightly workflow repeats this against
  upstream `main`, then takes the composed tree through `update-install.mjs` (a clean merge and a conflict) against
  a local stand-in for a newer upstream.
- **Versions.** Debian 13 (in an LXC container), Docker 29, Node 22, pnpm 10, upstream NanoClaw from 2.4 on, the
  OneCLI gateway at upstream's pin. The agent containers use the Bun that upstream's Dockerfile pins, and
  `install.sh` puts the same version on the host.
- **On real installs.** `install.sh` from scratch, resumed after an interruption and after a reboot; the panel and
  its first-run setup; model and provider changes with rollback; removal of credentials; hot and scheduled backups;
  restore, rollback and rehearsal on a second machine; the migration of an existing install from another format
  (done with a throwaway tool that is not part of this repository). The ChatGPT sign-in and the Claude credential
  were tried against the real gateway (the sign-in also against OpenAI's real pairing page), not completed with a
  real account.
- **In daily use**, on the author's install: the panel, scheduled backups, the voice channel with the NanoVoice app,
  the assistant prompt and, since December 2026, the OpenCode preinstall and session rotation.
- **Not tried end to end:** `add-signal-number` with a real number; a restore with a live channel account; ChatGPT
  or Claude with a real account; an Ollama model larger than a small CPU-only one; the guide's nginx example;
  applying the skills with the `/add-…` commands in Claude Code instead of `scripts/install-skills.mjs`.
- Details: [`real-install-test.md`](real-install-test.md) and [`spikes.md`](spikes.md).

## Known limits

- Restore is terminal-only and needs the service stopped; it cannot be started from the panel.
- Updating NanoClaw is not done from the panel.
- The panel starts and stops with NanoClaw; it cannot start NanoClaw.
- The panel cannot check model names for ChatGPT or Claude: the credentials live in the gateway and cannot be read
  back to ask the provider. A wrong name shows up the first time an agent uses it.
- Credentials in the gateway are not part of backups.
- A restart requested from the panel is reported as done even if a stuck container could not be removed; check the
  log if an agent keeps its old behaviour.
- Ollama works through the OpenAI-compatible endpoint; on a CPU-only machine a small model was too slow and
  too weak to act as an agent. A larger model on a GPU has not been tried.
- Upstream (not these skills) logs an error and keeps a lease on every container restart, because of a race
  when it removes an auto-removed container. Details in [`spikes.md`](spikes.md).
- Backups sit on the same disk as the install by default: copy them elsewhere.
