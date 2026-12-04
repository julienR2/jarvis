// The agent's Bash in Claude Code's sandbox (docs/agent-sandbox-and-connectors.md).
//
// With AGENT_SANDBOX=1 every Bash command the agent issues runs under
// bubblewrap, and its traffic leaves through the sandbox's proxy. Secrets are
// in the CLI's environment but masked: a command sees a per-session
// placeholder, and the proxy puts the real value in only on requests to the
// hosts that secret is bound to. Outbound traffic itself stays open — what the
// sandbox restricts is where each secret works, not where the agent browses.
//
// The engine container needs, from the host: the `jarvis-agent-userns` AppArmor
// profile and an unconfined seccomp profile, so that bubblewrap can build its
// namespaces (see the profile's file and docker-compose.override in staging).

export const AGENT_SANDBOX = process.env.AGENT_SANDBOX === '1'

export interface MaskedVar {
  name: string
  value: string
  hosts: string[]
}

/**
 * The settings layered on top of the agent's own (passed with --settings, a
 * scope the agent can't write: `mask` entries are only honoured from there).
 */
export function sandboxSettings(masked: MaskedVar[]): Record<string, unknown> {
  const envVars: Record<string, unknown>[] = [
    // The CLI's own credentials: never a command's business.
    { name: 'CLAUDE_CODE_OAUTH_TOKEN', mode: 'deny' },
    { name: 'ANTHROPIC_AUTH_TOKEN', mode: 'deny' },
    { name: 'ANTHROPIC_API_KEY', mode: 'deny' },
    // INTERNAL_SECRET stays readable. The backend is reached over plain HTTP,
    // and Node's fetch sends plain HTTP through the proxy as a CONNECT tunnel,
    // which the proxy doesn't rewrite — so a masked secret would break every
    // Node script that calls /internal. /internal is not exposed beyond the
    // stack's networks, and hands out no masked connector's value.
    // Image and video generation through OpenRouter (media skill).
    { name: 'OPENROUTER_API_KEY', mode: 'mask', injectHosts: ['openrouter.ai'] },
    ...masked.map((m) => ({ name: m.name, mode: 'mask', injectHosts: m.hosts })),
  ]
  return {
    sandbox: {
      enabled: true,
      // Never fall back to running commands unsandboxed.
      failIfUnavailable: true,
      allowUnsandboxedCommands: false,
      autoAllowBashIfSandboxed: true,
      // Inside a container that already isolates it: bubblewrap reuses the
      // container's /proc rather than mounting a fresh one.
      enableWeakerNestedSandbox: true,
      network: {
        // Substitution needs to see inside HTTPS: a per-session CA the
        // sandboxed tools trust.
        tlsTerminate: {},
        allowedDomains: ['*'],
        // Local IPC: Chromium (puppeteer skills) won't start without Unix
        // sockets, which the sandbox's seccomp filter blocks by default. The
        // engine holds no socket worth reaching (no Docker socket).
        allowAllUnixSockets: true,
      },
      filesystem: {
        // Where skills write: the workspace and memory (under the agent's
        // config dir), interface proposals, scratch — and the home directory,
        // where pip --user installs and Chromium keeps its profile and crash
        // database (it won't start without them).
        allowWrite: ['/jarvis/agent', '/jarvis/frontend/src', '/tmp', process.env.HOME || '/home/node'],
        // The engine's credentials mirror, and the One MCP config it writes
        // (with One's key) for the CLI: not for commands to read.
        denyRead: ['/run/jarvis', '/tmp/jarvis-mcp-one.json'],
      },
      credentials: {
        envVars,
        // Substitute on plain HTTP too: the backend and self-hosted services
        // are reached by container name on the stack's Docker networks, never
        // over the internet. Still bound to each secret's own hosts.
        allowPlaintextInject: true,
      },
    },
    // The file tools run outside the sandbox: keep them off the credentials
    // and off other processes' environments.
    permissions: {
      deny: ['Read(//run/jarvis/**)', 'Read(//proc/**)', 'Grep(//run/jarvis/**)', 'Grep(//proc/**)'],
    },
  }
}

/** The masked variables' real values, for the CLI's own environment. */
export function sandboxEnv(masked: MaskedVar[]): Record<string, string> {
  const env: Record<string, string> = {
    // Node's fetch ignores the proxy otherwise, and gets nowhere.
    NODE_USE_ENV_PROXY: '1',
  }
  for (const m of masked) env[m.name] = m.value
  return env
}
