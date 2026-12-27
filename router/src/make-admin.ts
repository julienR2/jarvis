// Makes an existing account an admin. Run by the operator, in the router's
// container; the running router reads the registry at its start (docs/accounts.md).
//
//   node src/make-admin.ts sam@example.org
import { DEFAULT_ID, openRegistry } from './accounts.ts'

const registry = openRegistry(process.env.ROUTER_DATA!)
const account = registry.byEmail(process.argv[2] ?? '')
if (!account || account.id === DEFAULT_ID) {
  console.error('No such account. Usage: node src/make-admin.ts <email>')
  process.exit(1)
}
registry.makeAdmin(account.id)
console.log(`${account.id} is an admin once the router restarts`)
