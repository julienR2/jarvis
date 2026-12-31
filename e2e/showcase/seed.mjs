/**
 * What the pictures show. All of it is invented: nothing here comes from a real
 * account, and nothing may.
 *
 * Written straight into the throwaway stack's database, in place of the e2e
 * fixtures: chats need answers, and the stack has no model to write them. The
 * backend loaded its schedule before this, so no routine here ever fires.
 */
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'fs'
import { createRequire } from 'module'
import { randomUUID as uuid } from 'crypto'
import { join } from 'path'

const HERE = import.meta.dirname
const Database = createRequire(join(HERE, '../../backend/package.json'))('better-sqlite3')

// Obviously not keys, and still so once masked: the page keeps 12 characters and the last 4.
const fakeKey = (prefix) => prefix + '0'.repeat(24)

const WORK = '💼 Work'
const HOME = '🏡 Home'

/** Ids of the chats that are shot. */
export const CHATS = { app: uuid(), image: uuid(), chat: uuid() }
/** The webhook whose settings are shot. */
export const WEBHOOK = uuid()

const WEATHER_ANSWER = `Your week in Lisbon is ready, in the panel beside this chat.

### What it does

- **Now**: temperature, what it feels like, wind, humidity and UV.
- **Next 7 days**: one row per day. Each bar runs from that day's low to its high on a *shared* scale, so a warm day sits further right.
- **Rain**: the chance only shows when it is worth an umbrella.

Friday is the wet one. **Sunday is the day to be outside**: 21° and barely any wind.

Want it refreshed every morning, or a second city next to it?`

const HEALTH_ANSWER = `Everything is healthy. One thing to keep an eye on: the backups disk.

| | Used | Status |
|---|---|---|
| **System disk** | 41 of 120 GB | ✅ Fine |
| **Backups disk** | 1.6 of 2 TB | ⚠️ Full in about 5 weeks |
| **Memory** | 9 of 32 GB | ✅ Fine |
| **Services** | 14 of 14 running | ✅ No restart this week |

The backups grow by about 80 GB a week because daily copies are kept for 90 days. Keeping **30 daily and 12 monthly** ones would bring them back to 700 GB.

Shall I change that, and check the disk every Monday?`

/** Titles, categories and messages: [who, text, minutes ago]. Newest first, as the sidebar lists them. */
const conversations = [
  { title: '☀️ Morning brief', section: HOME, messages: [
    ['user', 'Every morning, tell me what my day looks like.', 9000],
    ['assistant', 'Done: **morning-brief** runs every day at 07:30 and reports here.', 8999],
  ] },
  { title: '🏝️ Trip planning: Lisbon', section: HOME, messages: [['user', 'Three days in Lisbon, on foot.', 3000], ['assistant', 'Alfama first, then Belém, and a day by the sea in Cascais.', 2999]] },
  { title: '🔖 Bookmarks', section: HOME, messages: [['user', 'Sort my bookmarks by topic.', 4000], ['assistant', 'Sorted into six topics.', 3999]] },
  { title: '🛒 Groceries', section: HOME, messages: [['user', 'Add olive oil and lemons.', 5000], ['assistant', 'Added.', 4999]] },
  { title: '📋 Weekly team digest', section: WORK, messages: [['user', 'Send me a digest of the week every Monday.', 6000], ['assistant', 'Every Monday at 09:00.', 5999]] },
  { title: '🚀 Releases', section: WORK, messages: [['user', 'Check the site after each deploy.', 7000], ['assistant', 'I will, and only write when something looks wrong.', 6999]] },
  { title: '🧾 Invoice follow-ups', section: WORK, messages: [['user', 'Which invoices are late?', 8000], ['assistant', 'Two, both by less than a week.', 7999]] },
  { id: CHATS.app, title: 'Weather for the week', app: true, messages: [
    ['user', 'Build me a small weather app for the week in Lisbon. Something I would actually keep open.', 62],
    ['assistant', WEATHER_ANSWER, 58],
  ] },
  { id: CHATS.image, title: 'Pixel art desert island', messages: [
    ['user', 'Make me a pixel art picture of a desert island: a palm tree, a little beach, sunset behind it.', 95],
    ['assistant', `![A pixel art desert island at sunset](/api/uploads/files/${CHATS.image}/island.webp)\n\nWant a variation? A different palette, or a portrait format for your phone.`, 94],
  ] },
  { id: CHATS.chat, title: 'Server health check', messages: [
    ['user', 'How is the server doing? Disk, memory, anything unhealthy. A short summary, not raw output.', 130],
    ['assistant', HEALTH_ANSWER, 128],
  ] },
  { title: 'Neural networks, explained', messages: [['user', 'Explain neural networks to me like I am twelve.', 1500], ['assistant', 'Think of a very large team of people passing notes.', 1499]] },
]

