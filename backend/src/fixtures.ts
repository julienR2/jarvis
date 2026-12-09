/**
 * Seed data for a throwaway instance — the stack `e2e/run.sh` starts.
 *
 * Runs at boot on an empty database when SEED_FIXTURES=1. Everything it creates
 * is there to exercise a renderer or a page without talking to the engine:
 * markdown, an activity bubble with collapsed steps, a background run marker,
 * an app in the side pane, crons, webhooks, two runs parked on a question, an
 * API key.
 *
 * Nothing here re-arms or cleans up: the e2e run gets a database created
 * seconds earlier and deleted when it ends, so a fresh picture costs a rerun.
 * Prod never sets SEED_FIXTURES and so never reaches any of this.
 */
import { mkdirSync, writeFileSync } from 'fs'
import { dirname, join } from 'path'
import { randomBytes } from 'crypto'
import bcrypt from 'bcrypt'
import { getDb, uuid } from './db.js'
import { config } from './config.js'
import { enableDossier, memoryPath, reconcileMemory } from './dossiers.js'
import { generateApiKey, hashApiKey, keyHint } from './api-keys.js'

const MARKER_SECTION = '🧪 Fixtures'

export function seedFixtures(): void {
  const db = getDb()
  if (db.prepare('SELECT 1 FROM sections WHERE name = ?').get(MARKER_SECTION)) return
  const admin = db.prepare('SELECT id FROM users ORDER BY id LIMIT 1').get() as { id: number } | undefined
  if (!admin) {
    console.warn('[fixtures] no user yet — set ADMIN_EMAIL/ADMIN_PASSWORD so one exists at boot')
    return
  }

  // Fixed ids, so a preview pane or a spec can deep-link to a fixture
  // conversation and the link survives every reseed.
  const ID = {
    markdown: '00000000-0000-4000-8000-000000000001',
    activity: '00000000-0000-4000-8000-000000000002',
    brief: '00000000-0000-4000-8000-000000000003',
    app: '00000000-0000-4000-8000-000000000004',
    question: '00000000-0000-4000-8000-000000000005',
    approval: '00000000-0000-4000-8000-000000000006',
    chatAsk: '00000000-0000-4000-8000-000000000007',
    app2: '00000000-0000-4000-8000-000000000008',
    unread: '00000000-0000-4000-8000-000000000009',
    quoted: '00000000-0000-4000-8000-00000000000a',
    // Today's inbox: chats no other spec opens, so their read state holds
    // whatever order the workers run in.
    inboxNotified: '00000000-0000-4000-8000-00000000000b',
    inboxUnread: '00000000-0000-4000-8000-00000000000c',
    inboxToRead: '00000000-0000-4000-8000-00000000000d',
    // Deleted by the delete-dialog spec: nothing else may rely on it.
    scratch: '00000000-0000-4000-8000-00000000000e',
    // Threads: a chat a routine runs under, that routine's conversation, a
    // standalone thread with news, and one that only ever had nothing to say.
    surf: '00000000-0000-4000-8000-00000000000f',
    surfThread: '00000000-0000-4000-8000-000000000010',
    priceThread: '00000000-0000-4000-8000-000000000011',
    quietThread: '00000000-0000-4000-8000-000000000012',
    // Read, then marked unread again by its spec: nothing else may rely on it.
    reopen: '00000000-0000-4000-8000-000000000013',
    // Documents beside a chat: one with only tabs, one with an app and a tab.
    spec: '00000000-0000-4000-8000-000000000014',
    appDocs: '00000000-0000-4000-8000-000000000015',
    // An app that talks to its chat through window.jarvis.
    bridge: '00000000-0000-4000-8000-000000000016',
    // A chat and a thread from one of its passages, each with news for the
    // other: the thread answered after the chat's last message, and the chat
    // went on after the thread's last question.
    aware: '00000000-0000-4000-8000-000000000017',
    awareThread: '00000000-0000-4000-8000-000000000018',
    // The threads list: one thread with news, one a week and more untouched.
    lister: '00000000-0000-4000-8000-000000000019',
    listerFresh: '00000000-0000-4000-8000-00000000001a',
    listerOld: '00000000-0000-4000-8000-00000000001b',
    // A thread of "App with docs", so its pane shows every kind of tab.
    appDocsThread: '00000000-0000-4000-8000-00000000001c',
    // A draft waiting for the person's review (review_text), in a plain chat.
    review: '00000000-0000-4000-8000-00000000001d',
    // An answer that called the notify tool, on Silent: its lines stay under it.
    notified: '00000000-0000-4000-8000-00000000001e',
    // Dossiers: one with a purpose, a memory and a history; a plain chat the
    // dossier spec turns into one.
    dossier: '00000000-0000-4000-8000-00000000001f',
    dossierNew: '00000000-0000-4000-8000-000000000020',
    // A webhook's own conversation, run from the share sheet: the shared file
    // is the person's message, the answer Jarvis's.
    reading: '00000000-0000-4000-8000-000000000021',
    // The app link spec rotates this app's token: nothing else may open it.
    linked: '00000000-0000-4000-8000-000000000022',
  }

  const now = Math.floor(Date.now() / 1000)
  const t = (minutesAgo: number) => now - minutesAgo * 60

  // Everything below with a fixed id is fixture-owned.
  const cronId = '00000000-0000-4000-8000-0000000000c1'
  const yearlyId = '00000000-0000-4000-8000-0000000000c2'
  const askCronId = '00000000-0000-4000-8000-0000000000c3'
  const hookId = '00000000-0000-4000-8000-0000000000a1'
  const okHookId = '00000000-0000-4000-8000-0000000000a2'
  const surfCronId = '00000000-0000-4000-8000-0000000000c4'
  const priceCronId = '00000000-0000-4000-8000-0000000000c5'
  const backupCronId = '00000000-0000-4000-8000-0000000000c6'
  const readingHookId = '00000000-0000-4000-8000-0000000000a9'

  // Sections are looked up by name before being created, so a database that
  // already has one keeps it rather than ending up with two.
  const sections = [MARKER_SECTION, '☀️ Daily', '🏗️ Projects'].map((name, i) => {
    const row = db.prepare('SELECT id FROM sections WHERE name = ?').get(name) as { id: string } | undefined
    return { id: row?.id ?? uuid(), name, position: i, exists: !!row }
  })
  const insSection = db.prepare('INSERT INTO sections (id, name, position) VALUES (?, ?, ?)')
  const insConv = db.prepare(
    'INSERT INTO conversations (id, title, created_at, updated_at, section_id, app_path, app_token) VALUES (?, ?, ?, ?, ?, ?, ?)',
  )
  const insMsg = db.prepare(
    'INSERT INTO messages (id, conversation_id, role, content, metadata, type, result, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  )

  // A second account for automated checks, so the agent can log in to this
  // instance without ever holding the owner's password. The password is random
  // per seed and lands in a file only the containers can read — never a fixed
  // string: this instance sits behind the same public URL as prod, and the
  // engine behind it mounts the whole repo.
  const e2eEmail = 'e2e@jarvis.local'
  const e2ePassword = randomBytes(18).toString('base64url')
  if (!db.prepare('SELECT 1 FROM users WHERE email = ?').get(e2eEmail)) {
    db.prepare('INSERT INTO users (email, password_hash, onboarded) VALUES (?, ?, 1)')
      .run(e2eEmail, bcrypt.hashSync(e2ePassword, 10))
    const credsPath = join(dirname(config.dbPath), 'e2e-credentials.json')
    writeFileSync(credsPath, JSON.stringify({ email: e2eEmail, password: e2ePassword }) + '\n', { mode: 0o600 })
    console.log(`[fixtures] e2e user ${e2eEmail}, credentials in ${credsPath}`)
  }

  // A throwaway instance is for looking at, not for being welcomed to: every
  // account here — the admin created at boot included — skips onboarding.
  db.prepare('UPDATE users SET onboarded = 1').run()

  const tx = db.transaction(() => {
    for (const s of sections) if (!s.exists) insSection.run(s.id, s.name, s.position)
    const [fixtures, daily, projects] = sections
    // Projects is a topic: it carries a brief that every chat under it starts
    // from.
    db.prepare('UPDATE sections SET context = ?, context_updated_at = ? WHERE id = ?').run([
      '**What this is** — side projects and the tooling around them: the fixture app, the blog, whatever is being built this month.',
      '',
      '**Decided**',
      '- The blog publishes from the `publish-post` webhook; a push to main goes live.',
      '- Apps live in the side pane, one per chat.',
      '',
      '**Open**',
      '- Trip idea: beach or city still undecided.',
      '',
      '**How to work here**',
      '- Use the `apps` skill for anything with a UI; keep drafts under the drive.',
    ].join('\n'), t(60 * 24), projects.id)
    // Fixtures carries a LONG brief, the one that folds behind "Show more" on
    // its page. Its own topic so the spec editing Projects' brief can't shorten
    // it from under the fold test (workers run in parallel).
    db.prepare('UPDATE sections SET context = ?, context_updated_at = ? WHERE id = ?').run([
      '**What this is** — the seeded data every check runs against: a conversation per rendering case, three routines, a couple of runs waiting on an answer.',
      '',
      '**Decided**',
      '- Fixed ids (`00000000-0000-4000-8000-00000000000N`) so a spec can deep-link and survive a reseed.',
      '- Seeded into a database that is created and deleted per run, never into a real one.',
      '- Named by what they exercise, not by what they contain.',
      '',
      '**Open**',
      '- A running-run fixture is impossible: the boot reconcile marks it interrupted.',
      '- Whether the quiet-run fold deserves its own conversation.',
      '',
      '**How to work here**',
      '- Add a row in `backend/src/fixtures.ts` when a page needs data, with a fixed id.',
      '- Count by name in specs, never the whole table.',
      '- Every run starts from a database created seconds earlier; nothing to reset.',
      '',
      '**History**',
      '- Week 36: markdown, activity and brief conversations; the first app.',
      '- Week 37: the two waiting runs and the chat question; the API key per user.',
      '- Week 38: the second app, the unread thread, the quoted reply.',
    ].join('\n'), t(60 * 24 * 2), fixtures.id)
    // Fixture groups start as topics-to-be, never hidden.
    db.prepare('UPDATE sections SET brief_hidden = 0 WHERE id IN (?, ?, ?)').run(fixtures.id, daily.id, projects.id)

    // 1. Markdown — every construct the bubble renders.
    const md = ID.markdown
    insConv.run(md, 'Markdown showcase', t(300), t(290), fixtures.id, null, null)
    insMsg.run(uuid(), md, 'user', 'Show me what you can render.', null, null, null, t(300))
    insMsg.run(uuid(), md, 'assistant', [
      '## Headings, lists, code',
      '',
      'A paragraph with **bold**, _italic_, `inline code` and a [link](https://example.com).',
      '',
      '- one',
      '- two',
      '  - nested',
      '',
      '1. first',
      '2. second',
      '',
      '| col | value |',
      '|---|---|',
      '| a | 1 |',
      '| b | 2 |',
      '',
      '```ts',
      'const answer = 42',
      '```',
      '',
      '> a quote, to close.',
    ].join('\n'), null, null, null, t(299))

    // 2. Activity — notes and tool calls folded between prose, a final result.
    const act = ID.activity
    insConv.run(act, 'Activity steps', t(200), t(190), fixtures.id, null, null)
    insMsg.run(uuid(), act, 'user', 'How many photos did the school send this week?', null, null, null, t(200))
    insMsg.run(uuid(), act, 'assistant', [
      '[note:1] I need the gallery folder for this week, then a count per day.',
      '[tool:1] ls /workspace/gallery/2026-09',
      '[tool:1] python3 count.py --since monday',
      '[chunk:1] Found the folder, counting per day now.',
      '[note:2] Twelve files, but two are duplicates by hash — dropping those.',
      '[tool:2] python3 dedupe.py',
      '[chunk:2] Counting is done, writing the answer.',
    ].join('\n\n'), null, 'activity', 'The school sent **10 photos** this week: 4 on Monday, 6 on Wednesday.', t(199))

    // 2b. A long thread read half-way: the last three answers are unread, so
    // the chat opens at the divider and the arrow's badge starts at 3.
    const un = ID.unread
    insConv.run(un, 'Unread thread', t(400), t(60), fixtures.id, null, null)
    const para = (n: number) =>
      `Point ${n}: ` +
      'a paragraph long enough to fill some screen, because the divider only means something when there is history above it to scroll through. '.repeat(3)
    // Stored like a real finished answer: the transcript in `content`, the
    // answer in `result` — the unread count only sees rows with a result.
    for (let n = 1; n <= 6; n++) {
      insMsg.run(uuid(), un, 'user', `Question ${n}?`, null, null, null, t(400 - n * 50))
      insMsg.run(uuid(), un, 'assistant', `[chunk:1] ${para(n)}`, null, null, para(n), t(400 - n * 50 - 1))
    }
    // Read after answer 3 (at t(249)); answers 4–6 (t(199) and later) are
    // unread — the marker is set with the other read states at the end.

    // 2c. A reply to a passage: the user message carries `reply_to` and the
    // bubble shows the quote as a citation that leads back to its source.
    const qc = ID.quoted
    insConv.run(qc, 'Quoted reply', t(500), t(470), fixtures.id, null, null)
    insMsg.run(uuid(), qc, 'user', 'Which board for Guincho this week?', null, null, null, t(500))
    const quotedMsg = uuid()
    const boardAnswer = "A 6'2 shortboard if the swell holds through Thursday; otherwise the fish, which paddles better in the mush. Either way check the wind before noon."
    insMsg.run(quotedMsg, qc, 'assistant', `[chunk:1] ${boardAnswer}`, null, null, boardAnswer, t(499))
    insMsg.run(uuid(), qc, 'user', "Which fish do you mean, the 5'8?", JSON.stringify({ reply_to: { message_id: quotedMsg, text: 'otherwise the fish, which paddles better in the mush' } }), null, null, t(472))
    const twinMsg = uuid()
    insMsg.run(twinMsg, qc, 'assistant', "[chunk:1] The 5'8 twin, yes.", null, null, "The 5'8 twin, yes.", t(471))
    // Each answer records its model; the follow-up was sent on another one, so
    // its bubble names it (a chat on one model shows no label at all).
    const setModel = db.prepare('UPDATE messages SET model = ? WHERE id = ?')
    setModel.run('claude-opus-5-5', quotedMsg)
    setModel.run('claude-haiku-4-5', twinMsg)

    // 2c'. A plain chat with no files and no routines — the delete dialog asks
    // it nothing beyond the delete itself.
    insConv.run(ID.scratch, 'Scratch', t(520), t(519), fixtures.id, null, null)
    insMsg.run(uuid(), ID.scratch, 'user', 'Remind me what a torque wrench is for.', null, null, null, t(520))
    insMsg.run(uuid(), ID.scratch, 'assistant', '[chunk:1] Tightening bolts to a set force.', null, null, 'Tightening bolts to a set force.', t(519))

    // 2c'''. Side chats started from a side chat — its own chat, so the spec
    // doesn't race the others over a shared one.
    const sideHome = uuid()
    insConv.run(sideHome, 'Side chat home', t(530), t(529), fixtures.id, null, null)
    insMsg.run(uuid(), sideHome, 'user', 'What should I pack for the hut?', null, null, null, t(530))
    insMsg.run(uuid(), sideHome, 'assistant', '[chunk:1] A sleeping bag liner, a headlamp and earplugs.', null, null, 'A sleeping bag liner, a headlamp and earplugs.', t(529))

    // 2c''. Dossiers. The memory file lives in this stack's own workspace.
    insConv.run(ID.dossier, '🏡 House sale', t(900), t(30), fixtures.id, null, null)
    insMsg.run(uuid(), ID.dossier, 'user', 'The buyer signed the offer at 412k. Deed planned for March.', null, null, null, t(31))
    insMsg.run(uuid(), ID.dossier, 'assistant', '[chunk:1] Noted in the memory: offer signed, deed in March.', null, null, 'Noted in the memory: offer signed, deed in March.', t(30))
    enableDossier(ID.dossier, 'Sell the house on Elm Street: offers, the notary, the move-out.')
    writeFileSync(memoryPath(ID.dossier), [
      '# Memory', '',
      '## Open',
      '- 2026-11-20 — Notary to send the draft deed',
      '- 2026-11-18 — Diagnostics report still missing the asbestos section', '',
      '## Decided',
      '- 2026-11-21 — Offer accepted at 412,000 €',
      '- 2026-11-10 — Keep the garden furniture out of the sale', '',
      '## Facts',
      '- Notary: Maître Durand, office on Main Street',
      '- Buyer: the Martins, bank loan approved in principle', '',
      '## How to work here',
      '- Offers and the notary write by email: file their mails in this dossier\'s threads', '',
    ].join('\n'))
    reconcileMemory(ID.dossier, { conversationId: ID.dossier })
    insConv.run(ID.dossierNew, 'Garden shed', t(950), t(940), fixtures.id, null, null)
    insMsg.run(uuid(), ID.dossierNew, 'user', 'Which wood for a garden shed?', null, null, null, t(950))
    insMsg.run(uuid(), ID.dossierNew, 'assistant', '[chunk:1] Larch or treated pine.', null, null, 'Larch or treated pine.', t(940))

    // 2d. Today's inbox, one chat per reason. Read states are set at the end.
    const answer = (conv: string, user: string, text: string, at: number) => {
      insMsg.run(uuid(), conv, 'user', user, null, null, null, at)
      insMsg.run(uuid(), conv, 'assistant', `[chunk:1] ${text}`, null, null, text, at + 30)
    }
    insConv.run(ID.inboxNotified, '📣 Gallery sync', t(700), t(35), fixtures.id, null, null)
    answer(ID.inboxNotified, 'Sync the gallery tonight and tell me how it went.', 'Gallery synced: 212 photos, 3 duplicates skipped, 41 s. Nothing failed.', t(36))
    insConv.run(ID.inboxUnread, '💬 Pasta water', t(800), t(50), fixtures.id, null, null)
    answer(ID.inboxUnread, 'How salty should pasta water be?', 'About 1% — a tablespoon of salt per litre. Salt once it boils, not before.', t(400))
    answer(ID.inboxUnread, 'And how long for fresh tagliatelle?', 'Two to three minutes once it floats; taste one at two.', t(51))
    insConv.run(ID.inboxToRead, '💬 Bike tyre pressure', t(900), t(80), fixtures.id, null, null)
    answer(ID.inboxToRead, 'Gravel tyres, 40 mm, 75 kg rider — pressure?', 'Around 2.4 bar front and 2.6 rear; drop 0.2 on wet or loose ground.', t(81))
    insConv.run(ID.reopen, '💬 Sourdough starter', t(1000), t(90), fixtures.id, null, null)
    answer(ID.reopen, 'How often should I feed a starter?', 'Once a day at room temperature, once a week from the fridge.', t(200))
    answer(ID.reopen, 'And the ratio?', '1:1:1 by weight — starter, flour, water.', t(91))
    insConv.run(ID.notified, '🧾 Invoice watch', t(1100), t(1100), fixtures.id, null, null)
    insMsg.run(uuid(), ID.notified, 'user', 'Any invoice due this week?', null, null, null, t(1101))
    insMsg.run(uuid(), ID.notified, 'assistant', '', JSON.stringify({ notify: ['🔔 Pushed · Electricity invoice due Friday — 84 €', '● Badged 📊 Finances · invoice added to the dashboard'] }), null,
      'One: the electricity invoice, **84 €**, due Friday. I added it to the finance dashboard.', t(1100))
    db.prepare("UPDATE conversations SET notify = 'silent', last_read_at = ? WHERE id = ?").run(now, ID.notified)

    // 3. Background run — a cron that ran isolated, its output stamped with the run.
    const bg = ID.brief
    insConv.run(bg, '🗞️ Morning brief', t(120), t(60), daily.id, null, null)
    // The run points at its cron, as a real one does — that link is what the
    // card's gear follows.
    const runId = uuid()
    db.prepare(
      'INSERT INTO runs (id, kind, source_id, source_name, conversation_id, run_key, inherit_context, status, started_at, ended_at, result) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)',
    ).run(runId, 'cron', cronId, 'morning-brief', bg, `cron-${runId}`, 'done', t(62), t(60), 'Brief posted')
    const stamp = JSON.stringify({ run_id: runId, isolated: true })
    // A cron writes no message of the person's: what it was told is kept with the run.
    db.prepare('INSERT INTO run_triggers (run_id, prompt) VALUES (?, ?)').run(runId, 'Write the morning brief.')
    insMsg.run(uuid(), bg, 'assistant', '[note:1] Weather first, then the todo list.\n\n[tool:1] curl wttr.in/Parede', stamp, 'activity',
      '☀️ 22°, light offshore until 10h. Three todos due today, nothing urgent in the inbox.', t(61))
    insMsg.run(uuid(), bg, 'user', 'Thanks — anything for tomorrow?', null, null, null, t(30))
    insMsg.run(uuid(), bg, 'assistant', 'Court booking opens at 9:15, and the gallery sync runs tonight.', null, null, null, t(29))

    // 4. An app in the side pane.
    const appConv = ID.app
    const appDir = join(config.workspaceDir, 'apps', 'fixture')
    mkdirSync(appDir, { recursive: true })
    writeFileSync(join(appDir, 'index.html'), FIXTURE_APP_HTML)
    insConv.run(appConv, '◫ Fixture app', t(90), t(85), projects.id, 'apps/fixture', randomBytes(18).toString('base64url'))
    insMsg.run(uuid(), appConv, 'user', 'Build me a tiny app.', null, null, null, t(90))
    insMsg.run(uuid(), appConv, 'assistant', 'Done — it is in the preview pane.', null, null, null, t(86))
    // A second one, so switching from one app chat to another can be checked:
    // the pane has to show this app with its own token, not the previous one.
    const app2Dir = join(config.workspaceDir, 'apps', 'fixture-two')
    mkdirSync(app2Dir, { recursive: true })
    writeFileSync(join(app2Dir, 'index.html'), FIXTURE_APP_HTML.replace(/Fixture app/g, 'Second app').replace('fixture-app', 'fixture-app-two'))
    insConv.run(ID.app2, '◫ Second app', t(88), t(84), projects.id, 'apps/fixture-two', randomBytes(18).toString('base64url'))
    insMsg.run(uuid(), ID.app2, 'user', 'And another one.', null, null, null, t(88))
    insMsg.run(uuid(), ID.app2, 'assistant', 'Second app is up, in its own pane.', null, null, null, t(85))

    // 4b. Documents beside a chat. A pinned spec in the pane, and an answer
    // linking a second document — a click opens it as the temporary tab.
    const specDir = join(config.workspaceDir, 'uploads', ID.spec)
    mkdirSync(specDir, { recursive: true })
    writeFileSync(join(specDir, 'spec.md'), FIXTURE_SPEC_MD)
    writeFileSync(join(specDir, 'report.md'), '# Weekly report\n\nThree things shipped, one slipped.\n')
    writeFileSync(join(specDir, 'mockup.html'), '<!doctype html><h1>Rendered mockup</h1>\n')
    writeFileSync(join(specDir, 'sketch.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="40"><rect width="80" height="40" fill="#c96"/></svg>\n')
    insConv.run(ID.spec, '📄 Spec draft', t(80), t(79), projects.id, null, null)
    insMsg.run(uuid(), ID.spec, 'user', 'Draft the spec, and the weekly report.', null, null, null, t(80))
    insMsg.run(uuid(), ID.spec, 'assistant',
      `The spec is open beside the chat. The report is here: [report.md](/jarvis/agent/workspace/uploads/${ID.spec}/report.md), and the [cover sketch](/api/uploads/files/${ID.spec}/sketch.svg).`,
      null, null, null, t(79))
    const insTab = db.prepare('INSERT INTO conversation_tabs (id, conversation_id, kind, target, title, pinned) VALUES (?, ?, ?, ?, ?, ?)')
    insTab.run(uuid(), ID.spec, 'doc', join(specDir, 'spec.md'), 'spec.md', 1)
    const docsAppDir = join(config.workspaceDir, 'apps', 'fixture-docs')
    mkdirSync(docsAppDir, { recursive: true })
    writeFileSync(join(docsAppDir, 'index.html'), FIXTURE_APP_HTML.replace(/Fixture app/g, 'Docs app').replace('fixture-app', 'fixture-app-docs'))
    insConv.run(ID.appDocs, '◫ App with docs', t(78), t(77), projects.id, 'apps/fixture-docs', randomBytes(18).toString('base64url'))
    insMsg.run(uuid(), ID.appDocs, 'user', 'Show the spec next to the app.', null, null, null, t(78))
    insMsg.run(uuid(), ID.appDocs, 'assistant', 'Both are in the side pane.', null, null, null, t(77))
    insTab.run(uuid(), ID.appDocs, 'doc', join(specDir, 'spec.md'), 'spec.md', 1)
    insTab.run(uuid(), ID.appDocs, 'doc', join(specDir, 'report.md'), 'report.md', 0)
    const appDocsAnswer = uuid()
    insMsg.run(appDocsAnswer, ID.appDocs, 'assistant', 'The spec and the weekly report are beside the app.', null, null, 'The spec and the weekly report are beside the app.', t(76))
    db.prepare(`INSERT INTO conversations (id, title, created_at, updated_at, last_read_at, parent_id, parent_message_id) VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run(ID.appDocsThread, 'Open questions', t(74), t(72), t(72), ID.appDocs, appDocsAnswer)
    insMsg.run(uuid(), ID.appDocsThread, 'user', 'What is still open in the spec?', null, null, null, t(74))
    insMsg.run(uuid(), ID.appDocsThread, 'assistant', 'One thing: pinning documents to a topic.', null, null, 'One thing: pinning documents to a topic.', t(72))
    // The spec is also the Daily topic's document: a tab in each of its chats.
    db.prepare('INSERT INTO section_docs (id, section_id, kind, target, title) VALUES (?, ?, ?, ?, ?)')
      .run(uuid(), daily.id, 'doc', join(specDir, 'spec.md'), 'Daily spec')
    const bridgeDir = join(config.workspaceDir, 'apps', 'fixture-bridge')
    mkdirSync(bridgeDir, { recursive: true })
    writeFileSync(join(bridgeDir, 'index.html'), FIXTURE_BRIDGE_HTML)
    insConv.run(ID.bridge, '◫ Bridge app', t(76), t(75), projects.id, 'apps/fixture-bridge', randomBytes(18).toString('base64url'))
    insMsg.run(uuid(), ID.bridge, 'user', 'An app that talks to you.', null, null, null, t(76))
    insMsg.run(uuid(), ID.bridge, 'assistant', 'It is beside the chat.', null, null, null, t(75))
    const linkedDir = join(config.workspaceDir, 'apps', 'fixture-linked')
    mkdirSync(linkedDir, { recursive: true })
    writeFileSync(join(linkedDir, 'index.html'), FIXTURE_BRIDGE_HTML)
    insConv.run(ID.linked, '◫ Linked app', t(73), t(73), projects.id, 'apps/fixture-linked', randomBytes(18).toString('base64url'))
    db.prepare('INSERT INTO webhooks (id, name, token, prompt, conversation_id, enabled) VALUES (?, ?, ?, ?, ?, 1)')
      .run('00000000-0000-4000-8000-0000000000a3', 'bridge-hook', randomBytes(24).toString('base64url'), 'Handle the app payload.', ID.bridge)


    // 4c. A chat and its passage thread, out of step with each other.
    const awareAnswer = uuid()
    insConv.run(ID.aware, '🧵 Insurance prep', t(70), t(56), projects.id, null, null)
    insMsg.run(uuid(), ID.aware, 'user', 'What do we need for the insurer?', null, null, null, t(70))
    insMsg.run(awareAnswer, ID.aware, 'assistant', 'Six documents, starting with the death certificate.', null, null, 'Six documents, starting with the death certificate.', t(69))
    db.prepare(
      `INSERT INTO conversations (id, title, created_at, updated_at, parent_id, parent_message_id) VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(ID.awareThread, 'Call kit', t(60), t(56), ID.aware, awareAnswer)
    insMsg.run(uuid(), ID.awareThread, 'user', 'Turn this into a call kit.', null, null, null, t(60))
    insMsg.run(uuid(), ID.aware, 'user', 'The doctor is Dr Martin.', null, null, null, t(58))
    insMsg.run(uuid(), ID.aware, 'assistant', 'Noted: Dr Martin is the treating doctor.', null, null, 'Noted: Dr Martin is the treating doctor.', t(57))
    insMsg.run(uuid(), ID.awareThread, 'assistant', 'The call kit is ready.', null, null,
      'The call kit is ready: [kit.md](/jarvis/agent/workspace/uploads/kit/kit.md).', t(56))

    // 4d. A chat with a thread that has news and one put away (Done).
    const listerAnswer = uuid()
    insConv.run(ID.lister, '🗂️ Trip planning', t(60 * 24 * 12), t(30), projects.id, null, null)
    insMsg.run(uuid(), ID.lister, 'user', 'Plan the trip to Porto.', null, null, null, t(60 * 24 * 12))
    insMsg.run(listerAnswer, ID.lister, 'assistant', 'Three days: Ribeira, the wine cellars, then the coast.', null, null, 'Three days: Ribeira, the wine cellars, then the coast.', t(60 * 24 * 12 - 1))
    insMsg.run(uuid(), ID.lister, 'user', 'Book nothing yet.', null, null, null, t(31))
    insMsg.run(uuid(), ID.lister, 'assistant', 'Nothing booked.', null, null, 'Nothing booked.', t(30))
    const insSubChat = db.prepare(
      `INSERT INTO conversations (id, title, created_at, updated_at, last_read_at, parent_id, parent_message_id, archived_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    insSubChat.run(ID.listerFresh, 'Wine cellars', t(40), t(20), t(39), ID.lister, listerAnswer, null)
    insMsg.run(uuid(), ID.listerFresh, 'user', 'Which cellars?', null, null, null, t(40))
    insMsg.run(uuid(), ID.listerFresh, 'assistant', 'Graham’s and Taylor’s.', null, null, 'Graham’s and Taylor’s, both in Gaia.', t(20))
    insSubChat.run(ID.listerOld, 'Coast road', t(60 * 24 * 11), t(60 * 24 * 10), t(60 * 24 * 10), ID.lister, listerAnswer, t(60 * 24 * 2))
    insMsg.run(uuid(), ID.listerOld, 'user', 'Which coast?', null, null, null, t(60 * 24 * 11))
    insMsg.run(uuid(), ID.listerOld, 'assistant', 'The Costa Verde.', null, null, 'The Costa Verde, north to Viana.', t(60 * 24 * 10))

    // 5. Routines and a key — rows for the settings pages. The cron is disabled so
    // nothing in a throwaway instance ever fires.
    db.prepare('INSERT INTO crons (id, name, schedule, prompt, conversation_id, enabled) VALUES (?, ?, ?, ?, ?, 0)')
      .run(cronId, 'morning-brief', '30 5 * * *', 'Write the morning brief.', bg)
    db.prepare('INSERT INTO webhooks (id, name, token, prompt, conversation_id, enabled) VALUES (?, ?, ?, ?, ?, 1)')
      .run(hookId, 'fixture-hook', randomBytes(24).toString('base64url'), 'Handle the payload.', act)

    // 6. More run shapes for the Activity page — none of these wrote messages,
    // so they add rows to the log without adding cards to a chat.
    const insRun = db.prepare(
      'INSERT INTO runs (id, kind, source_id, source_name, conversation_id, run_key, inherit_context, status, started_at, ended_at, result, error, quiet) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?)',
    )
    // yesterday's brief failed
    insRun.run(uuid(), 'cron', cronId, 'morning-brief', bg, `cron-${cronId}-y`, 'error', t(60 * 24 + 62), t(60 * 24 + 61), null,
      'PocketBase returned 401 while reading the transactions collection — token expired?', 0)
    // the hook handled something three hours ago — and said so in the chat
    const hookRunId = uuid()
    insRun.run(hookRunId, 'webhook', hookId, 'fixture-hook', act, `hook-${hookId}-1`, 'done', t(180), t(179),
      'Filed under Projects. One attachment, saved to the drive.', null, 0)
    // Called from outside: no message of the person's opens it, the prompt
    // it was sent is recorded with the run (on their side, folded).
    const insTrigger = db.prepare('INSERT INTO run_triggers (run_id, prompt) VALUES (?, ?)')
    const hookStamp = JSON.stringify({ run_id: hookRunId, isolated: true })
    insTrigger.run(hookRunId, 'Handle the payload.\n\nWebhook payload:\n{ "from": "school" }')
    insMsg.run(uuid(), act, 'assistant', '[note:1] An invoice from the school, so it goes under Projects.\n\n[tool:1] Bash: curl copyparty/projects/', hookStamp, 'activity',
      '**Filed under Projects.** One attachment — the school invoice, 48 € — saved to the drive.', t(179))
    // Three more fires since that had nothing to report — the newsletter case.
    // Quiet runs still write their messages, stamped quiet; the chat leaves them out.
    const skips: [number, string][] = [
      [50, '| Action | From | Subject |\n|---|---|---|\n| ⏭️ Skipped | JavaScript Weekly | Issue 703 |'],
      [35, '| Action | From | Subject |\n|---|---|---|\n| ⏭️ Skipped | GOG.com | Your order is complete |'],
      [20, 'RAS — a "sign in with Google" notice, nothing to do.'],
    ]
    for (const [ago, result] of skips) {
      const id = uuid()
      insRun.run(id, 'webhook', hookId, 'fixture-hook', act, `hook-${hookId}-q${ago}`, 'done', t(ago), t(ago) + 6, result, null, 1)
      const stamp = JSON.stringify({ run_id: id, isolated: true, quiet: true })
      insTrigger.run(id, 'Handle the payload.')
      insMsg.run(uuid(), act, 'assistant', '[tool:1] Read skills/email-processor/SKILL.md', stamp, 'activity', result, t(ago) + 0)
    }
    // and a brief from two days ago, for the day grouping
    insRun.run(uuid(), 'cron', cronId, 'morning-brief', bg, `cron-${cronId}-2d`, 'done', t(60 * 48 + 62), t(60 * 48 + 60),
      'Overcast, no surf. Two todos due.', null, 0)
    // 7. A cron that IS enabled, so Today's "Coming up" has a row — scheduled
    // once a year, on New Year's night, so a throwaway instance all but never
    // fires it. Its run this morning failed and nothing succeeded since: that
    // is what "Needs you" lists. It belongs to the app conversation, so the
    // row offers "Open app".
    db.prepare('INSERT INTO crons (id, name, schedule, prompt, conversation_id, enabled) VALUES (?, ?, ?, ?, ?, 1)')
      .run(yearlyId, 'new-year-wish', '0 4 1 1 *', 'Wish the user a happy new year.', appConv)
    insRun.run(uuid(), 'cron', yearlyId, 'new-year-wish', appConv, `cron-${yearlyId}-t`, 'error', t(45), t(44), null,
      'The greetings API answered 503 three times — gave up.', 0)
    // 8. Two runs parked on the person — what "Needs you" is for. Their turns are
    // still in flight (no result on the last assistant message), the run is
    // `needs_you`, and the conversation carries the question. Neither has a
    // live engine session behind it, so an answer on this instance drops the
    // question and closes the run as lost — which is the honest outcome, and
    // what the spec that answers one checks.
    //
    // A question asked on purpose (AskUserQuestion) from a weekday cron…
    const askConv = ID.question
    insConv.run(askConv, '✉️ Reply to Marta', t(15), t(12), daily.id, null, null)
    db.prepare('INSERT INTO crons (id, name, schedule, prompt, conversation_id, enabled) VALUES (?, ?, ?, ?, ?, 0)')
      .run(askCronId, 'reply-marta', '0 9 * * 1-5', "Draft a reply to Marta's last email and ask me before sending.", askConv)
    const askRunId = uuid()
    const askKey = `cron-${askCronId}-w`
    insRun.run(askRunId, 'cron', askCronId, 'reply-marta', askConv, askKey, 'needs_you', t(12), null, null, null, 0)
    const askStamp = JSON.stringify({ run_id: askRunId, isolated: true })
    insMsg.run(uuid(), askConv, 'user', "Draft a reply to Marta's last email and ask me before sending.", askStamp, null, null, t(12))
    insMsg.run(uuid(), askConv, 'assistant', [
      "[note:1] Reading Marta's email, then drafting a reply in her tone.",
      '[tool:1] python3 gmail_search.py from:marta newer_than:7d',
      '[chunk:1] Draft ready:\n\n> Bonjour Marta, merci pour ton message — mardi 15h me convient très bien. À très vite !',
      '[note:2] Waiting for you: Send this reply to Marta?',
    ].join('\n\n'), askStamp, null, null, t(11))
    db.prepare('UPDATE conversations SET pending_question = ? WHERE id = ?').run(JSON.stringify({
      request_id: 'req_fixture_marta',
      tool_name: 'AskUserQuestion',
      tool_use_id: 'toolu_fixture_marta',
      session_key: askKey,
      run_id: askRunId,
      asked_at: t(11),
      input: {
        questions: [{
          header: 'Send',
          question: 'Send this reply to Marta?',
          multiSelect: false,
          options: [
            { label: 'Send it', description: 'Send the draft as written' },
            { label: 'Edit first', description: 'Show me the draft so I can change it' },
          ],
        }],
      },
    }), askConv)

    // …and a tool call the permission rules escalated, from a webhook.
    const okConv = ID.approval
    insConv.run(okConv, '📝 Blog publish', t(40), t(6), projects.id, null, null)
    db.prepare('INSERT INTO webhooks (id, name, token, prompt, conversation_id, enabled) VALUES (?, ?, ?, ?, ?, 1)')
      .run(okHookId, 'publish-post', randomBytes(24).toString('base64url'), 'Publish the draft named in the payload.', okConv)
    const okRunId = uuid()
    const okKey = `hook-${okHookId}-w`
    insRun.run(okRunId, 'webhook', okHookId, 'publish-post', okConv, okKey, 'needs_you', t(6), null, null, null, 0)
    const okStamp = JSON.stringify({ run_id: okRunId, isolated: true })
    insMsg.run(uuid(), okConv, 'user', 'Publish the draft named in the payload.', okStamp, null, null, t(6))
    insMsg.run(uuid(), okConv, 'assistant', [
      '[note:1] The draft builds cleanly; pushing it publishes the site.',
      '[tool:1] npm run build',
      '[note:2] Waiting for you: Approve Bash: Push the post to the live site',
    ].join('\n\n'), okStamp, null, null, t(5))
    db.prepare('UPDATE conversations SET pending_question = ? WHERE id = ?').run(JSON.stringify({
      request_id: 'req_fixture_publish',
      tool_name: 'Bash',
      tool_use_id: 'toolu_fixture_publish',
      session_key: okKey,
      run_id: okRunId,
      asked_at: t(5),
      input: { command: 'git push origin main', description: 'Push the post to the live site' },
    }), okConv)

    // 9. A question asked in an ordinary chat — no cron, no webhook, so no run
    // behind it. Its turn is parked (last assistant message has no result) and
    // the conversation carries the pending question with run_id null. This is
    // what Today must surface even though the runs feed knows nothing about it.
    const chatConv = ID.chatAsk
    insConv.run(chatConv, '🧭 Trip idea', t(8), t(6), projects.id, null, null)
    insMsg.run(uuid(), chatConv, 'user', 'Help me plan a weekend somewhere warm.', null, null, null, t(8))
    insMsg.run(uuid(), chatConv, 'assistant', [
      '[note:1] A weekend, warm, from Lisbon — I should pin down the vibe before I dig.',
      '[note:2] Waiting for you: Beach or city for this trip? · How long can you get away?',
    ].join('\n\n'), null, null, null, t(7))
    db.prepare('UPDATE conversations SET pending_question = ? WHERE id = ?').run(JSON.stringify({
      request_id: 'req_fixture_trip',
      tool_name: 'AskUserQuestion',
      tool_use_id: 'toolu_fixture_trip',
      session_key: chatConv,
      run_id: null,
      asked_at: t(7),
      input: {
        questions: [{
          header: 'Trip',
          question: 'Beach or city for this trip?',
          multiSelect: false,
          options: [
            { label: 'Beach', description: 'Sun, sea and not much of a plan' },
            { label: 'City', description: 'Museums, food, a walkable centre' },
          ],
        }, {
          header: 'Length',
          question: 'How long can you get away?',
          multiSelect: false,
          options: [
            { label: 'Two days', description: 'Saturday and Sunday' },
            { label: 'Long weekend', description: 'Friday to Monday' },
            // The catch-all the model adds now and then: the composer is
            // already the free-form answer, so the chip is not drawn.
            { label: 'Other (please specify)', description: 'Something else' },
          ],
        }],
      },
    }), chatConv)

    // 9b. A text Jarvis wants approved before it goes out (review_text): the
    // chat shows it editable, after its last turn. No engine behind it either.
    insConv.run(ID.review, '💬 Running late', t(9), t(3), projects.id, null, null)
    // An email approved earlier in the same chat: the bubble shows where it went.
    insMsg.run(uuid(), ID.review, 'user', 'Email the landlord the signed lease, and ask when the keys can be picked up.', null, null, null, t(9))
    insMsg.run(uuid(), ID.review, 'assistant', "[chunk:1] Here's the email to the landlord.", null, null, null, t(8))
    insMsg.run(uuid(), ID.review, 'user', [
      'Approved:',
      '',
      '> Hello,',
      '>',
      '> Please find the signed lease attached, along with the inventory.',
      '>',
      '> When would suit you for picking up the keys? Any weekday after 5pm works for me.',
      '>',
      '> Thanks, and see you soon.',
    ].join('\n'), JSON.stringify({
      approved: {
        edited: false,
        to: 'Landlord <landlord@example.com>',
        subject: 'Signed lease and key pickup',
        attachments: ['lease-signed.pdf', 'inventory.pdf'],
      },
    }), null, null, t(7))
    insMsg.run(uuid(), ID.review, 'assistant', '[chunk:1] Sent.', null, null, null, t(6))
    // A draft the person cancelled: Jarvis's, read only, not a message from them.
    insMsg.run(uuid(), ID.review, 'assistant', "[chunk:1] And a thank-you to the agency?", null, null, null, t(5.6))
    insMsg.run(uuid(), ID.review, 'assistant', '', JSON.stringify({
      reviewed: { text: 'Thanks for your help with the lease!', edited: false, to: 'Agency <agency@example.com>', cancelled: true },
    }), null, null, t(5.5))
    insMsg.run(uuid(), ID.review, 'user', "Tell Sam on WhatsApp I'll be 15 minutes late for lunch.", null, null, null, t(5))
    // A first draft, closed by a reply that asked for changes: it stays in the
    // reply's bubble, read only, as the person left it (edited here).
    insMsg.run(uuid(), ID.review, 'assistant', "[chunk:1] Here's a message for Sam.", null, null, null, t(4.8))
    insMsg.run(uuid(), ID.review, 'user', 'Less formal, and tell him to order without me', JSON.stringify({
      reviewed: {
        text: 'Dear Sam, I am running approximately fifteen minutes late. My apologies.',
        edited: true,
        note: 'Running late for lunch',
        to: 'Sam (WhatsApp)',
      },
    }), null, null, t(4.5))
    insMsg.run(uuid(), ID.review, 'assistant', [
      "[chunk:1] Here's a message for Sam — change anything, then send.",
      '[note:2] Waiting for you: Review before sending: Running late for lunch',
    ].join('\n\n'), null, null, null, t(4))
    db.prepare('UPDATE conversations SET pending_question = ? WHERE id = ?').run(JSON.stringify({
      request_id: 'req_fixture_review',
      tool_name: 'mcp__jarvis__review_text',
      tool_use_id: null,
      session_key: ID.review,
      run_id: null,
      asked_at: t(4),
      input: {
        text: "Hey Sam! Running about 15 minutes late, sorry — go ahead and order without me if you're hungry.",
        note: 'Running late for lunch',
        to: 'Sam (WhatsApp)',
      },
    }), ID.review)

    // 10. Routines. surf-watch belongs to the Surf chat: three runs with
    // nothing to say left only their line in its log (kept on Surf, no
    // messages), then one with news opened a thread under Surf — unread, so
    // it shows under Surf in the sidebar, and nothing of it is written into
    // Surf. Its own conversation only holds its settings: hidden. price-watch
    // hangs under nothing: a chat of its own, with news. backup-check too,
    // and never had anything to say.
    const insThread = db.prepare(
      `INSERT INTO conversations (id, title, created_at, updated_at, parent_id, notify)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    const runIn = (thread: string, cron: string, name: string, ago: number, result: string, quiet: boolean) => {
      const id = uuid()
      insRun.run(id, 'cron', cron, name, thread, `cron-${cron}-${ago}`, 'done', t(ago), t(ago) + 20, result, null, quiet ? 1 : 0)
      const stamp = JSON.stringify(quiet ? { run_id: id, isolated: true, quiet: true } : { run_id: id, isolated: true })
      insMsg.run(uuid(), thread, 'assistant', '[tool:1] curl surfline', stamp, null, result, t(ago) + 1)
      return id
    }
    insConv.run(ID.surf, '🏄 Surf', t(400), t(25), fixtures.id, null, null)
    insMsg.run(uuid(), ID.surf, 'user', 'Watch Guincho for me and tell me when it is worth going.', null, null, null, t(400))
    insMsg.run(uuid(), ID.surf, 'assistant', '[chunk:1] On it — surf-watch checks every hour.', null, null, 'On it — surf-watch checks every hour.', t(399))
    const surfHome = uuid()
    insThread.run(surfHome, 'surf-watch', t(399), t(399), ID.surf, 'auto')
    db.prepare('UPDATE conversations SET hidden = 1 WHERE id = ?').run(surfHome)
    db.prepare('INSERT INTO crons (id, name, schedule, prompt, conversation_id, thread_id, enabled, last_run) VALUES (?, ?, ?, ?, ?, ?, 0, ?)')
      .run(surfCronId, 'surf-watch', '0 * * * *', 'Check the Guincho forecast.', ID.surf, surfHome, t(25))
    for (const ago of [205, 145, 85]) {
      insRun.run(uuid(), 'cron', surfCronId, 'surf-watch', ID.surf, `cron-${surfCronId}-${ago}`, 'done', t(ago), t(ago) + 20, 'Onshore and messy, 0.8 m — not worth it.', null, 1)
    }
    insThread.run(ID.surfThread, 'Go now — 1.6 m at 12 s', t(25), t(25), ID.surf, 'auto')
    db.prepare('UPDATE conversations SET routine_of = ? WHERE id = ?').run(`cron:${surfCronId}`, ID.surfThread)
    const surfNews = runIn(ID.surfThread, surfCronId, 'surf-watch', 25, '**Go now.** 1.6 m at 12 s, light offshore until 11h — the best window this week.', false)
    // What it was sent, as a real run records it: "Sent automatically · surf-watch" opens the thread.
    db.prepare('INSERT INTO run_triggers (run_id, prompt) VALUES (?, ?)').run(surfNews, 'Check the Guincho forecast.')

    insThread.run(ID.priceThread, 'price-watch', t(600), t(40), null, 'auto')
    db.prepare('INSERT INTO crons (id, name, schedule, prompt, thread_id, enabled, last_run) VALUES (?, ?, ?, ?, ?, 0, ?)')
      .run(priceCronId, 'price-watch', '0 9 * * *', 'Check the price of the Fuji X100.', ID.priceThread, t(40))
    runIn(ID.priceThread, priceCronId, 'price-watch', 1480, 'Still 1 699 € everywhere.', true)
    runIn(ID.priceThread, priceCronId, 'price-watch', 40, 'Dropped to **1 449 €** at Fnac — the lowest in six months.', false)

    insThread.run(ID.quietThread, 'backup-check', t(700), t(70), null, 'auto')
    db.prepare('INSERT INTO crons (id, name, schedule, prompt, thread_id, enabled) VALUES (?, ?, ?, ?, ?, 0)')
      .run(backupCronId, 'backup-check', '0 3 * * *', 'Check last night\'s backup.', ID.quietThread)
    runIn(ID.quietThread, backupCronId, 'backup-check', 70, 'Backup fine — 2.1 GB, 4 min.', true)

    // reading-list: a webhook with a conversation of its own, fired from the
    // share sheet. Its run opens with the shared file, as the person's message
    // — stamped with the run — and, asked for by them, is never quiet.
    insThread.run(ID.reading, 'reading-list', t(300), t(14), null, 'auto')
    db.prepare('INSERT INTO webhooks (id, name, token, prompt, thread_id, enabled) VALUES (?, ?, ?, ?, ?, 1)')
      .run(readingHookId, 'reading-list', randomBytes(24).toString('base64url'), 'File what was shared under the reading list.', ID.reading)
    const readingRun = uuid()
    insRun.run(readingRun, 'webhook', readingHookId, 'reading-list', ID.reading, `hook-${readingHookId}-1`, 'done', t(15), t(14),
      'Filed: *Field Notes on Tides* (0.2 MB).', null, 0)
    db.prepare('INSERT INTO run_triggers (run_id, prompt) VALUES (?, ?)').run(readingRun, 'File what was shared under the reading list.')
    const readingDir = join(config.workspaceDir, 'uploads', ID.reading)
    mkdirSync(readingDir, { recursive: true })
    writeFileSync(join(readingDir, 'field-notes.epub'), 'not really an epub')
    const readingStamp = { run_id: readingRun, isolated: true }
    insMsg.run(uuid(), ID.reading, 'user', '', JSON.stringify({
      attachments: [{
        id: 'field-notes', filename: `${ID.reading}/field-notes.epub`, originalName: 'Field Notes on Tides.epub',
        mimetype: 'application/epub+zip', size: 183061, url: `/api/uploads/files/${ID.reading}/field-notes.epub`,
      }],
      ...readingStamp,
    }), null, null, t(15))
    insMsg.run(uuid(), ID.reading, 'assistant', '[tool:1] Bash: cp field-notes.epub /library/', JSON.stringify(readingStamp), 'activity',
      '📚 Filed: *Field Notes on Tides* (0.2 MB).', t(14))

    // Keys are per account, and the e2e account is what the checks sign in as:
    // every user here gets one, or the page reads "No API keys yet" to them.
    const users = db.prepare('SELECT id FROM users').all() as { id: number }[]
    const insKey = db.prepare('INSERT INTO api_keys (id, user_id, name, key_hash, prefix) VALUES (?, ?, ?, ?, ?)')
    for (const u of users) {
      if (db.prepare('SELECT 1 FROM api_keys WHERE user_id = ? AND name = ?').get(u.id, 'fixture key')) continue
      const key = generateApiKey()
      insKey.run(uuid(), u.id, 'fixture key', hashApiKey(key), keyHint(key))
    }
  })
  tx()
  // Read state, for Today's inbox: most fixture chats are read; the unread
  // thread keeps its three new answers; the brief chat was worth a push
  // (notified, unread); the waiting chats are unread so their cards have the
  // question to show.
  db.prepare(
    `UPDATE conversations SET last_read_at = updated_at + 1, notified_at = NULL
      WHERE id IN (?, ?, ?, ?, ?, ?, ?)`,
  ).run(ID.markdown, ID.activity, ID.app, ID.app2, ID.quoted, ID.unread, ID.scratch)
  db.prepare('UPDATE conversations SET last_read_at = updated_at + 1, notified_at = NULL WHERE id = ?').run(ID.reopen)
  db.prepare('UPDATE conversations SET last_read_at = ? WHERE id = ?').run(t(240), ID.unread)
  db.prepare('UPDATE conversations SET last_read_at = ?, notified_at = ? WHERE id = ?').run(t(120), t(61), ID.brief)
  // The inbox trio: notified (a push went out after it was last read), unread
  // with one exchange already read above the new one, unread to be marked read.
  db.prepare('UPDATE conversations SET last_read_at = ?, notified_at = ? WHERE id = ?').run(t(600), t(35), ID.inboxNotified)
  db.prepare('UPDATE conversations SET last_read_at = ?, notified_at = NULL WHERE id = ?').run(t(300), ID.inboxUnread)
  db.prepare('UPDATE conversations SET last_read_at = ?, notified_at = NULL WHERE id = ?').run(t(800), ID.inboxToRead)
  db.prepare('UPDATE conversations SET last_read_at = created_at - 1, notified_at = NULL WHERE id IN (?, ?, ?, ?)').run(ID.question, ID.approval, ID.chatAsk, ID.review)
  // The surf chat is read; its routine has the one run with news since it
  // was read, worth a push. backup-check never had anything to read.
  db.prepare('UPDATE conversations SET last_read_at = updated_at + 1, notified_at = NULL WHERE id = ?').run(ID.surf)
  db.prepare('UPDATE conversations SET last_read_at = ?, notified_at = ? WHERE id = ?').run(t(30), t(25), ID.surfThread)
  db.prepare('UPDATE conversations SET last_read_at = updated_at + 1 WHERE id = ?').run(ID.quietThread)
  db.prepare('UPDATE conversations SET last_read_at = ? WHERE id = ?').run(t(60), ID.priceThread)

  // Effort is a switch, off unless chosen; the columns' old default says 'high'.
  const ids = Object.values(ID)
  db.prepare(`UPDATE conversations SET effort = 'default' WHERE id IN (${ids.map(() => '?').join(',')})`).run(...ids)
  db.prepare('UPDATE crons SET effort = ? WHERE id IN (?, ?, ?, ?, ?, ?)').run('default', cronId, yearlyId, askCronId, surfCronId, priceCronId, backupCronId)
  db.prepare('UPDATE webhooks SET effort = ? WHERE id IN (?, ?)').run('default', hookId, okHookId)

  console.log('[fixtures] seeded: 3 sections, 14 conversations + 3 threads, 6 crons, 2 webhooks, 7 runs (2 waiting) + 1 chat question, 1 api key per user, 1 e2e user')
}

const FIXTURE_APP_HTML = `<!doctype html>
<html><head><meta charset="utf-8"><title>Fixture app</title>
<style>body{font-family:system-ui,sans-serif;display:grid;place-items:center;height:100vh;margin:0;background:#faf9f7;color:#1a1816}
main{text-align:center}h1{font-weight:600;font-size:20px;margin:0 0 6px}p{color:#9b9590;margin:0}</style></head>
<body><main><h1>Fixture app</h1><p data-testid="fixture-app">Rendered in the side pane.</p></main></body></html>
`

const FIXTURE_SPEC_MD = `# Side pane tabs — spec

**Goal** — show documents beside the chat, the way the app already is.

## Decided
- A tab points at a file; the file stays where it lives.
- One temporary tab per chat, replaced by the next one opened.

## Open
- Pin documents to a topic.

| Kind | Opens |
|---|---|
| doc | rendered in the pane |
| link | framed, with a way out |
`

// Every bridge call, one button each; what comes back is written into #out.
const FIXTURE_BRIDGE_HTML = `<!doctype html><html><head><meta charset="utf-8"><title>Bridge app</title></head>
<body style="font-family:sans-serif;padding:16px">
<h1>Bridge app</h1>
<p id="available"></p>
<p id="kept"></p>
<button id="send">Send</button> <button id="ask">Ask</button> <button id="context">Context</button>
<button id="run">Run</button> <button id="run-other">Run other</button> <button id="prefill">Prefill</button> <button id="badge">Badge</button> <button id="unbadge">Unbadge</button>
<button id="thread">Discuss</button> <button id="thread-again">Discuss again</button>
<pre id="out"></pre>
<script>
  var out = document.getElementById('out')
  document.getElementById('available').textContent = window.jarvis && window.jarvis.available ? 'bridge: on' : 'bridge: off'
  document.getElementById('kept').textContent = 'kept: ' + (localStorage.getItem('fixture-score') || 'nothing')
  document.getElementById('send').onclick = function () { jarvis.send('Hello from the bridge app').then(function () { out.textContent = 'sent' }, function (e) { out.textContent = 'error: ' + e.message }) }
  document.getElementById('ask').onclick = function () { jarvis.ask('What is the answer?').then(function (a) { out.textContent = 'answer: ' + a }, function (e) { out.textContent = 'error: ' + e.message }) }
  document.getElementById('run').onclick = function () { jarvis.run('bridge-hook', { from: 'app' }).then(function () { out.textContent = 'ran' }, function (e) { out.textContent = 'error: ' + e.message }) }
  document.getElementById('run-other').onclick = function () { jarvis.run('fixture-hook', {}).then(function () { out.textContent = 'ran' }, function (e) { out.textContent = 'refused: ' + e.message }) }
  document.getElementById('badge').onclick = function () { jarvis.setBadge(6).then(function () { out.textContent = 'badged' }, function (e) { out.textContent = 'error: ' + e.message }) }
  document.getElementById('unbadge').onclick = function () { jarvis.setBadge(null).then(function () { out.textContent = 'unbadged' }, function (e) { out.textContent = 'error: ' + e.message }) }
  document.getElementById('prefill').onclick = function () { jarvis.prefill({ quote: 'Invoice 42 from the bridge app, due Friday', text: 'Can we pay it' }).then(function () { out.textContent = 'prefilled' }, function (e) { out.textContent = 'error: ' + e.message }) }
  var threadId = null
  document.getElementById('thread').onclick = function () { jarvis.openThread({ quote: 'Subject 7 from the bridge app', text: 'What next' }).then(function (id) { threadId = id; out.textContent = id ? 'thread: ' + id : 'thread: none' }, function (e) { out.textContent = 'error: ' + e.message }) }
  document.getElementById('thread-again').onclick = function () { jarvis.openConversation(threadId).then(function () { out.textContent = 'reopened' }, function (e) { out.textContent = 'error: ' + e.message }) }
  document.getElementById('context').onclick = function () { jarvis.context().then(function (c) { out.textContent = 'chat: ' + c.title }) }
</script>
</body></html>
`
