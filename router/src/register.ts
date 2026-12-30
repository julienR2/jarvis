// Records an account whose data did not come from a sign-up (account.sh
// import-original), as an admin if no account is one yet, or forgets one. Run by the
// operator, in the router's container; the running router reads the registry at its
// start (docs/accounts.md).
//
//   node src/register.ts <id> <email>
//   node src/register.ts --check <email>     whether that email is free
//   node src/register.ts --remove <id>       its data and containers stay
import { DEFAULT_ID, openRegistry } from './accounts.ts'
import { accountUrl } from './launcher.ts'

function fail(message: string): never {
  console.error(message)
  process.exit(1)
}

const registry = openRegistry(process.env.ROUTER_DATA!)
const [what, value] = process.argv.slice(2)
if (!what || !value) fail('Usage: node src/register.ts <id> <email> | --check <email> | --remove <id>')

if (what === '--remove') {
  if (value === DEFAULT_ID || !registry.byId(value)) fail('No such account')
  registry.remove(value)
  console.log(`${value} is forgotten once the router restarts`)
} else {
  const taken = registry.byEmail(value)
  if (taken && taken.id !== DEFAULT_ID) fail(`${value} already has an account: ${taken.id}`)
  if (what !== '--check') {
    if (!/^[a-z2-7]{12}$/.test(what) || registry.byId(what)) fail('Bad account id, or one in use')
    const first = !registry.all().some((a) => a.admin)
    registry.addFromDefault({ id: what, email: value, backend: accountUrl(what), ...(first ? { admin: true } : {}) })
    console.log(`${what} is an account${first ? ', and an admin,' : ''} once the router restarts`)
  }
}
