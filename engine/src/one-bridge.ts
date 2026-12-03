// One's MCP server, run on the engine's side for a sandboxed agent.
//
// One's server needs the account key in its environment. In the engine that
// was the agent's own process tree (it ran as a stdio child of the CLI), so
// the key was readable by anything the agent ran. With the agent in its
// sandbox, the server stays here instead: one client to it for the whole
// engine, and each session gets an in-process MCP server named `one` (the SDK
// carries it to the CLI over the session's own channel, like `jarvis`) that
// forwards tools/list and tools/call. The agent sees the same mcp__one__*
// tools and never the key.

import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import type { McpSdkServerConfigWithInstance } from '@anthropic-ai/claude-agent-sdk'
import { oneMcpServer } from './shared.js'

let current: { key: string; client: Promise<Client> } | null = null

/** The shared client, (re)started when the key changed or the server died. */
function oneClient(): Promise<Client> {
  const cfg = oneMcpServer()
  if (!cfg) throw new Error('One is not connected (Customize › One)')
  const key = cfg.env.ONE_SECRET
  if (current && current.key === key) return current.client
  const previous = current
  previous?.client.then((c) => c.close()).catch(() => {})
  const transport = new StdioClientTransport({
    command: cfg.command,
    args: cfg.args,
    env: { ...cfg.env, PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '/tmp' },
    stderr: 'inherit',
  })
  const client = new Client({ name: 'jarvis-one-bridge', version: '1.0.0' })
  const entry = {
    key,
    client: client.connect(transport).then(() => client),
  }
  client.onclose = () => {
    if (current === entry) current = null
  }
  entry.client.catch(() => {
    if (current === entry) current = null
  })
  current = entry
  return entry.client
}

/** Whether One is plugged in, so the session gets the `one` server at all. */
export function oneEnabled(): boolean {
  return !!oneMcpServer()
}

/** A per-session `one` server forwarding to the shared client. */
export function oneBridgeServer(): McpSdkServerConfigWithInstance {
  const server = new McpServer({ name: 'one', version: '1.0.0' }, { capabilities: { tools: {} } })
  server.server.setRequestHandler(ListToolsRequestSchema, async () => (await oneClient()).listTools())
  server.server.setRequestHandler(CallToolRequestSchema, async (req) => (await oneClient()).callTool(req.params))
  return { type: 'sdk', name: 'one', instance: server }
}
