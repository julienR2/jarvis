# Security

## Reporting a vulnerability

Please report security issues privately rather than in a public issue: open a
[GitHub security advisory](https://github.com/julienR2/jarvis/security/advisories/new)
on this repository.

Include what you found, how to reproduce it, and what an attacker gets. I'll
acknowledge within a few days. This is a personal project, not a funded one —
there's no bounty, but credit in the fix if you'd like it.

## What Jarvis is

Understanding the threat model matters more here than in most self-hosted apps,
because Jarvis is an AI agent with a shell, and the use of whatever credentials you
give it.

**The agent runs without asking permission.** Tool calls aren't gated behind
approval prompts — a cron firing at 7am has nobody to ask. In practice this
means the agent can run commands and use every connector you have configured,
on its own initiative.

**So the boundary is the container, not the prompt.** Anything the agent's
process can read, a prompt-injected turn can read. Jarvis therefore keeps what
matters out of the engine container (where the agent runs) rather than asking
the agent not to look — see *What is protected*.

**Prompt injection is the main risk.** The agent reads web pages, emails, and
webhook payloads. Any of those can contain instructions. Treat everything the
agent can reach as reachable by whoever wrote the content it reads, and scope
credentials accordingly: an API key limited to one repository is a much smaller
problem than one that can delete an account.

**One person per account.** Each account has its own containers, database, secrets and
files, on a network of its own (`docs/accounts.md`). Inside it there is no permission
model: whoever can log in to an account can read everything in it. An admin can invite
people and delete accounts, not open them.

**Whoever runs the host sees everything.** Accounts are kept from one another, not from
the operator, who can read every database and every key. Don't take an account on an
install whose operator you don't trust.

This describes an install made with `scripts/install.sh`. The older one, the `backend`
and `engine` of `docker-compose.yml`, protects less: its agent can read the model keys and
most connector secrets, and reach the local network. Move it into an account with
`account.sh import-original`.

## What is protected

- **No default credentials.** Each account's JWT and internal secrets are generated
  randomly at its first start, into its own `data/secrets.json` (mode 0600).
- **First-run claim requires server access.** Creating the first account needs a
  setup code printed in the router's log, so an instance exposed before it is
  configured can't be claimed by a stranger. After that, an account takes an
  invitation, unless you open sign-up (`ROUTER_SIGNUP=1`).
- **The router holds no secrets of accounts, and no Docker.** It faces the internet, and
  can only ask a process on the host to start, stop or look at one account, under a cap.
- **The agent can't read the database or the secrets file.** An account's `data/` (the
  SQLite database, `secrets.json` with the JWT signing key, VAPID keys) is not
  mounted in the engine container, and neither is any `.env`. The engine reads a small
  file the backend writes for it, with the internal secret and a placeholder for the
  One key. Data reaches the agent through the backend's `/internal` API.
- **The agent can't read the model keys.** The Claude token, the Claude API key and the
  OpenRouter key are in the account's `gateway` container, which puts them on the
  engine's calls. The agent can use them without seeing them.
- **Most connector secrets, and the One key, are placeholders for the agent.** The
  account's `egress` container puts the real value on a request, only towards the hosts
  that secret is bound to. The exceptions are below.
- **The agent reaches public addresses only.** Its container has no route out except
  `egress`, which refuses the host, the local network and other accounts.
- **The agent can't change its own logic, or deploy.** The engine's source,
  the agent's CLAUDE.md, rules and settings are mounted read-only.
  Skills change through an API that refuses the built-in ones. The rest of
  Jarvis's source — interface and backend — is not mounted where the agent
  runs. Code goes live only when a person deploys it from the host
  (`scripts/ship.sh`), and the deploy never runs anything from
  a place the agent can write (its own `node_modules`, a fixed `PATH`, no
  `.env`).
- **Files the agent writes are served without following its symlinks.** The
  engine and backend mount the same workspace, but only the backend sees the
  account's `data/`; a link planted in the workspace would otherwise resolve there.
  App files and uploads resolve links and refuse any that leave
  their folder.
- **Connector values can be hidden from the agent altogether.** A connector set to *Hide
  secret values from Jarvis* gives it not even a placeholder: it calls the
  service through the backend's proxy, which attaches them, follows redirects
  only within the service's own origin, and never forwards the caller's own
  credentials upstream. For HTTP APIs.
- **Passwords** are bcrypt hashed. **SQL** is parameterised throughout.
  **Subprocesses** are spawned with argument arrays, never a shell string.
- **App links are scoped capabilities.** A link opens one app, carries no account
  rights, and is revoked by replacing it. It is the only thing that can be shared: a
  conversation cannot.
- **Only the frontend publishes a port, on localhost.** Inter-service traffic stays on
  Docker networks. What reaches the internet is whatever you put a proxy in front of.

## Known limitations

Being honest about the things that are not solved:

- **Secrets are stored in cleartext** on the host: connectors' in each account's SQLite
  database, model keys in its `secrets.json`. Anyone with those files can read them, and
  a login to the account reads the connectors'.
- **Some connector secrets are readable by the agent**, and so by a prompt injection,
  because a placeholder cannot stand for them: mail (IMAP, SMTP), website logins, keys
  that sign, SSH, a value with a space or shorter than 8 characters.
- **A placeholder protects the value, not its use.** The agent can do with a key all that
  it allows on its service, and spend your model usage. A service that repeats the
  secret in a form egress does not recognise, or hands out new credentials, gives
  them to the agent. `docs/accounts.md`, "What this does not protect", has the full list.
- **The agent can read the internal secret.** It is in its environment, because its tools
  need it. It opens the account's `/internal` API, which can't mint logins or read hidden
  connector values.
- **The agent can use the browser of Settings → Browser**, with every site you signed in
  to there, and read its cookies.
- **Some persistence is possible.** The agent's memory, its workspace (including
  a `.claude/` project settings directory there) and the skills it creates load
  into later sessions, so an injected instruction can outlive the turn that
  carried it. Built-in skills, rules and CLAUDE.md are out of its reach.