/** Routines, each under a chat. `news`: what its last run reported, in a thread there; `quiet`: nothing to report. */
const routines = [
  { name: 'morning-brief', schedule: '30 7 * * *', under: '☀️ Morning brief', ago: 102, unread: true,
    prompt: 'Look at my calendar, my mail and the weather. Lead with what needs me, and keep it to one screen.',
    news: ['A calm Tuesday', '**Two things need you today.**\n\n- The dentist moved to **14:30**; your 14:00 call overlaps.\n- Nora is waiting for your answer about Saturday.\n\n17° and dry until the evening.'] },
  { name: 'weekly-digest', schedule: '0 9 * * 1', under: '📋 Weekly team digest', ago: 1452,
    prompt: 'Pull together what shipped last week from the repository and the issue tracker.',
    news: ['Week in review', 'Nine issues closed, two releases, and the search rewrite is in review.'] },
  { name: 'late-invoices', schedule: '0 10 * * 1-5', under: '🧾 Invoice follow-ups', ago: 1392,
    prompt: 'Check for invoices past their due date, and draft a reminder for each.', quiet: 'No invoice is past its due date.' },
  { name: 'link-cleanup', schedule: '0 3 * * 0', under: '🔖 Bookmarks', ago: 3252, paused: true,
    prompt: 'Go through the saved bookmarks and drop the dead links.', quiet: 'Three dead links removed.' },
  { id: WEBHOOK, name: 'deploy-finished', token: 'your-secret-token', under: '🚀 Releases', ago: 214,
    prompt: 'A deploy just finished. Check the site, and tell me only if something looks wrong.',
    quiet: 'The site answers, no new errors.' },
  { name: 'new-issue', token: 'your-other-secret-token', under: '📋 Weekly team digest', ago: 185,
    prompt: 'A new issue was filed. Summarise it, guess how severe it is, and suggest a label.',
    quiet: 'Duplicate of an open issue, linked to it.' },
]

const connectors = [
  ['Gmail', 'Mail', 'Read, search and send email'],
  ['GitHub', 'Github', 'Push code and manage repositories'],
  ['Linear', 'SquareKanban', 'Track issues and projects'],
  ['Slack', 'MessageSquare', 'Read and send messages as you'],
  ['ElevenLabs', 'AudioLines', 'Voices and speech-to-text'],
  ['Drive', 'HardDrive', 'Browse and manage your files'],
  ['PocketBase', 'Database', 'Read and write records'],
]

/** Fills the stack whose state is in `state`. `now` (seconds) is when the pictures take place. */
export function seed(state, now) {
  const db = new Database(join(state, 'jarvis.db'))
  db.pragma('foreign_keys = ON')
  const at = (minutesAgo) => now - minutesAgo * 60
  const insert = (table, row) => db
    .prepare(`INSERT INTO ${table} (${Object.keys(row).join(', ')}) VALUES (${Object.keys(row).map(() => '?').join(', ')})`)
    .run(...Object.values(row))

  db.transaction(() => {
    for (const table of ['runs', 'crons', 'webhooks', 'conversations', 'sections', 'connectors']) db.exec(`DELETE FROM ${table}`)

    const sections = Object.fromEntries([WORK, HOME].map((name, position) => {
      const id = uuid()
      insert('sections', { id, name, position })
      return [name, id]
    }))

    const chatIds = {}
    for (const { id = uuid(), title, section, app, messages } of conversations) {
      chatIds[title] = id
      const last = at(messages.at(-1)[2])
      insert('conversations', {
        id, title, section_id: section ? sections[section] : null, effort: 'default',
        created_at: at(messages[0][2]), updated_at: last, last_read_at: last + 1,
        ...(app && { app_path: 'apps/weather', app_token: uuid() }),
      })
      for (const [role, content, ago] of messages) {
        insert('messages', { id: uuid(), conversation_id: id, role, content, result: role === 'assistant' ? content : null, created_at: at(ago) })
      }
    }

    for (const { id = uuid(), name, schedule, token, under, ago, prompt, paused, unread, news, quiet } of routines) {
      const kind = schedule ? 'cron' : 'webhook'
      const chat = chatIds[under]
      // The routine's settings live in a hidden conversation (backend/src/threads.ts).
      const home = uuid()
      insert('conversations', { id: home, title: name, parent_id: chat, hidden: 1, notify: 'auto', created_at: at(9000), updated_at: at(9000) })
      insert(`${kind}s`, {
        id, name, prompt, conversation_id: chat, thread_id: home, enabled: paused ? 0 : 1, effort: 'default',
        last_run: at(ago), last_result: news?.[1] ?? quiet, ...(schedule ? { schedule } : { token }),
      })
      // A run with news opens a thread under the chat; a quiet one is only a line in the log.
      let thread = chat
      if (news) {
        thread = uuid()
        insert('conversations', {
          id: thread, title: news[0], parent_id: chat, routine_of: `${kind}:${id}`, effort: 'default',
          created_at: at(ago), updated_at: at(ago), last_read_at: unread ? at(ago) - 60 : now, notified_at: unread ? at(ago) : null,
        })
      }
      const run = uuid()
      insert('runs', {
        id: run, kind, source_id: id, source_name: name, conversation_id: thread, run_key: run, status: 'done',
        started_at: at(ago), ended_at: at(ago) + 40, result: news?.[1] ?? quiet, quiet: news ? 0 : 1,
      })
      if (news) {
        insert('messages', {
          id: uuid(), conversation_id: thread, role: 'assistant', content: news[1], result: news[1],
          metadata: JSON.stringify({ run_id: run, isolated: true }), created_at: at(ago) + 40,
        })
      }
    }

    connectors.forEach(([name, icon, description], i) => insert('connectors', {
      id: name.toLowerCase(), name, icon, description, created_at: at(1000 - i),
      fields_json: JSON.stringify([{ key: 'API_KEY', label: 'API key', value: 'not-a-key', type: 'password' }]),
    }))
  })()
  db.close()

  const app = join(state, 'workspace/apps/weather')
  mkdirSync(app, { recursive: true })
  copyFileSync(join(HERE, 'weather.html'), join(app, 'index.html'))
  const uploads = join(state, 'workspace/uploads', CHATS.image)
  mkdirSync(uploads, { recursive: true })
  copyFileSync(join(HERE, 'island.webp'), join(uploads, 'island.webp'))

  const secrets = join(state, 'secrets.json')
  writeFileSync(secrets, JSON.stringify({
    ...JSON.parse(readFileSync(secrets, 'utf8')),
    modelAccess: { 'claude-subscription': { key: fakeKey('sk-ant-oat01-') }, openrouter: { key: fakeKey('sk-or-v1-') } },
  }))
}
