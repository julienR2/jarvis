# The agent's sandbox, and connectors it can use without holding them

Status: design, not started. Written 2026-12-04, after a first attempt was
rolled back (see "What the first attempt taught us"). In account stacks the
second problem is solved since, by the fallback of section 2 (our own proxy):
"Connector secrets" in `accounts.md`.

Two problems, one design:

1. **The agent can't install what a task needs** (ffmpeg for a transcription,
   say): it runs as an unprivileged user in the engine container, next to
   Jarvis's own state. Root there would be root next to everything precious.
2. **The agent holds every connector's secret.** A skill reads the values from
   `/internal/connectors/<id>` into its shell. Whatever the agent holds, a page
   or an email that manages to steer it holds too — and can carry it away and
   keep using it elsewhere, for as long as the secret stays valid.

The first is solved by moving the agent into a machine of its own. The second
is not solved by that at all: a sandbox protects the host from the agent, not
the agent's secrets from an attacker steering it. It needs a broker.

## What others do

The same pattern shows up in the hosted and open assistants we looked at
(Claude Code on the web and its local sandbox, OpenClaw's secret egress proxy,
Hermes Agent's credential filtering, the auth brokers):

- **The secret lives in a trusted process outside the agent's sandbox.** The
  agent holds nothing, or a *placeholder* (a per-run sentinel), or a scoped,
  swappable credential.
- **All of the sandbox's traffic leaves through a proxy**, with no other route
  out. The proxy swaps the placeholder for the real value — in headers,
  cookies, the body — **only toward the hosts that secret is bound to**. A
  placeholder sent anywhere else stays a placeholder (and is worth logging).
  Unmodified `curl`, Python, `git` keep working: the variable just holds a
  sentinel. To see inside HTTPS the proxy terminates TLS with its own CA, which
  the sandbox trusts.
- **What a header swap can't do moves into narrow tools on the trusted side**:
  mail (IMAP/SMTP is not HTTP), minting a token from a password or a private
  key, per-request signatures. Each tool returns data, never the credential.
- **Hiding a secret stops its theft, not its misuse.** A hijacked agent can
  still *use* GitHub through the proxy while it's hijacked. So: approval by a
  person for what can't be undone (sending an email, pushing, a trade, a
  payment), the narrowest scope the provider offers, and readers of untrusted
  content (incoming mail, web pages) without write tools — the "lethal
  trifecta" (private data + untrusted content + a way out) is the thing to
  avoid, not any one of the three.
