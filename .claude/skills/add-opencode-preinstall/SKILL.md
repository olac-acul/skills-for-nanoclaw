---
name: add-opencode-preinstall
description: Installs OpenCode's plugin package into the agent image, so that OpenCode does not install it at every container start. In a fresh container that install blocks OpenCode's server for minutes and grows it by gigabytes; the turn ends with nothing sent or the container hits its memory limit.
---

# OpenCode's plugin package in the agent image

At every start OpenCode installs `@opencode-ai/plugin` into its configuration directory (`~/.config/opencode`), in a background task of its own process. An agent container starts with that directory empty, so every turn in a new container runs that install. It resolves the package from npm's full metadata for `@opencode-ai/plugin` and `@opencode-ai/sdk`, about 28 MB and 12,000 versions each, and it does that on OpenCode's only JavaScript thread: for minutes the server sends no events, not even its heartbeat, and its memory grows by gigabytes.

What you see without this skill, with the OpenCode provider:

- the agent-runner logs `OpenCode event stream silent for 60000ms; server dropped` about a minute after a container starts, and the turn ends with nothing sent (a scheduled task counts as completed, a chat gets an error);
- or the container is killed at its memory limit (`Memory cgroup out of memory` for `opencode.exe` in the host's kernel log).

It happens with every OpenCode version tried (1.18.25 to 1.19.6), and only with network access; with the configuration directory already installed, the same start is quiet. An install that worked for months can start failing without any change on its side, as those packages' metadata grows.

What it changes: one anchored edit in `container/Dockerfile`, made by `scripts/opencode-preinstall-seams.mjs`. Right after `USER node` a build step installs `@opencode-ai/plugin` at the version of the image's own `opencode` into `/home/node/.config/opencode`. At start OpenCode finds it in place and does nothing. Without an `opencode` command in the image (no OpenCode provider) the step does nothing. No source file of NanoClaw or of the agent-runner changes.

## Prerequisites

- A NanoClaw install, version 2.4 or later. It matters only with the OpenCode provider (`/add-opencode`).

## Install

```nc:run effect:check
node -e "process.exit(require('fs').existsSync('container/Dockerfile')?0:1)"
```

If that check fails, this is not a NanoClaw install.

```nc:copy
payload/scripts/opencode-preinstall-seams.mjs -> scripts/opencode-preinstall-seams.mjs
```

The edit. This is idempotent: run again after an update of NanoClaw, it does nothing when it is in place and stops without writing anything if the code it attaches to has moved.

```nc:run effect:refresh
node scripts/opencode-preinstall-seams.mjs
```

Then rebuild the agent image, `./container/build.sh`; NanoClaw rebuilds the images of groups with their own packages from it at their next start. Running containers keep the old image until they stop.

## Verify

After the rebuild, a new container of an OpenCode agent answers within the usual time. In the container's log there is no `OpenCode event stream silent`, and `docker exec <container> ls /home/node/.config/opencode/node_modules/@opencode-ai` lists `plugin`.

## Updating NanoClaw

After an update with `scripts/update-install.mjs` nothing is left to do: its `prepare` step refreshes this skill and checks this edit before anything changes. After an update with upstream's `/update-nanoclaw` alone run `node scripts/opencode-preinstall-seams.mjs` and rebuild the image. When upstream changes the version of OpenCode (`container/cli-tools.json`), the rebuild installs the matching plugin version.

## Troubleshooting

- **`opencode preinstall seams: NOTHING WAS CHANGED`**: upstream changed the end of `container/Dockerfile`; the skill must be updated. Until then agents keep the slow first start.
- **The image build fails at this step**: the build has no access to the npm registry. Without the step OpenCode works as before (slow first start).
- **An install that pulls a published agent image** (`NANOCLAW_HARDENED_IMAGE=true`): upstream's `container/build.sh` then only layers `container/cli-tools.json` over the published image and does not run this Dockerfile step. Build the image locally (`./container/build.sh build`) to get it.
