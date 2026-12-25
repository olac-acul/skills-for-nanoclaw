# Manager guide

How to install, run and look after a NanoClaw install with the skills of this repository: the web panel
(`add-manager-panel`), encrypted backups (`add-manager-backup`), the voice channel for the NanoVoice app
(`add-voice`) and the smaller ones that go with them.

This guide is also served by the panel itself at `/guide`, and the panel links to the sections
below wherever something can only be done from a terminal.

> **Unofficial.** These skills are not part of NanoClaw and are not affiliated with its authors.
> They attach to upstream NanoClaw through its own extension points. The panel and the backups change one line of
> its source (`src/modules/index.ts`); the voice channel, the assistant prompt and the OpenCode skills make small
> anchored edits to a few core files, listed in each skill's `SKILL.md`, that stop and change nothing if upstream
> moves that code.

## What you get

| | |
| --- | --- |
| **Web panel** | Overview, agents (restart), the model provider for every agent (an OpenAI-compatible endpoint, ChatGPT or Claude) and its credentials, the phone app, backups. Password login, English interface. |
| **Backups** | Encrypted single-file backups of the whole install, verification, restore with rollback, a rehearsal mode for testing a backup on another machine, weekly scheduled backups. |
| **Phone app** | The voice channel the NanoVoice Android app talks to (see [The phone app](#the-phone-app)). |
| **For OpenCode agents** | A short assistant prompt in place of OpenCode's coding prompt, OpenCode's plugin preinstalled in the agent image, and a new session when the stored one has grown too large. |
| **Terminal tools** | `scripts/manager-backup.ts`, `scripts/manager-panel.ts` and `scripts/voice-setup.ts`, for everything the panel deliberately does not do. |

What the panel does **not** do, on purpose: restore a backup, change passwords without a terminal,
store a key for an OpenAI-compatible endpoint, install channels, update NanoClaw. Those are in
[Terminal-only tasks](#terminal-only-tasks). What has been tested, and the known limits, are listed in the project's
[status page](https://github.com/olac-acul/skills-for-nanoclaw/blob/main/docs/STATUS.md).

## How it fits together

```
 browser ──HTTP(S)──▶ panel (inside the NanoClaw host process)
                         │  reads/writes .env and each group's config
                         │  restarts agent containers
                         └─ backup library ──▶ encrypted files in the backups folder

 terminal ─▶ scripts/manager-backup.ts   create / verify / restore / commit / rollback / prune
          └▶ scripts/manager-panel.ts    setup-code / reset-password / unlock / status
```

- The panel is a **module of the NanoClaw host**: it starts and stops with it. It has the same
  privileges as the NanoClaw user, so protect access to it like a shell on the machine.
- Models are not run by NanoClaw. Agents call an **OpenAI-compatible HTTP endpoint** you provide
  (a local server such as llama.cpp or vLLM, or a hosted provider) through upstream's OpenCode
  provider (`add-opencode`).
- Credentials for model providers live in the **credential gateway** (OneCLI by default), never in
  `.env` and never in a backup.

## Installing

### Installing from scratch

On a fresh Debian 13 machine (an LXC needs nesting for Docker), as root and in a real terminal (a console or
`ssh -t`), not through a chat:

```bash
git clone https://github.com/olac-acul/skills-for-nanoclaw.git
bash skills-for-nanoclaw/install.sh
```

It goes through these steps, asking on the way:

1. **System:** a few packages, Bun (the version the agent containers use), the user NanoClaw runs as (`nanoclaw`;
   `--user NAME` for another), its user services allowed to run without a login, and passwordless sudo for the
   duration of the installation, which upstream's installer needs.
2. **Code:** NanoClaw at its newest stable release, on the branch `main`, and a copy of this repository in the
   user's home (the update command lives there).
3. **NanoClaw's own installer** (`nanoclaw.sh`): Node, Docker, the model provider, the credential gateway, the time
   zone, the assistant and the first channel. For an OpenAI-compatible server choose OpenCode, then *Local or
   self-hosted*; for the gateway choose OneCLI. Tokens and keys go only into its prompts.
4. **These skills:** backups, the panel, the assistant prompt and the two OpenCode skills always, the voice channel
   if you use the NanoVoice app (the Signal skill is added later, by hand). They are applied with NanoClaw's own skill
   engine (`scripts/install-skills.mjs`), which builds and runs their tests.
5. **The panel:** where it listens (only this machine, one of the machine's addresses, for example a VPN one, or
   every address), then the one-time setup code for the administrator.
6. **Weekly backups:** day, time and how many to keep; the backup key is shown once, to store in a password
   manager (see [Scheduled backups](#scheduled-backups)).
7. **The voice channel** (if chosen): which agent answers the app, and the address it listens on; then whether that
   agent gets Python with matplotlib to draw charts (the app shows the pictures it sends; yes by default, about
   200 MB more in its image). Then pair the phone with the QR of the panel's Phone page.
8. **Extra skills:** with `--extra DIR`, each `DIR/<skill>/setup.sh` is offered and run (for example private
   skills of your own with an interactive setup).
9. **Finishing:** the passwordless sudo is taken away again, if you agree.

Two things it watches for: a first run of NanoClaw's installer can stop while installing the credential gateway
(*"OneCLI installer did not report its URL"*), and running it again goes on from there, so the script offers to;
and a `onecli` program already on the machine would make NanoClaw's installer use OneCLI's hosted service instead
of a local gateway, so the script offers to move it aside first.

Each step is recorded in `/var/lib/nanoclaw-installer/` when it is done. If one stops, fix the cause and run the
same command again: it goes on from there. `--redo STEP` runs one step again (`base`, `code`, `upstream`,
`skills`, `panel`, `backups`, `voice`, `extras`, `finish`).

### Requirements

- A working NanoClaw install, version 2.4 or later, with Docker. See upstream's README.
- The credential gateway skill (`add-onecli`) and the OpenCode provider (`add-opencode`) installed
  with upstream's own skills. The panel only writes the settings those read.
- Node 22 or later and pnpm, as NanoClaw itself needs.

What was tested, and on which versions: [the project's status page](https://github.com/olac-acul/skills-for-nanoclaw/blob/main/docs/STATUS.md#tested). Anything else is expected to
work but was not tried.

### Applying the skills

On an install that already runs, apply them from a checkout of this repository, as the user that owns the
install:

```bash
git clone https://github.com/olac-acul/skills-for-nanoclaw.git
node skills-for-nanoclaw/scripts/install-skills.mjs --install ~/nanoclaw
```

On an install that has none of them yet it applies the six default skills, in order: `add-manager-backup`,
`add-manager-panel`, `add-voice`, `add-assistant-prompt`, `add-opencode-preinstall` and `add-opencode-rotate`. On an
install that already has some, it refreshes exactly those, and names the others it could add. `--skills` chooses:
`--skills add-manager-backup,add-manager-panel` for those two only (the panel needs the backup skill),
`--skills add-signal-number` to add the optional Signal skill. It uses NanoClaw's own skill engine: each skill checks its prerequisites, copies its files, builds, typechecks and
runs its tests. The panel skill also appends one line, `import './manager-panel/index.js';`, to
`src/modules/index.ts`. Then it commits the result as one local commit, writes NanoClaw's upgrade record for that
commit (see the next section) and restarts the service (`--no-restart` to skip). Running it again is safe, and it is
also how a newer version of the skills reaches an install whose NanoClaw has not changed.

In Claude Code you can apply a skill by hand instead (a way not tried end to end): copy its folder into the install's
`.claude/skills/` and run `/add-manager-backup`, then `/add-manager-panel` (and so on for the others). Then commit and
write the upgrade record yourself, as the next section says.

To try them on a throw-away clean checkout instead (this is how they are tested), with the same engine:

```bash
node scripts/compose.mjs --upstream https://github.com/nanocoai/nanoclaw.git
```

### After installing: the upgrade check

At every start NanoClaw compares its upgrade record (`data/upgrade-state.json`) with the last commit of the
install, and refuses to start with an *"upgrade tripwire"* message when they differ. Uncommitted changes do not
count: what trips it is a **commit made after the record was written**, for example committing the skills by hand.

`scripts/install-skills.mjs` (see *Only the skills changed* below) handles this itself: it commits the skills and
then writes the record for that commit. If you applied the skills another way (Claude Code, `compose.mjs`) and then
commit them, write the record afterwards, then restart:

```bash
git add -A && git commit -m "local: skills installed"
pnpm exec tsx scripts/upgrade-state.ts set
```

If the host already stops with that message, the same `set` clears it, once you know the code is what you meant
to run (upstream's `docs/upgrade-recovery.md`).

## First run

After restarting, the host log says where the panel listens, for example:

```
Manager panel listening  bind=127.0.0.1 port=3200 https=false
Manager panel has no administrator yet. Run: pnpm exec tsx scripts/manager-panel.ts setup-code
```

### Create the administrator

```bash
pnpm exec tsx scripts/manager-panel.ts setup-code
```

It prints the panel address and a one-time code such as `ABCD-EFGH-JKMN-PQRS`. Open the address,
enter the code and choose a password of at least 12 characters. The code works once and expires after
30 minutes; run the command again for a new one. There is one administrator account.

## Reaching the panel

By default the panel listens on `127.0.0.1:3200`: only the machine itself can open it. Options:

- **From the same machine:** open `http://127.0.0.1:3200`.
- **From another computer, through SSH** (nothing to configure):
  `ssh -L 3200:127.0.0.1:3200 user@the-machine`, then open `http://127.0.0.1:3200` locally.
- **From other devices on the local network:** see [HTTPS and network access](#https-and-network-access).

### HTTPS and network access

Settings go in the install's `.env` file; restart NanoClaw after changing them
([how](#starting-and-stopping-nanoclaw)).

To allow other devices on your network:

```
PANEL_BIND=0.0.0.0
```

Even then, connections from public internet addresses are refused, and the request's `Host` name
must be local: an IP address, `localhost`, a single-word name, or a name ending in `.local`, `.lan`,
`.internal` or `.home.arpa`. For any other name, list it:

```
PANEL_ALLOWED_HOSTS=panel.example.org,nas.mydomain.net
```

**Without HTTPS** the panel works but shows a warning on every page (except on localhost): your
password and backup keys cross the network unencrypted. That can be acceptable on a trusted home
network. Choose one of these to encrypt the connection:

1. **Your own certificate**, served by the panel:

   ```
   PANEL_TLS_CERT=/path/to/cert.pem
   PANEL_TLS_KEY=/path/to/key.pem
   ```

   The files are read when NanoClaw starts. The panel does not create or renew certificates.

2. **A reverse proxy that terminates TLS.** Keep the panel on localhost, point the proxy at it, and
   tell the panel the exact address the browser uses:

   ```
   PANEL_BIND=127.0.0.1
   PANEL_PUBLIC_ORIGIN=https://panel.example.org
   PANEL_ALLOWED_HOSTS=panel.example.org
   ```

   An example for nginx (not tested here; adapt it):

   ```
   server {
     listen 443 ssl;
     server_name panel.example.org;
     # ssl_certificate / ssl_certificate_key ...
     client_max_body_size 0;
     location / {
       proxy_pass http://127.0.0.1:3200;
       proxy_set_header Host $host;
       proxy_buffering off;
       proxy_read_timeout 300s;
     }
   }
   ```

   The long read timeout matters: creating a backup can wait for running agents (up to
   `PANEL_BACKUP_WAIT_SECONDS`, 60 by default), and downloads can be large.

With HTTPS the session cookie becomes `__Host-manager_panel` with the `Secure` flag, and the
`Strict-Transport-Security` header is sent.

If a page loads but every action fails with *origin_mismatch*, the address in the browser differs
from the one the panel expects: set `PANEL_PUBLIC_ORIGIN` exactly to what the address bar shows
(scheme, name and port, no trailing slash).

## Using the dashboard

Sign in with the administrator password. Sessions end after 30 minutes without activity or 8 hours in
total. Wrong passwords are counted **per address** (a whole `/64` for IPv6): five are free, then every further
failure from that address doubles a lock (one minute, two, four, up to an hour), so one device on the
network cannot lock the administrator out from another. A high overall ceiling (50 failures in an hour,
kept across restarts) still stops a flood from many addresses; a valid session can always confirm its
password, even then. Sensitive actions ask for the password again if you have not typed it in the last five minutes
(signing in counts): applying a model; saving, removing or signing in a provider credential; making a phone token or
a pairing QR code; turning the voice channel on or off; creating, downloading or deleting a backup.

### Using it on a phone

The panel adapts to a small screen: the five pages are a tab bar at the bottom, within reach of a thumb;
tables become one card per agent or backup; fields and buttons are large enough to tap; dialogs open from
the bottom edge. It follows the phone's light or dark setting.

To put it on the home screen, open the panel in the phone's browser, then:

- **iPhone or iPad (Safari):** Share, then **Add to Home Screen**.
- **Android (Chrome):** the menu, then **Add to Home screen** (or **Install app**).

It then opens without the browser's address bar, with its own icon. Over plain HTTP on a local network the
phone treats this as a shortcut, and some phones still show the address bar; over HTTPS
([HTTPS and network access](#https-and-network-access)) Android offers a real install. The icon is drawn by
the panel itself, nothing is downloaded from outside. A home-screen copy keeps its own sign-in, separate from
the browser's, so you sign in once in it.

### Overview

Release, how many agents exist and how many are working, sessions, uptime, the credential gateway,
installed channels and providers, and the number and date of backups.

### Agents

One row per agent: provider, model and whether it is working. **Restart** stops the agent's
containers; the next message starts a fresh one with the current settings. Adding, wiring and
removing agents is not done here: see [Channels and agents](#channels-and-agents).

### Model

The page shows the endpoint and model all agents use. See [Models](#models) for how to use it.

### Phone

Whether the NanoVoice app is connected, the address it uses, the token, and the voice channel's on/off
switch. See [The phone app](#the-phone-app).

### Backups

The list of backups with date, size, release and consistency, and the actions Verify, Download and
Delete. See [Backups](#backups). Restoring is not offered here: see
[Restoring a backup](#restoring-a-backup).

## Models

The **Model** page sets one provider for every agent. Three kinds are offered:

| Provider | What it is | Credential |
| --- | --- | --- |
| **OpenAI-compatible endpoint** | Any server that speaks the OpenAI API: a local model server, [Ollama](#ollama), or a hosted service. Agents use OpenCode. | None for most local servers; a key for hosted ones ([API keys](#api-keys)) |
| **[ChatGPT](#chatgpt)** | OpenAI models through your ChatGPT subscription or an OpenAI API key. Agents use OpenCode. | Subscription login or API key |
| **[Claude](#claude)** | Anthropic models through the Claude provider NanoClaw ships with. | API key or Claude subscription token |

Choosing a provider and pressing **Apply** changes every agent at once, with the same rollback as
described in [How a model change works](#how-a-model-change-works). The page shows which provider is in use.

### Connecting an endpoint

An endpoint is the base URL of an OpenAI-compatible API, ending in `/v1`, for example
`http://model-server:8000/v1` or `https://api.example-provider.com/v1`.

1. Open **Model**. Enter the endpoint and the model name exactly as the server lists it.
2. Press **Check endpoint**. The panel asks the server for its model list, confirms your model is in
   it, and sends a one-token test request. The list becomes the suggestions of the model field.
3. If the check passed, **Apply to all agents** becomes available. It asks for your password.

Rules the panel enforces on the address:

- Loopback, private-network (home or office LAN, VPN) and unique-local addresses may use plain HTTP.
- A public address must use HTTPS.
- Link-local addresses (including cloud metadata services), multicast and reserved ranges are refused.
- No credentials, query string or fragment in the URL.

From inside the agent containers the machine running NanoClaw is reachable at the Docker bridge
address (shown by `docker network inspect bridge`, usually the first one in the 172.17 range) or at
`host.docker.internal` <!-- privacy-scan: allow -->; `localhost` inside a container is the
container itself. A model server on the same machine as NanoClaw therefore needs an address such as
`http://<bridge-address>:8000/v1` and must listen on that interface, not only on `127.0.0.1`.

### Long conversations

OpenCode summarizes a conversation by itself (auto-compaction) when it reaches the context limit minus the output
limit, and goes on from the summary: the agent keeps the thread, the model gets a short prompt again. It does that only
when it knows a context limit, and NanoClaw's installer sets none for a local model, so without one conversations grow
until each answer takes a long time (on a test install: over 100k tokens, turns of a minute that timed out).

The panel (when you change the model) and `install.sh` write a **working context**: the model's window, but at most
131,072 tokens. A conversation starts at 25k to 40k tokens of instructions and tools; those are cached by the model
server, so a larger context costs little per answer, while the turn that makes the summary is slow on a local model
(20 to 90 seconds measured). Far beyond that, long contexts slow every answer down (a test install had turns of a
minute that timed out past 100k tokens), hence the ceiling. To change it,
set both in `.env` and restart the agents (`ncl groups restart --id <group>`), no restart of NanoClaw needed:

```
OPENCODE_MODEL_CONTEXT_LIMIT=131072
OPENCODE_MODEL_OUTPUT_LIMIT=4096
```

### The small model

OpenCode, the provider that talks to the endpoint, can use a second, lighter model for minor
background work. The field **Small model (optional)** sets it. Leave it empty to use the main model
for everything, which is the right choice when you run a single model. The panel does not check that
the small model exists on the endpoint; a wrong name shows up when OpenCode first tries to use it.

### Images (photos from the phone app)

The box **The model understands images** tells NanoClaw that the model can receive pictures. It matters for
the NanoVoice app: a photo sent from the phone reaches the model only when the box is on, and a model that cannot
see images would otherwise answer as if the photo were not there. It is stored as `OPENCODE_MODEL_INPUT_MODALITIES`
in `.env` (the panel adds or removes `image` and leaves other entries such as `pdf` alone).

- **Endpoint:** when you check an endpoint, the panel reads what the server says about the model. Some servers
  (OpenRouter and others) list the input types, and then the box is set for you with a note saying so. Most
  OpenAI-compatible servers say nothing; the box then keeps its value and you tick it if you know the model sees images.
  The panel never guesses from the model's name.
- **ChatGPT:** the box starts on, because the ChatGPT models take images. Turn it off if yours does not.
- **Claude:** not used; Claude handles images by itself.

A change made here is covered by the same rollback as the rest of a model change.

### API keys

Model providers' keys and tokens are kept in the **credential gateway** (OneCLI), never in `.env` and
never in a backup. There are two ways to put one there:

- **In the panel.** On the ChatGPT and Claude forms, paste the key and press **Save**. The password is
  asked again first. The value goes from your browser to the panel, to a helper process, to the
  gateway, and is never shown or returned again. Saving again replaces the stored value and keeps the
  agents' access to it.
- **From a terminal**, with upstream's tool, which also covers keys for a hosted OpenAI-compatible
  service:

  ```bash
  pnpm exec tsx setup/index.ts --step provider-auth opencode
  ```

  Choose the local or self-hosted option, enter the endpoint and, when asked, the key.

> **Over plain HTTP a key crosses your network in clear text** when you paste it into the panel. The
> panel warns about this on every page except localhost. Use localhost, an SSH tunnel or
> [HTTPS](#https-and-network-access) when you enter secrets.

Entering keys in the panel needs the OpenCode and OneCLI skills installed (`add-opencode`,
`add-onecli`) because the helper that stores them is built on those. Without them the panel says so and
simply does not offer ChatGPT or Claude credentials.

A *401* result from **Check endpoint** (*the endpoint wants an API key*) means the key is missing or the
endpoint is not the one the key was stored for.

### Ollama

[Ollama](https://ollama.com) runs models on your own machine and speaks the OpenAI API at
`http://<address>:11434/v1`. The panel uses it as an OpenAI-compatible endpoint; no key is needed.

1. Install Ollama and pull a model that supports tool calls, for example `ollama pull <model>`. Agents
   use tools heavily, and models without reliable tool use do poorly.
2. Make Ollama reachable **from the agent containers**. By default it listens on `127.0.0.1` only, which
   a container cannot reach. Set `OLLAMA_HOST=<bridge address>:11434` in Ollama's service environment and restart it (the
   Docker bridge address is what **Use Ollama** shows; `0.0.0.0` also works but opens the port to your
   network). Remember to set the same `OLLAMA_HOST` when you run `ollama pull`.
3. On the **Model** page choose *OpenAI-compatible endpoint* and press **Use Ollama**. It fills in the
   Docker bridge address of this machine with port 11434 and checks it; the models you pulled appear
   as suggestions in the **Model** field.
4. Pick a model, **Check endpoint**, then **Apply to all agents**.

**Ollama on another machine.** Type its address in the **Endpoint** field instead of pressing **Use
Ollama**: `http://<address>:11434/v1`, then **Check endpoint** and **Apply**. This is the usual setup
with a GPU server. On that machine, make Ollama listen on a reachable address (`OLLAMA_HOST=0.0.0.0:11434`,
or one interface's address) and allow port 11434 through its firewall. Ollama has no login, so expose it
only on a network you trust, or put a reverse proxy with HTTPS and authentication in front. The panel
accepts plain HTTP for private and local addresses and requires HTTPS for anything else. The agent
containers reach the address through the credential gateway like any other endpoint; in a test, the check
from one machine and a real agent request from its container both reached an Ollama on another machine
this way.

**Speed.** An agent's first request carries its instructions and tools, 25k to 40k tokens (see
[Long conversations](#long-conversations)). On a CPU-only machine a 3-billion-parameter model read its input at
roughly 40 tokens a second in a test, so even a small model needs minutes before it starts to answer, and more again
to write the reply. A GPU, or a hosted endpoint, is
the practical choice for day-to-day use. The first **Check endpoint** can also be slow, because the model
is loaded into memory by that first request; for a model on this machine the panel waits up to two
minutes for it.

**Model size.** In a test on a CPU-only machine, `qwen2.5:3b` took about ten minutes to answer a
greeting, and the answer was not in the format agents must use (a `<message to="...">` block), so
nothing was delivered: it talked about creating a directory it had no reason to touch. The pipeline
(panel, endpoint, agent, model) worked; the model was too small and too slow for an agent. Expect to
need a much larger model and a GPU for useful results.

**Context window.** Ollama's default window is 4,096 tokens (`OLLAMA_CONTEXT_LENGTH` in its service
environment raises it). Agents with long conversations or many tools need more; if answers stop
following the instructions, raise it. Ollama does not report the window to the panel, so the panel
leaves the context limits unset for it.

NanoClaw's own skill for Ollama (`add-ollama-provider`) takes a different route: it points the Claude
provider at Ollama's Anthropic-style API and edits each agent's container settings. The panel does not
use it. The two should not be combined.

### ChatGPT

Agents reach OpenAI through OpenCode, with the credential injected by the gateway. Two ways to
authenticate:

- **Subscription login.** Press **Sign in with ChatGPT** (the password is asked again). The panel starts
  OpenCode's device pairing in a short-lived container and shows a page and a code. Open the page, sign
  in to ChatGPT there and enter the code. The panel waits up to 15 minutes and stores the login in the
  gateway, which refreshes it by itself. **Cancel** stops the attempt.
- **API key.** Paste an OpenAI API key and press **Save**.

Then enter the **model name exactly as OpenAI names it**, optionally a small model, and press **Apply**.
The panel cannot check the name: the credential lives in the gateway and cannot be read back to ask
OpenAI. A wrong name shows up the first time an agent tries to use it.

What Apply writes: `OPENCODE_PROVIDER=openai`, `OPENCODE_BASE_URL=native`, `OPENCODE_MODEL` and
`OPENCODE_SMALL_MODEL` as `openai/<name>`, and for a subscription login `OPENCODE_AUTH_MODE=chatgpt`
(removed for an API key). Any context limits from an earlier endpoint are removed.

The sign-in needs Docker (it runs OpenCode in a container) and the agent image built with the OpenCode
provider.

### Claude

This is the provider NanoClaw ships with (the Claude Agent SDK), not OpenCode. Its credential is an
**Anthropic API key** or a **Claude subscription token**. For a subscription, run
`claude setup-token` in a terminal, sign in as it asks, and paste the token it prints into the panel.
**Save** stores it in the gateway as the secret named *Anthropic* for `api.anthropic.com`, replacing a
previous one.

Applying Claude sets every agent's provider back to the default (Claude) and, if you enter one, its
model; leave the model empty to use the provider's default. The `OPENCODE_*` settings are left alone, so
switching back to an endpoint later is one step.

As with ChatGPT, the panel cannot check a model name against Anthropic. Use the full name Anthropic
gives (for example `claude-haiku-4-5-20251001`); a short or invented name such as `haiku-4.5` makes every
agent answer with *There's an issue with the selected model*.

**A note on replacing a Claude key.** When a key is already stored, the panel replaces it in place, which
keeps the secret's identity and the agents' access to it. The gateway's command line only accepts the new
value as an argument, so for the fraction of a second the call lasts the value is visible to other users
of the same machine through the process list. On a machine only you use this does not matter; on a shared
one, enter the key with a person-only terminal tool or remove the credential first and save it again (a
new secret is created through a private file, never on a command line). The panel only touches a secret of
type *Anthropic* or named exactly *Anthropic*.

### Removing a credential

Next to each stored credential there is a **Remove** button (click it twice, then confirm your
password). It deletes the secret from the gateway: the ChatGPT login, the OpenAI key (the secret named
*OpenCode openai*) or the Anthropic one. The panel refuses while the agents are using that credential,
so switch to another provider first. Removing something that is already gone is not an error. Removing
a ChatGPT login here does not sign you out of ChatGPT itself; revoke an API key on the provider's own
site as well if you no longer want it to work.

### How a model change works

Applying a change (an endpoint, ChatGPT or Claude) does this, in order:

1. Checks the endpoint again.
2. Writes a **journal** with the previous `.env` values and every agent's previous provider and model.
3. Writes the `OPENCODE_*` settings to `.env`: for an endpoint, `OPENCODE_PROVIDER`, `OPENCODE_BASE_URL`,
   `OPENCODE_MODEL`, `OPENCODE_SMALL_MODEL` and, when the server reports its context window,
   `OPENCODE_MODEL_CONTEXT_LIMIT` (the working context, see *Long conversations*) and `OPENCODE_MODEL_OUTPUT_LIMIT`
   (half of it, at most 4096), and `OPENCODE_MODEL_INPUT_MODALITIES` when you made an image choice;
   for ChatGPT the settings listed in [ChatGPT](#chatgpt); for Claude nothing.
4. Sets every agent group's provider and model: `opencode` and `openai/<model>`, or the default
   provider (Claude) with the model you gave.
5. Verifies what was written, then restarts every agent.
6. Deletes the journal.

If anything fails before the restarts, or NanoClaw stops in the middle, everything is put back from
the journal (automatically at the next start in the second case). A restart that fails after the
change was written does not undo it: the affected agents pick the settings up the next time they
start. Running turns are interrupted by the restarts.

Both limits are written together or not at all because OpenCode rejects a context limit without an
output limit.

### Endpoint checks and errors

| Message | What it means and what to do |
| --- | --- |
| *Could not reach the endpoint* | Wrong address or port, server down, firewall, or the server listens only on `127.0.0.1`. |
| *The endpoint does not list that model* | The model name differs from what `/v1/models` returns. Pick one from the suggestions. |
| *The endpoint wants an API key* | See [API keys](#api-keys). |
| *Plain HTTP is only accepted for local addresses* | Use HTTPS for a public host, or a local address. |
| *That address is not allowed* | Link-local, multicast, cloud metadata or other reserved address, including NAT64, 6to4 and Teredo forms. |
| *The name could not be resolved* | DNS does not know the host name from the NanoClaw machine. |
| *The TLS certificate could not be verified* | Self-signed or expired certificate on an HTTPS endpoint. |
| *The endpoint did not answer like an OpenAI-compatible API* | The URL is not the API root (often missing `/v1`). |
| *The model did not answer a test request* | The server lists the model but fails on a completion; check its log. |
| *The change failed and the previous settings were restored* | Something broke while applying; nothing changed. Check the NanoClaw log. |

## Backups

### What a backup contains

One encrypted file holding:

- the central database (a consistent snapshot);
- every agent's session data, including each conversation's databases (snapshotted safely);
- agent group folders (memory, files, plugins) and channel stores;
- the `.env` file and the allowlists in `~/.config/nanoclaw`;
- a manifest: release, applied migrations, which skills and gateway were installed, counts.

Left out: sockets and lock files, per-run scratch data, logs, container images (rebuilt after a
restore), and the machine's own identity files unless you ask for them (`--machine-identity`).

**The phone app's voice channel** (`add-voice`): a full restore brings back its token, switch and port (`VOICE_*` in
`.env`) and the phone's wake-up address (`data/voice-push.json`), so a paired phone keeps working. Two things are
not part of a backup: the channel's live state (`data/voice-status.json`, who is connected now) and a pairing code that
is waiting for a phone (`data/voice-pairing.json`), which would otherwise be usable on whatever machine the backup lands
on. The address the channel listens on (`VOICE_BIND_HOST`) belongs to the machine, like the gateway address: a
restore keeps the one this machine has, and a machine with none starts with the channel on `127.0.0.1` until you set it
(see [The phone app](#the-phone-app)).

**Not included: the credentials in the credential gateway.** After restoring onto a new machine,
install the gateway skill and enter the credentials again. The manifest lists which skills and
gateway the backup came from.

### The backup key

Each backup gets its own random 256-bit key, shown **once**, when the backup is created, as 64
hexadecimal characters in groups of eight. It is not stored anywhere, not even in the panel. Put it in
a password manager. Without the key the backup cannot be opened, by anyone.

The key is needed to verify, restore and inspect a backup, never to list or delete one. In the panel,
**Verify** asks for the key; the terminal commands read it from the `MANAGER_BACKUP_KEY` environment
variable, from `--key-file <path>`, or from a hidden prompt, never from a command-line argument.

### Consistency levels

| Level | Meaning |
| --- | --- |
| `cold` | NanoClaw was stopped. Everything is from the same instant. |
| `quiescent` | NanoClaw was running but no agent was working on a message. |
| `best-effort` | An agent was working. Each database file is still consistent, but files were not copied at the same instant. |

From the panel, **Create backup** starts the backup in the background and shows how it is going. It first
waits (up to 60 seconds by default, `PANEL_BACKUP_WAIT_SECONDS`) for agents that are in the middle of a turn,
so the copy is as consistent as possible. Agents that are alive but idle do not count. When the wait is over
the backup **goes ahead anyway**; the result says whether it is `quiescent` or `best-effort`. Then the panel
shows the backup's **key, once**: store it before closing the window. A backup of several gigabytes takes
minutes; you can leave the page and come back, and it picks up where things stand (a key that nobody
collected within 15 minutes is dropped and the backup has to be repeated). Only one backup runs at a time.

### Retention and pruning

Backups accumulate in the backups folder (`~/.local/share/nanoclaw-backups/<install>` by default, or
`PANEL_BACKUP_DIR` / `MANAGER_BACKUP_DIR`). The panel can delete single backups; to keep the newest few
and one per month:

```bash
pnpm exec tsx scripts/manager-backup.ts prune --keep-last 7 --keep-monthly 6
```

Keep copies on **another disk or machine**: a backup next to the data it protects does not protect
against losing the disk. A downloaded or copied `.mbk` file is all you need besides its key.

Backups from the panel need the panel's reauthentication and a person to save the key. For backups
nobody has to start, see [Scheduled backups](#scheduled-backups).

### Scheduled backups

A weekly backup that runs by itself, from a systemd timer of the install's user. Run these in the install
folder, as the NanoClaw user:

```bash
pnpm exec tsx scripts/manager-backup.ts schedule init-key
pnpm exec tsx scripts/manager-backup.ts schedule install --keep 3 --weekday Sun --time 03:30
sudo loginctl enable-linger "$USER"      # once: lets the timer run without a login
```

- **The key.** Nobody is there to save a different key each week, so scheduled backups share **one key of
  their own**. `init-key` creates it, prints it **once** (store a copy in a password manager) and keeps it in
  `~/.config/nanoclaw/scheduled-backup.key`, readable by you only, outside the backups folder. Anyone who has
  that key and a backup can open the backup, so if a backup leaves this machine, take the key's copy with
  you separately. Without the key a scheduled backup cannot be opened, so losing it loses them all.
  `init-key` never replaces an existing key.
- **What a run does.** It waits up to five minutes for agents that are in the middle of a message, then
  backs up anyway (the backup says whether it was `quiescent` or `best-effort`), reads the new backup through
  once with the key (one that cannot be opened is found now, not on the day it is needed), then deletes scheduled
  backups beyond the newest `--keep`. **Manual backups are never deleted by it.** It refuses to start when the
  disk is too full for another backup, and keeps the older ones if a new one fails.
- **When it fails.** With the voice channel installed, the phone gets an alert in the NanoVoice app saying
  what went wrong (the disk full, the key missing, a backup that does not verify). Without it, look at the
  journal (below) or at the date of the last scheduled backup on the panel.
- **When.** The time is the machine's local time, with up to ten minutes of random delay. If the machine
  was off at that time, the backup runs at the next start (`Persistent`).
- **Look at it.** `schedule status` shows the key, the timer, the next run and the scheduled backups kept.
  The log of a run is in the journal: `journalctl --user -u nanoclaw-backup-<install>.service`.
  The panel marks scheduled backups with a *Scheduled* label.
- **Restore.** Use the scheduled key like any other: `restore <id> --key-file
  ~/.config/nanoclaw/scheduled-backup.key`, or paste it from the password manager on another machine.
- **Disk space.** Each backup is about the size of the install's data. With `--keep 3` plan for four
  copies at the moment a new one is being written. Copy backups to **another disk or machine** too.
- **Stop it.** `schedule remove` removes the timer and leaves the key file and the backups.

### Restoring a backup

Restoring is **terminal-only** and needs NanoClaw **stopped**: it replaces the data the running host is
using. Stop the service and the agent containers first, as in
[Starting and stopping NanoClaw](#starting-and-stopping-nanoclaw), then:

```bash
pnpm exec tsx scripts/manager-backup.ts list
pnpm exec tsx scripts/manager-backup.ts restore <id>
```

The command asks for the key, authenticates the whole file before touching anything, prints what it
will do, and asks you to type `RESTORE`. Then it:

1. unpacks into a staging area next to the live data;
2. swaps `data/`, `groups/` and `store/` by moving their contents (a symlinked or mounted folder keeps
   its identity), keeping the old state for rollback;
3. writes `.env`, keeping this machine's own `ONECLI_*`, `NANOCLAW_GATEWAY_PROVIDER`, `PANEL_*` and
   `no_proxy` settings;
4. prepares the database for a clean start: sessions marked stopped, host leases and session claims
   cleared, derived image tags cleared.

Facts to know:

- A backup **older** than the installed code is restored, and NanoClaw applies the newer migrations at
  its next start. A backup **newer** than the installed code is refused: update NanoClaw first.
- This install's own upgrade marker is kept, so the startup check does not trip.
- **The gateway selection.** If this machine has no credential gateway selected in `.env` (an install
  that did not finish its setup) and the backup's gateway skill is installed here, the restore sets
  `NANOCLAW_GATEWAY_PROVIDER` to the backup's value and says so. A machine that already selects a
  gateway keeps its own choice; if it differs from the backup's, the restore warns.
- **Credentials to enter again.** Gateway credentials are not in a backup, but their **names** are
  (never the values). The restore lists the ones this machine does not have yet, for example
  `OpenCode openai, Anthropic`; enter them again in the panel (Model page) or with the gateway's own
  tools. A backup made while the gateway could not be asked has no list.
- **Only the known settings files are restored** from `~/.config/nanoclaw` (the mount and sender
  allowlists; the machine's identity files only with `--machine-identity`). The restore prints which it
  replaced and which it left alone, and it never writes `scheduled-backup.key`. Review a replaced
  `mount-allowlist.json` before starting: it decides which folders agent containers may see.
- **Links.** A restored `data/`, `db/`, `env/` or `config/` tree may only hold links that stay inside it;
  `groups/` and `store/` may hold any link (agents' own environments), and nothing in a restore follows
  them. Run restores as the install's user, not as `root`.
- **One at a time.** A restore, a rollback or a commit takes a lock; a second one started meanwhile is
  refused (`restore_in_progress`). Transaction ids are checked (`YYYYMMDDTHHMMSSZ-xxxxxx`).
- **If it is interrupted.** The journal is written before each step. A crash leaves a transaction in the
  state `swapping`: `commit` refuses it and `rollback <transaction>` puts the previous state back from the
  copies kept on disk, without deleting anything until the originals are back. If the automatic rollback
  itself fails you get `rollback_failed` and the transaction stays: fix the cause (permissions, disk) and
  run `rollback <transaction>` again.
- Everything newer than the backup (messages, memory, tasks) is replaced. The rollback copy is the only
  way back.
- Agent groups whose container image was customised are listed; rebuild them with
  `ncl groups restart --id <group> --rebuild`.

Start NanoClaw ([how](#starting-and-stopping-nanoclaw)) and check that it works. Then either keep the result, or
stop NanoClaw again and undo it
(a rollback refuses to run while the host or an agent container is running):

```bash
pnpm exec tsx scripts/manager-backup.ts commit <transaction>     # keep it: delete the rollback copy
pnpm exec tsx scripts/manager-backup.ts rollback <transaction>   # with NanoClaw stopped: put everything back
```

The transaction id is printed by `restore`. If the restore fails part way, it rolls itself back. After
`commit` or `rollback` only the last transaction's small journal stays in `.manager-backup-txn/`, so that
repeating the command can say what already happened.

### Rehearsal restore

`restore <id> --rehearsal` restores a copy that **cannot act as the original**. Use it to test a backup on
a second machine while the first is still running, without two installs answering the same chats. It:

- keeps only a short allowlist of `.env` settings (the time zone, log level, container resource limits and
  image names, the model settings) and drops anything that looks like a token, password, key, cookie or
  credentialed URL (it prints the names it dropped);
- does not restore channel stores, channel login files or the machine's identity;
- leaves out the whole voice channel: no `VOICE_*` setting (so no token, and the channel does not start) and no
  wake-up address for the phone, so a rehearsal can neither accept the phone nor wake it;
- marks pending tasks as paused, closes every pending or in-flight chat message, and marks undelivered
  replies as not deliverable, so a rehearsal host with a working channel has nothing to send.

Conversation history, memory and the agents' files are kept. To go live afterwards, do a normal
restore (or reinstall the channels' credentials yourself).

### Moving to another machine

1. On the old machine: create a backup (cold, with NanoClaw [stopped](#starting-and-stopping-nanoclaw), if you
   can) and save the key.
2. On the new machine: install NanoClaw, the gateway, the provider and both manager skills, plus the
   channel skills the backup used (the restore warns about missing ones). Re-enter the gateway
   credentials.
3. Copy the `.mbk` file into the new backups folder (or pass its path to `restore`).
4. Run a [rehearsal restore](#rehearsal-restore) first, check the agents, then restore for real with
   the old machine stopped, so that two installs never talk to the same accounts.

## The phone app

[NanoVoice](https://github.com/olac-acul/nanovoice) is an Android voice assistant that uses this install as its
brain. It talks to NanoClaw through the **voice channel**, which comes from the `add-voice` skill of this
repository: a WebSocket that streams the agent's replies to the phone, lets the agent run actions on it (timers,
alarms, calendar changes with approval on the phone, music, notes, photos) and is protected by a token.

### Setting it up

Everything that changes the install's structure is done from a terminal, once:

```bash
pnpm exec tsx scripts/voice-setup.ts enable --bind <address the phone reaches>
bash setup/lib/restart.sh                      # restart NanoClaw
pnpm exec tsx scripts/voice-setup.ts wire
```

Then pair the phone: on the panel's [Phone page](#the-phone-page), **Pair the app with a QR code**, and in the app's
settings, *Collegamento*, *Scansiona il QR del pannello*. Without the panel, `pnpm exec tsx scripts/voice-setup.ts pair`
prints the address and the token to type into the app's advanced connection details.

The skill's own documentation explains the choices: which agent answers (one you already have, which shares its memory
and tools with the app, or a separate one for the app alone) and which address to listen on (a VPN or private
network the phone reaches, never every address of a machine that faces the internet).

### The Phone page

- **App** shows whether the phone is connected now, since when and in which language, or when it last was.
- **Voice channel** shows whether the channel is listening. If the setting in `.env` and the running channel differ
  (you turned it on or off, and NanoClaw has not restarted since) the page says a restart is needed.
- **Address for the app** is what to enter in the app. If the channel listens on this machine only, or on every address,
  the page says so instead and tells you what to change (`VOICE_BIND_HOST`).
- **Answers from agent** is the agent the channel is wired to. It says so when there is none yet.
- **Wake-up push** says whether the app has registered a place where the server can wake it when it is off.
- **Pair the app with a QR code** (after you confirm your password) shows a code that the NanoVoice app scans from
  its settings (*Collegamento*, *Scansiona il QR del pannello*): it fills in the address and token for you. The code is **not the token**: it is a
  one-time pairing code that works for five minutes, for one app, and the server keeps only its hash. Five wrong tries
  cancel it, and making another cancels the first. The page closes the code by itself when the app has paired, and
  shows when and which phone paired last. Pairing needs the channel to be running, a token and an address the phone
  can reach (see **Address for the app**).
- **Make a new token** creates a new token, stores it and shows it **once**; nobody can read it again afterwards, here
  or anywhere else in the panel. Use it when you first set up, when the token may have leaked, or when you lose a
  phone. It ends the app's current connection at once (the channel checks the token at every login and notices when
  it changes), and the app has to be given the new one. You are asked for your password again first.
- **Turn the channel on / off** changes `VOICE_ENABLED` in `.env`. It needs a token to turn on, and takes effect the next
  time NanoClaw starts.

### Security

The token is a password for the agent and for the phone's actions: anyone who has it can talk to the agent the
channel is wired to, with that agent's memory and tools. A plain `ws://` address sends the token in clear text, which is
why the app accepts it only on a private network with a VPN up; elsewhere use a TLS proxy and `wss://`. The status the
channel shares with the panel (`data/voice-status.json`) holds no secret. The pairing code is exchanged with `POST /pair` on
the voice channel's own address, over the same transport as the rest (plain `ws://`/`http://` only on a private network
or VPN), and a refusal looks the same whether the code was wrong, expired or never made.

## Terminal-only tasks

These are deliberately not in the panel. Each is a short recipe; all commands run in the NanoClaw install
folder as the NanoClaw user.

| Task | Where |
| --- | --- |
| Start, stop or restart NanoClaw | [Starting and stopping NanoClaw](#starting-and-stopping-nanoclaw) |
| Create the administrator, or get a new setup code | [Create the administrator](#create-the-administrator) |
| Forgot the password, locked out, sign everyone out | [Forgotten password](#forgotten-password) |
| Store or change a model provider's API key (also possible in the panel) | [API keys](#api-keys) |
| Restore a backup, roll back a restore | [Restoring a backup](#restoring-a-backup) |
| Test a backup on another machine | [Rehearsal restore](#rehearsal-restore) |
| Prune old backups | [Retention and pruning](#retention-and-pruning) |
| Back up every week without a person | [Scheduled backups](#scheduled-backups) |
| Open the panel to the network or enable HTTPS | [HTTPS and network access](#https-and-network-access) |
| Add channels and agents | [Channels and agents](#channels-and-agents) |
| Update NanoClaw | [Updating NanoClaw](#updating-nanoclaw) |
| Rebuild an agent's image | [Rebuilding agent images](#rebuilding-agent-images) |
| Uninstall | [Removing the skills](#removing-the-skills) |

### Starting and stopping NanoClaw

NanoClaw runs as a service of the NanoClaw user (a `systemd --user` unit on Linux, a launchd job on macOS). Its name
ends with eight characters made from the install folder's path, so it is not the same on two machines: the commands
below work it out. Run them in the install folder, as the NanoClaw user:

```bash
source setup/lib/install-slug.sh
unit="$(systemd_unit)"                                  # nanoclaw-v2-<8 characters>

bash setup/lib/restart.sh                               # restart, and wait until it answers again
systemctl --user status "$unit"                         # running or not, and the last lines of its log
systemctl --user stop "$unit"                           # stop
docker ps -q --filter "label=nanoclaw-install=${unit#nanoclaw-v2-}" | xargs -r docker stop   # and the agents
systemctl --user start "$unit"                          # start again
```

Stopping the service does **not** stop the agents' containers: they keep running on their own. Whatever
needs NanoClaw *stopped* (a restore, a rollback, a `cold` backup) needs the containers stopped too, which the
`docker ps … | xargs -r docker stop` line does for this install only. Starting the service again starts the agents
when they are next needed.

On macOS `launchctl bootout gui/$(id -u)/$(launchd_label)` stops the job and `bash setup/lib/restart.sh` starts it
again. A NanoClaw started by hand in a terminal (no service) stops with Ctrl-C.

Restarting signs every browser out of the panel and interrupts the answers agents are writing; it takes a few
seconds.

### Forgotten password

From a terminal on the machine:

```bash
pnpm exec tsx scripts/manager-panel.ts reset-password   # asks twice, hidden; signs everyone out
pnpm exec tsx scripts/manager-panel.ts unlock           # clear the lock after too many wrong passwords
pnpm exec tsx scripts/manager-panel.ts revoke-sessions  # sign every browser out
pnpm exec tsx scripts/manager-panel.ts status           # address, administrator set up?, failed logins
```

Whoever can run these has the same access as the NanoClaw user, so this is the recovery path and also
the reason to keep the machine itself protected.

### Channels and agents

The panel shows the channels that are installed and the agents that exist; it does not create them.
Use upstream's tools: the setup wizard, `/manage-channels`, `/add-telegram`, `/add-signal` and the other
`/add-*` skills in Claude Code, `scripts/init-first-agent.ts`, and the `ncl` command-line tool
(`bin/ncl groups ...`). Follow upstream's documentation for those. After installing a channel skill,
restart NanoClaw (`bash setup/lib/restart.sh`); the new channel shows on the panel's Overview.

### Updating NanoClaw

Use the update command of this repository. It drives upstream's own transactional updater (staging copy,
snapshot, migrations, health check, automatic way back) and adds what that updater cannot know about the skills here.
Run it as the user that owns the install, from a checkout of this repository, in two steps:

```bash
node scripts/update-install.mjs prepare --install ~/nanoclaw      # changes nothing that runs
node scripts/update-install.mjs cutover --install ~/nanoclaw      # the step with downtime; it asks first
```

`prepare` first checks that NanoClaw's upgrade record matches the install (it stops, changing nothing, if not); lists
and commits the install's local changes as one baseline commit, because upstream's updater needs a clean tree, and
writes the upgrade record for that commit; prepares the update in a separate copy (by default the newest stable
release; `--channel edge` follows upstream's `main`); settles a merge that conflicts only in lock files by rebuilding
them; refreshes in the copy the skills of this repository that the install has (all of them, `add-signal-number`
included, and no others), puts the panel's import line in its place and checks that each skill's changes to core files
still fit; then builds and runs the whole test suite there. Whatever fails, the install keeps running as it was (with at most that baseline commit). If
the merge conflicts in anything else, it stops and says where: resolve the conflicts in that copy and commit the merge
there, then `node scripts/update-install.mjs resume --install ~/nanoclaw` goes on from there (refresh, tests), or
`abandon` drops the update.

`cutover` stops the service and the agents' containers, rebuilds the image if upstream's change needs it, and starts
again; plan for several minutes without the assistant. Then it rewrites the voice section of the agents'
instructions where it is in use, as a newer `add-voice` may have changed it. If the release asks for the OneCLI gateway to be moved to
a pinned version (a security fix, for example), it does that too with a database dump first, as upstream's guide
says. Any other requirement stops it with the text, to be done by hand or with upstream's `/update-nanoclaw`.
`status` shows what is prepared and `abandon` drops it. Create a backup first (panel or terminal); the update also
leaves a git tag and a snapshot of `.env`, `data/`, `groups/` and `store/` for the way back.

Needs `jq` (upstream's tests use it). Everything runs with `umask 022`: some of upstream's tests depend on it, and a
normal login has 002. A host started by hand (not as a service) is not restarted by upstream's updater: stop it
before `cutover`; the command starts it again.

**Only the skills changed** (NanoClaw has no newer release, so `prepare` says there is nothing to do): update this
repository's checkout and apply them again.

```bash
cd ~/skills-for-nanoclaw && git pull
node scripts/install-skills.mjs --install ~/nanoclaw
```

The skills the install has are refreshed, and only those (their files and dependencies replaced), then checked,
built and tested; the others are named, to add with `--skills`;
the voice section of the agents' instructions is rewritten where it is in use; the result is committed, the upgrade
record is written for that commit, and NanoClaw restarts, a few seconds without the assistant. Skill files that an
earlier run left uncommitted go into the same commit. If the install had other uncommitted changes, nothing is
committed and the script lists them and says what to do (commit, then `pnpm exec tsx scripts/upgrade-state.ts set`). If a test fails it stops before the commit and the restart, and the
install keeps running the previous build: `git status` in the install shows what changed, and
`git checkout . && git clean -fd -- src container scripts .claude` undoes it, new files included.

### Rebuilding agent images

Agent groups can have a customised container image (extra packages). Images are not part of a backup.
After a restore, or when you change a group's packages:

```bash
bin/ncl groups restart --id <group-id> --rebuild
```

### Removing the skills

Each skill has a `REMOVE.md` that lists exactly what to undo: delete the copied files, delete the one
import line from `src/modules/index.ts`, rebuild. Remove the panel before the backup skill (the panel
uses the backup library). Your backups and the `data/manager-panel/` folder (password hash, audit log)
are yours to delete.

## Security model

- One administrator. The password is hashed with scrypt (memory-hard) and never stored or logged.
- Wrong passwords: five free per address, then a growing lock for that address (it clears when the
  service restarts, and lasts an hour at most); an overall ceiling of 50 failures an hour, kept across
  restarts, stops floods. At most three password checks run at once (each costs about 128 MiB), the rest
  are told to retry.
- Sessions are server-side, in memory (a restart signs everyone out), with an unguessable 256-bit
  token in an `HttpOnly`, `SameSite=Strict` cookie. Over plain HTTP the cookie name carries the port
  (`manager_panel_<port>`), because browsers share cookies between ports of the same host name; HTTPS
  uses the stricter `__Host-` name. A duplicate cookie is refused rather than guessed at.
- Every request must carry a local `Host`; cross-site requests are refused; every state change needs
  the CSRF token **and** an `Origin` equal to the panel's own.
- Sensitive actions need the password again within the last five minutes.
- Connections from public internet addresses are refused unless `PANEL_ALLOW_PUBLIC=true`. The panel
  decides who may connect, and how often, from the address of the TCP connection it sees. **Behind a
  reverse proxy that address is always the proxy's**, so the "private network only" check and the
  per-address limits then apply to the proxy and not to your visitors; the same is true of a router that
  forwards a port. Do not rely on them in that setup: restrict access at the proxy (allowed networks,
  authentication) and keep the panel bound to the proxy's interface. The panel does not trust
  `X-Forwarded-For`, on purpose.
- Responses are built field by field: no credentials, no filesystem paths, no log lines, no internal
  ids (agents are shown under keyed hashes). Error responses carry a code and a request id only.
- State changes are audited (time, action, status, request id; never bodies) in
  `data/manager-panel/audit.jsonl`.
- Backups are encrypted with AES-256-GCM in authenticated chunks; a wrong key, a changed bit, a
  truncated, extended or reordered file is rejected. A manual backup's key never touches the disk of the
  machine; the panel hands it only to the session that started the backup, once. Reading a backup is
  bounded by the sizes its manifest declares, so a crafted file cannot fill the disk or memory, and it is
  fully authenticated before anything in the install is touched.
- The model endpoint is checked before it is saved: private and local addresses are allowed over plain
  HTTP (including IPv6 literals such as `http://[fd00::1]:8000/v1`), anything public needs HTTPS, and
  cloud metadata addresses (including `100.100.100.200` and `fd00:ec2::254`) and special ranges (link-local,
  multicast, NAT64, 6to4, Teredo, the benchmarking range) are refused. The check connects to the address
  it validated and does not follow redirects. The stored URL is resolved again when the agents use it,
  outside the panel's control, so a name that later resolves somewhere else (DNS rebinding) is not
  caught: use an IP address or a name you control. Do not set `NODE_USE_ENV_PROXY=1`, or other proxy
  variables, for the panel's process: they bypass the address pinning of the check. Model names offered
  from a remote server are filtered to the plain name pattern.
- The panel runs with the NanoClaw user's privileges.

## Troubleshooting

| Symptom | Cause and fix |
| --- | --- |
| NanoClaw prints *upgrade tripwire* and stops | The tree changed outside setup. See [After installing: the upgrade check](#after-installing-the-upgrade-check). |
| No panel, log says *did not start* | The log line names the cause: port in use (`PANEL_PORT`), unreadable certificate files, invalid setting. NanoClaw itself keeps running. |
| Panel opens but says *host_not_allowed* (421) | The address uses a name that is not local. Add it to `PANEL_ALLOWED_HOSTS`. |
| *network_not_allowed* (403) | The request came from a public internet address. Intended; see [Security model](#security-model). |
| *origin_mismatch* | Behind a proxy or with a different name than expected: set `PANEL_PUBLIC_ORIGIN`. |
| Cannot sign in, *login_throttled* | Too many wrong passwords from this address (or, rarely, from everywhere). Wait, [restart the service](#starting-and-stopping-nanoclaw) to clear the per-address lock, or run `scripts/manager-panel.ts unlock` for the overall one. |
| *login_busy* (429) | Three password checks are already running. Try again in a second. |
| *setup_in_progress* (409) | The first-run setup was submitted twice at once; one of them went through. |
| *Create backup* says a key is pending (*backup_key_pending*, 409) | A backup finished in another session and nobody has collected its key yet. Use that session, or wait 15 minutes. |
| A restore says *restore_in_progress* or *rollback_failed* | Another restore, rollback or commit is running or crashed (remove a stale lock only if the process is gone); see *If it is interrupted* in [Restoring a backup](#restoring-a-backup). |
| *Create backup* seems stuck on the first phase | It is waiting for agents that are in the middle of a message, up to `PANEL_BACKUP_WAIT_SECONDS`, then it carries on. The progress bar and the file count show when it is packing. |
| Agents fail with *Missing key limit.output* | An old panel version wrote a context limit without an output limit; apply the model once more from the current panel. |
| Agent answers nothing, container log says no `<message>` blocks | The model does not follow NanoClaw's reply format. Use a model that follows instructions. |
| After a model change an agent still uses the old one | Its restart failed (look in the host log for *Failed to stop session*). Run *Restart* again, or `docker rm -f` the stuck container. |
| *Provider credentials need the OpenCode and OneCLI skills installed* | The helper that stores keys is built on `add-opencode` and `add-onecli`. Install them, then apply the panel skill again. |
| *The credential gateway is not reachable* | OneCLI is not running. Check it (`docker ps`) and the `ONECLI_URL` in `.env`. |
| The ChatGPT sign-in shows no page and code | Docker is not available to the NanoClaw user, or the agent image is missing. Build it (`./container/build.sh build`) and retry. |
| Apply says *credential_missing* | The credential for that provider is not stored yet. Save the key or sign in first. |
| Restore refuses: *host_running* | NanoClaw is still running. Stop it first. |
| Restore refuses: *backup_newer* | The backup was made by newer code. Update NanoClaw, then restore. |
| Restore warns: *not installed on this host* | The backup used channels or a gateway this install lacks. Install those skills before starting. |
| Verify says *wrong key, or the backup is damaged* | Wrong key or a damaged file. The two cannot be told apart by design. |
| Model check: *Could not reach the endpoint* from a server on the same machine | Use the Docker bridge address, and make the server listen on it. See [Connecting an endpoint](#connecting-an-endpoint). |

When asking for help, include the NanoClaw log lines around the problem and the request id shown in
the error (never the key, the password or the contents of `.env`).

## Reference

### Settings

All optional, in the install's `.env` (or the environment).

| Setting | Default | Meaning |
| --- | --- | --- |
| `PANEL_ENABLED` | `true` | `false` turns the panel off. |
| `PANEL_BIND` | `127.0.0.1` | Address to listen on. `0.0.0.0` for all interfaces. |
| `PANEL_PORT` | `3200` | Port. |
| `PANEL_PUBLIC_ORIGIN` | unset | The exact origin browsers use when behind a proxy, such as `https://panel.example.org`. |
| `PANEL_ALLOWED_HOSTS` | unset | Comma-separated extra host names accepted. |
| `PANEL_TLS_CERT`, `PANEL_TLS_KEY` | unset | PEM files to serve HTTPS directly. Set both or neither. |
| `PANEL_ALLOW_PUBLIC` | `false` | `true` accepts connections from public internet addresses. Not recommended. |
| `PANEL_BACKUP_DIR` | `~/.local/share/nanoclaw-backups/<install>` | Where the panel keeps backups. |
| `PANEL_BACKUP_WAIT_SECONDS` | `60` | How long a backup waits for busy agents before going ahead anyway. |
| `MANAGER_BACKUP_DIR` | `PANEL_BACKUP_DIR`, else as above | Backups folder for the terminal tool and the weekly timer. |
| `MANAGER_BACKUP_KEY` | unset | The key for the terminal tool (prefer `--key-file` or the prompt). |

### Terminal commands

```text
scripts/manager-backup.ts create [--machine-identity]
scripts/manager-backup.ts list
scripts/manager-backup.ts verify <id|file>
scripts/manager-backup.ts restore <id|file> [--rehearsal] [--machine-identity] [--yes]
scripts/manager-backup.ts commit <transaction>
scripts/manager-backup.ts rollback <transaction>
scripts/manager-backup.ts prune [--keep-last N] [--keep-monthly N]
scripts/manager-backup.ts schedule init-key | install [--keep N] [--weekday Sun] [--time HH:MM] | status | remove
scripts/manager-backup.ts scheduled [--keep N]        (what the timer runs)
        (all accept --dir <folder> and --key-file <path>)

scripts/manager-panel.ts setup-code | reset-password | revoke-sessions | unlock | status
```

Run them as `pnpm exec tsx scripts/<name>.ts ...`.

Options can be written `--keep 3` or `--keep=3`. An unknown option, or an option that needs a value and has
none, stops the command with an error instead of being ignored (a typo such as `--rehersal` must never
turn a rehearsal into a real restore). `prune` wants whole numbers: `--keep-last` 1 or more,
`--keep-monthly` 0 or more. A `--key-file` that other users can read gets a warning; keep it at mode 0600.

### Files and folders

| Path | What |
| --- | --- |
| `data/manager-panel/` | Panel state, private (mode 0700): password hash, login lock, audit log, identifier key, model-change journal. Included in backups. |
| `~/.local/share/nanoclaw-backups/<install>/` | Backups (`<id>.mbk`) and their small description files (`<id>.meta.json`). |
| `.manager-backup-txn/` inside `data/`, `groups/`, `store/` | Rollback copies during a restore; removed by `commit` or `rollback`. |
| `src/modules/manager-backup/`, `src/modules/manager-panel/` | The skills' code. |

### HTTP API

For the curious or for scripting. Everything is under `/api/v1`, JSON, `Cache-Control: no-store`.
State-changing calls need the cookie, the `X-CSRF-Token` header and an `Origin` equal to the panel's.

| Method and path | Needs password again | What |
| --- | --- | --- |
| `GET /health` | no | `{"status":"ok"}`, no session needed |
| `GET /setup`, `POST /setup` | no | first-run status; create the administrator |
| `POST /session`, `GET /session`, `DELETE /session` | no | sign in, read session, sign out |
| `POST /session/reauth` | no | type the password again |
| `GET /overview`, `GET /agents`, `GET /channels` | no | read |
| `POST /agents/{id}/restart` | no | restart an agent |
| `GET /model` | no | current model settings |
| `POST /model/preflight` | no | check a provider choice (`kind`: `compatible`, `chatgpt` or `claude`); `images` (true or false) is the image choice, and the answer's `image_support` is what the endpoint says |
| `POST /model/apply` | yes | apply it to all agents |
| `GET /credentials` | no | which provider credentials are stored (booleans) |
| `POST /credentials/claude`, `POST /credentials/openai-key` | yes | store a key or token; nothing is returned |
| `DELETE /credentials/claude`, `/openai-key`, `/chatgpt-login` | yes | remove a stored credential; refused with 409 while in use |
| `POST`, `GET`, `DELETE /credentials/chatgpt/login` | start: yes | ChatGPT device sign-in: start, poll for page and code, cancel |
| `GET /phone` | no | the phone app's state: connection, address, whether a token is set (never the token) |
| `POST /phone/token` | yes | make a new token; it is returned once |
| `POST /phone/pairing`, `DELETE /phone/pairing` | start: yes | make the pairing QR code (returned once, as rows of 0 and 1) or cancel the waiting one |
| `POST /phone/enabled` | yes | turn the voice channel on or off (`{"enabled": true}`); takes effect at the next start |
| `GET /backups` | no | list |
| `POST /backups` | yes | start a backup in the background (`202`); `force` is ignored |
| `GET /backups/job` | no | progress of the backup; once it is done, its key, one time only |
| `POST /backups/{id}/verify` | no | verify with a key |
| `GET /backups/{id}/download` | yes | the encrypted file |
| `DELETE /backups/{id}` | yes | delete |

## Known limits

The known limits, and what has and has not been tested, are kept in one list for the whole repository:
[the project's status page](https://github.com/olac-acul/skills-for-nanoclaw/blob/main/docs/STATUS.md#known-limits).