- **Website logins**: either a trusted layer types a secret the agent knows
  only by name, after checking the page's origin, and redacts it from what
  comes back (browser-use's `sensitive_data`); or a person approves a fill
  (1Password's agentic autofill); or the person logs in themselves and the
  session is kept.

Sources: [Claude Code sandboxing](https://code.claude.com/docs/en/sandboxing),
[Claude Code cloud environments](https://code.claude.com/docs/en/cloud-environments),
[OpenClaw secret egress](https://docs.openclaw.ai/gateway/secrets/secret-store-and-egress),
[Hermes Agent security](https://hermes-agent.nousresearch.com/docs/user-guide/security),
[browser-use sensitive data](https://docs.browser-use.com/customize/agent/sensitive-data),
[1Password and Claude](https://support.1password.com/1password-claude-security/),
[Nango providers](https://github.com/NangoHQ/nango/blob/master/packages/providers/providers.yaml),
[the lethal trifecta](https://simonwillison.net/2025/Jun/16/the-lethal-trifecta/).

## Design

### 1. The sandbox

The Claude CLI and everything it runs move into a `sandbox` container: the
agent is a user with passwordless `sudo`, installs what it needs, and its home
persists (packages installed with apt are recorded and replayed after a
recreate). It holds no Jarvis source, no database, no key. Limits on CPU,
memory and processes. The engine drives it through a small manager that is the
only holder of the Docker socket.

Rules learned the hard way:

- **Parity before isolation.** The sandbox must reach what the engine reaches
  today (the `homelab` network and the services on it, by the names the
  scripts use) and have what the engine image has (Chromium, Python…). Every
  destination is then declared rather than inherited, which is also what the
  egress proxy needs.
- **Tested with the real routines**, not with checks of our own: a staging
  instance with a copy of the data runs each routine once and is compared with
  production.

### 2. The broker: placeholders + a host-bound egress proxy

**First choice: Claude Code's own.** The CLI Jarvis runs has it built in
(`sandbox.credentials` with `mode: "mask"`, `network.tlsTerminate`,
per-secret `injectHosts`; v2.1.221+, ours is 2.1.322). It masks environment
variables and files for sandboxed Bash, and substitutes them only toward the
listed hosts. Mask entries are honoured only from user, managed or `--settings`
scope, which the agent can't write. See "Experiments" for where it stands.

**Fallback: our own proxy, same shape.** Placeholders generated per run, each
bound to its hosts, fail closed for an unmapped one, the sandbox's only way
out, rewrite after logging so the log only ever holds placeholders.

Either way the skills barely change: their variables hold sentinels.

### 3. Connectors: kinds and instances

Jarvis supports **connector kinds**; anyone adds **instances** of a supported
kind from the UI, as today. A kind that isn't supported needs code once — then
it is there for everyone.

| Kind | How it works | Examples |
|---|---|---|
| **Key or token in a header / cookie / basic auth / body** | placeholder swapped by the proxy toward the connector's hosts | GitHub, Slack, Linear, Notion, ElevenLabs, most REST APIs with a key; Copyparty (cookie); PocketBase (password in the login body) |
| **OAuth through a broker** | the broker (One today; Nango or similar) holds and refreshes the tokens; the agent calls the broker's tools or proxy | Google Calendar, Gmail, Google Docs… |
| **Values** (open) | the agent's own code with the secret, helpers for the network | mailboxes over IMAP/SMTP, a crypto exchange (signs each request), an open-banking API (signs a token with a private key) |
| **Website login** | see 5. | a school portal, a booking site, a bank's website |

Moving Google and mail to a broker also fits a multi-person Jarvis better: the
broker does the OAuth dance per person.

Why some secrets can't be swapped by a proxy: a password or an API key is
*sent* as-is, so a proxy can replace it on the way out. A private key is never
sent — it is used to *compute* something (a signed token, a signature over the
request) inside the program that holds it. With a placeholder in its place the
signature is simply wrong. So the signing has to happen where the key is: in
a broker, or in a Jarvis adapter.

Per-connector settings: its hosts (done: `hosts` on each connector, set in
Settings → Connectors with a one-click suggestion from the service's name and
its address fields; the agent can't change it; a connector with hosts is the
one the sandbox masks), whether routines (crons, webhooks) may use
it or only conversations a person started, and whether apps may use it.

### 4. Mail — decided: open

No mail adapter. Anyone should be able to say "connect to my mail server" and
have it work, so the agent writes its own IMAP/SMTP code with the mailbox's
values (`access: "values"` — a proxy can't see inside IMAP or SMTP to mask
them). The platform only removes the friction: in the sandbox, the web proxy
decrypts and only carries web requests, so raw TCP goes through its SOCKS
side, and `connectors/sandbox_net.py` gives drop-in `IMAP4_SSL`, `SMTP`,
`SMTP_SSL` and `create_connection` that use it (a no-op elsewhere). Tested:
IMAP and SMTP logins to Gmail from the sandbox.

What a strict adapter would add — the password out of reach, sending behind
an approval — comes later from a broker that carries mail, not from code of
our own. Sending still deserves the person's eyes; the draft card is how the
agent asks.

### 5. Browser and website logins

Preferred: **the person logs in, the session is kept.** The agent opens the
page in a browser view inline in the chat (full screen if needed), the person
types their credentials there themselves, and the cookies stay in *their*
browser profile. The password never passes through Jarvis. Jarvis already
proxies a live browser view (Settings › Browser), so this is close.

Later, for unattended logins: secrets typed by name by a trusted layer in front
of the browser tool, after an origin check, redacted from what comes back.

With several people, one shared Chromium is not acceptable: each person gets
their own persistent profile (their own browser container, or their own
persistent context), asleep when unused.

### 6. Policy

- Approval by a person for irreversible actions: sending mail, pushing to a
  protected branch, trades, payments.
- Sensitive connectors only on runs a person started, never on routines,
  unless allowed per connector.
- A log of what went through the proxy (placeholders only).

### 7. Adding a connector without pasting the key into the chat

People will paste keys into the chat; the right path has to be as easy.

- **A secret card.** When a service needs credentials, the agent calls a tool
  (`request_connector`: the service, the fields, where to get the key, the
  hosts it goes to). The chat shows a card — a link to the key's page, a
  password field, the hosts — and what's typed there goes straight to the
  backend, which creates the connector, masked. The agent gets back the
  variable's name, never the value. (MCP's URL-mode elicitation and
  "authorization at tool-call time" in the auth brokers are the same idea.)
- **A key pasted anyway.** The agent never retypes it: a tool tells the
  backend "store the secret from message X as a connector"; the backend reads
  it from the stored message, creates the connector, and masks the value in
  the stored message. The model saw it once in that session; every later
  session and routine goes through the masked connector.
- **Hosts are confirmed by the person**, prefilled from a table of known
  services — never decided by the agent alone, or a steered agent could bind a
  key to a host it controls and the proxy would deliver it there.
- **Later, a catalogue**: once a broker carries the OAuth side (One on a paid
  plan, Nango, or our own), "connect me to X" offers the catalogue's services
  first, and the card only for the rest.

### 8. Skills, routines and scripts per person

| | Written by | Lives in | Seen by |
|---|---|---|---|
| Built-in skills | Jarvis's code | the repo, read-only | everyone |
| Personal skills | the person's agent (`/internal/skills`, which refuses built-ins) | the person's space | that person |
| Routines, connectors, scripts, memory | the person's agent | the person's database and workspace | that person |

A person never asks for a skill by name; their agent decides that a recurring
task deserves a script, a skill or a routine, in their own space. Sharing one
with others is an explicit later step ("publish", reviewed before it becomes
built-in) — a skill is code and instructions that would run for them.

Scripts are the person's, so moving an existing instance to the sandbox means
migrating its old scripts (the agent does it from the hint `/internal` gives,
or from a one-off instruction); a new person's agent writes them the right way
from the start, from the skills.

### Is it worth it?

The core is cheap and pays at once: Claude Code's sandbox and masking are
built in, transparent for most skills, and keep the long-lived keys (GitHub,
the API keys) out of reach. The rest is staged by need, not built upfront:

1. Sandbox + masking for header and body secrets, helpers for what the
   sandbox's proxy doesn't carry by itself (Chromium, mail) — done on staging.
2. Secret card — before inviting people who aren't the developer.
3. Catalogue through a broker — with several people; it also takes mail and
   OAuth services out of "values".
4. Website logins by name, own proxy — only if a real need shows up.

The rule for each area: pick a side. Open (the agent writes its own code with
the credential; the platform adds helpers and docs) unless a mistake is costly
and a strict path is cheap — then strict, and only strict. Mail and website
logins are open; header and body secrets are strict (masked).

## Plan

1. **Staging instance**: own clone, compose project and port; a copy of the
   main instance's data with every routine paused right after the copy; each
   routine run by hand and compared. Production is untouched until staging
   matches it.
2. **Sandbox with parity** (networks, tools), then the broker: Claude Code's
   mask mode if it runs in our container, otherwise our own proxy.
3. **Connectors by kind**: header kinds first (most of them, skills almost
   unchanged), then broker-backed Google/Gmail, then the adapters.
4. **Browser**: inline login view, per-person profiles.
5. Move the main instance; the others later.

## Experiments

### Claude Code's credential masking in a container (2026-12-04)

**It works.** In a throwaway container built from the engine image plus
`bubblewrap` and `socat`, CLI 2.1.322, with this in `--settings`:

```json
"sandbox": {
  "enabled": true, "failIfUnavailable": true,
  "autoAllowBashIfSandboxed": true, "allowUnsandboxedCommands": false,
  "enableWeakerNestedSandbox": true,
  "network": { "tlsTerminate": {}, "allowedDomains": ["httpbin.org", "postman-echo.com"] },
  "credentials": { "envVars": [
    { "name": "TEST_TOKEN", "mode": "mask", "injectHosts": ["httpbin.org"] }
  ] }
}
```

| Check | Result |
|---|---|
| What the command sees (`echo $TEST_TOKEN`) | a sentinel, `fake_value_<uuid>` |
| Header to the bound host (curl) | the real value arrives |
| Header to an allowed but unbound host | the sentinel arrives — no leak |
| Inside a JSON body (curl) | the real value arrives |
| Python (`urllib`) | works, trusts the session CA by itself |
| Node `fetch` | needs `NODE_USE_ENV_PROXY=1` (undici ignores the proxy otherwise); then works |
| HTTP basic auth (`curl -u`, `git` with the token in the URL) | **not substituted** — the sentinel is base64-encoded inside the header. For git, send the token as a header instead (`http.extraHeader`) |

What the container needed:

- Docker's default seccomp profile blocks bubblewrap's namespaces →
  `seccomp=unconfined` for now (a profile allowing just those calls would be
  tighter).
- The host's Ubuntu policy (`kernel.apparmor_restrict_unprivileged_userns = 1`)
  grants no capabilities in an unconfined process's user namespaces, and the
  host's own `bwrap` profile attaches to the container's `/usr/bin/bwrap` by
  path and hands its children `unpriv_bwrap`, which denies them — so the
  sandbox's nested seccomp step failed (`apply-seccomp: write
  /proc/self/setgroups … CAP_SYS_ADMIN`). Fixed with an AppArmor profile for
  the agent's container only, loaded on the host: Ubuntu's `bwrap` rights, with
  every exec inheriting it (`allow ix /**`) so the host profile doesn't take
  over. Containers opt in with `--security-opt apparmor=jarvis-agent-userns`.

```
profile jarvis-agent-userns flags=(attach_disconnected,mediate_deleted) {
  allow capability, allow file rwlkm /{**,}, allow ix /**,
  allow network, allow unix, allow ptrace, allow signal, allow mqueue,
  allow io_uring, allow userns, allow mount, allow umount, allow pivot_root,
  allow dbus,
}
```

Still to check: Chromium inside the sandbox (its own sandbox needs nested user
namespaces: `allowNestedUserNamespaces`), what the tools other than Bash do
(MCP servers and hooks run unsandboxed), and the proxy's behaviour on large
uploads and streaming.

### On a copy of the main instance (staging, 2026-12-04)

`AGENT_SANDBOX=1` on a staging instance with a copy of the main instance's data
(routines paused, run by hand):

- **Masked**: connectors whose secret goes as-is to known hosts — GitHub,
  Slack, Linear, Notion, ElevenLabs, ImageRouter, Immich, Fathom, Brevo,
  PostHog, Lunch Money, and the self-hosted ones (PocketBase, Copyparty, WAHA).
  Still readable: mailboxes, website logins, connectors that sign, and two
  whose host isn't known.
- **What substitutes where**:
  - HTTPS: everywhere (curl, Python, Node with `NODE_USE_ENV_PROXY=1`).
  - Plain HTTP: needs `allowPlaintextInject` (on — the stack's own networks),
    and then works for curl and Python but **not Node**: Node's fetch sends
    plain HTTP through the proxy as a CONNECT tunnel, which isn't rewritten.
    So the internal secret stays readable, and self-hosted connectors should
    point at their `https://` address where they have one.
  - Basic auth: never (the value is base64-encoded). `git push` therefore
    can't use a masked token; the GitHub skill pushes through the API instead
    (`gh_push.py`: one commit per folder, branches for PRs, Pages), tested with
    a real token.
- **Scripts that read a secret from `/internal`** stop finding it: they must
  read the environment variable. The agent fixed one of them itself from the
  note `/internal` now returns; the thermometer's was fixed by hand. Each one
  is a step of the migration.
- **Routines**: the thermometer refresh and the gallery sync gave the same
  results as on the main instance; the finance refresh synced its banks,
  rebuilt the dashboard, and its Puppeteer crawl ran once Chromium went
  through `browser/sandbox-chrome.cjs` (the proxy's login and the sandbox's
  CA, which Chromium doesn't take from the environment; it also needs to
  write its home directory and to open Unix sockets).
- **Migration of scripts**, per script: read masked fields from the variable
  `/internal` names (`connectors` skill), launch Chromium through the helper,
  and point Node at `https://` addresses. Three scripts on the copy needed it.

## What the first attempt taught us

A first version (sandbox under gVisor, a gateway for the LLM key, One run
engine-side) went live on the main instance and was rolled back the next
morning: routines reached PocketBase by its name on the `homelab` network,
which the sandbox wasn't on, and one crawl needed the Chromium the engine image
has and the sandbox image didn't. Both are parity, not design — hence the
staging instance and the rules in 1. Under gVisor, `sudo` needed
`--allow-suid` and Docker's embedded DNS needed `--network=host`.