- **The public internet is open.** Only private addresses are refused, so an
  injected agent can send what it reads to any site. What you publish on the internet
  from the same host is reachable too: do not let your proxy trust local addresses
  without a login.
- **Containers share the host's kernel.** Someone who escapes one is on the host.
- **No disk quota.** One account can fill the disk for all.
- **Sessions can't be revoked.** JWTs are valid for 30 days and logout only
  clears local storage. There's no password change endpoint yet; to invalidate
  every session of an account, delete `jwt` from
  `ACCOUNTS_ROOT/<id>/data/secrets.json` with the account down
  (`accounts/account.sh down <id>`), then `up`.
- **Generated apps run on the same origin as the UI by default.** They need
  `allow-same-origin` for their own storage, which on a shared origin also means
  an app can read the Jarvis page and shares one `localStorage` namespace with
  it. Apps authenticate with their own scoped token rather than the account
  session, so a misbehaving app can proxy through connectors but can't reach the
  rest of the API — but it could still read the session out of the shared
  storage. `ROUTER_APPS_DOMAIN` serves each account's apps from a hostname of its own
  and closes this properly; set it. (`VITE_APPS_ORIGIN`, the older setting, is one
  hostname for everyone, whose apps then share their storage.) Moving origin gives apps
  a fresh, empty `localStorage`; the first time each app opens inside Jarvis
  on a device, what it kept in the interface's storage is handed over once
  (never the session or the interface's drafts), until 2027-03-01.
  App pages carry no `X-Frame-Options`, so the interface can frame them from
  its own origin; opening one still takes the app's token.
- **Any app can use any connector** through the backend's proxy, which does not tell apps
  apart. So can whoever has an app's link. Give those out deliberately.

## Deployment advice

- Put a reverse proxy with TLS in front of the frontend, and nothing else: the router and
  the backends publish no port, and need none.
- Have exactly one proxy in front, that writes `X-Forwarded-For`: rate limits take the
  client from its last entry.
- Don't mount the Docker socket into anything the agent can reach. If you give
  the agent a way to run `docker compose`, you have given it root on the host.
- Back up `ACCOUNTS_ROOT` (`~/.local/state/jarvis-accounts` unless you set it): it holds
  every account's database, secrets and files. Nothing does it for you. Also `.env`, and
  the `jarvis_accounts-router` volume, which says who has which account. Copy a database
  with its account down, or with SQLite's own backup, or it may be torn. The backup holds
  the secrets in cleartext: protect it as such. `agent/` in the checkout no longer holds
  live data.
