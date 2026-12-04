# The agent's sandbox, and connectors it can use without holding them

Status: design, not started. Written 2026-12-04, after a first attempt was
rolled back (see "What the first attempt taught us").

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
| **Jarvis adapter** | code on the trusted side, narrow tools that return data | non-Gmail mailboxes over IMAP/SMTP, a crypto exchange (signs each request), an open-banking API (signs a token with a private key) |
| **Website login** | see 5. | a school portal, a booking site, a bank's website |

Moving Google and mail to a broker also fits a multi-person Jarvis better: the
broker does the OAuth dance per person.

Why some secrets can't be swapped by a proxy: a password or an API key is
*sent* as-is, so a proxy can replace it on the way out. A private key is never
sent — it is used to *compute* something (a signed token, a signature over the
request) inside the program that holds it. With a placeholder in its place the
signature is simply wrong. So the signing has to happen where the key is: in
a broker, or in a Jarvis adapter.

Per-connector settings: its hosts, whether routines (crons, webhooks) may use
it or only conversations a person started, and whether apps may use it.

### 4. Mail

Reading, searching and drafting are tools on the trusted side (a broker for
Gmail, an adapter for the rest). **Sending is a draft until a person presses
Send** — the review card Jarvis already has (`review_text`) is the start of
that. The recipients shown are the ones the server computed: Reply-To is
attacker-controlled. Untrusted incoming mail is read by a run without write
tools.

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

In a throwaway container built from the engine image plus `bubblewrap` and
`socat`, with `enableWeakerNestedSandbox`:

- Docker's default seccomp profile stops bubblewrap from creating its
  namespaces → needs `seccomp=unconfined` (or a profile allowing them).
- Then the host's Ubuntu policy (`kernel.apparmor_restrict_unprivileged_userns
  = 1`) lets the sandbox create user namespaces but grants no capabilities in
  them, and the sandbox's seccomp step fails: `apply-seccomp: write
  /proc/self/setgroups (nested userns is capability-restricted; caller must
  provide CAP_SYS_ADMIN)`. `allowNestedUserNamespaces` doesn't change it.
- Next step: an AppArmor profile for the agent's container only
  (`flags=(unconfined)` + `userns`, Ubuntu's documented way to grant one program
  user namespaces), loaded on the host — not the host-wide sysctl.
- Still unknown: which variables the sandbox sets so that tools trust its
  per-session CA under `tlsTerminate` (not documented), and whether bodies and
  basic auth are substituted or only headers.

## What the first attempt taught us

A first version (sandbox under gVisor, a gateway for the LLM key, One run
engine-side) went live on the main instance and was rolled back the next
morning: routines reached PocketBase by its name on the `homelab` network,
which the sandbox wasn't on, and one crawl needed the Chromium the engine image
has and the sandbox image didn't. Both are parity, not design — hence the
staging instance and the rules in 1. Under gVisor, `sudo` needed
`--allow-suid` and Docker's embedded DNS needed `--network=host`.
