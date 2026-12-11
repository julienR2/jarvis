// Evaluates an expression in the launcher's WebView over DevTools (debug builds), from inside the test stack container. Used by emulator.sh.
const expr = process.argv[2]
const targets = await (await fetch('http://127.0.0.1:9222/json')).json()
const t = targets.find((x) => x.type === 'page') || targets[0]
const ws = new WebSocket(t.webSocketDebuggerUrl)
await new Promise((r) => ws.addEventListener('open', r))
ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: expr, awaitPromise: true, returnByValue: true } }))
ws.addEventListener('message', (m) => {
  const d = JSON.parse(m.data)
  if (d.id === 1) { console.log(JSON.stringify(d.result?.result?.value ?? d.result)); process.exit(0) }
})
