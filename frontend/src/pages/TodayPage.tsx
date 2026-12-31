import { useCallback, useState } from 'react'
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { CheckCheck } from 'lucide-react'
import ChatInput from '../components/ChatInput'
import { useModelCatalogue } from '../components/ModelSelector'
import InboxCard from '../components/InboxCard'
import { SearchButton, SidebarToggle } from '../components/ContentLayout'
import { api, type Effort, type RunListItem, type UpcomingCron } from '../api'
import { useChatStore } from '../stores/chatStore'
import { BASE_PATH } from '../base'
import { reloadRecentRuns, upcomingLabel, useRunsNudge } from '../lib/runs'
import { useInbox, type InboxEntry } from '../lib/inbox'
import { startChat } from '../lib/outbox'
import { createRoutine } from '../lib/routines'

/**
 * Home — what is new, and where a new chat starts.
 *
 * One line of welcome, then every chat with something new, one row each: the
 * ones waiting on you (a question, an approval, a failed run), answered in
 * place; then the rest, those worth a notification first, newest first within
 * each. A row leaves when you mark it read, open it, or answer. What Jarvis
 * will do next closes the list.
 *
 * The composer sits at the bottom, where it is in every chat. "New chat" opens
 * this page with it focused, and the chat only exists once something is sent.
 */
export default function TodayPage() {
  const navigate = useNavigate()
  // `?routine=cron|webhook` (the Routines page's New routine): the composer
  // opens on the routine's settings.
  const asked = useSearchParams()[0].get('routine')
  const routineKind = asked === 'cron' || asked === 'webhook' ? asked : null
  // Set by "New chat" — a fresh token each press, so the focus happens again.
  const navState = useLocation().state as { compose?: number; draft?: string } | null
  const composeKey = navState?.compose
  // A request started elsewhere ("Edit in chat" on a skill) lands in the composer.
  const draft = navState?.draft
  // Since yesterday: a failure from last night still waits, a run started late
  // is still running.
  const { entries, runs, error: loadError } = useInbox()
  const [starting, setStarting] = useState(false)
  // The new chat's first message runs on what's picked here.
  const catalogueDefault = useModelCatalogue().default
  const [picked, setPicked] = useState<string | null>(null)
  const [effort, setEffort] = useState<Effort>('default')
  const model = picked ?? catalogueDefault

  // The composer opens a fresh chat with what was sent: the conversation is
  // created and opened right away, and the chat shows the rest arriving — the
  // uploads finishing, the transcription, then the answer (lib/outbox).
  async function start(what: Parameters<typeof startChat>[0]) {
    if (starting) return
    setStarting(true)
    try {
      navigate(`/c/${await startChat(what, model, effort)}`)
    } catch (err) {
      console.error('Could not start the chat:', err)
      window.__jarvisToast?.error("Couldn't start the chat — try again.")
      setStarting(false)
    }
  }

  async function retry(run: RunListItem) {
    await api.retryRun(run.id)
    await reloadRecentRuns()
  }
  async function stop(run: RunListItem) {
    await api.stopRun(run.id)
    await reloadRecentRuns()
  }
  // ✓ on a row: the chat is read. A failure is put away too — it has no
  // unread to clear, so the run's own flag is what removes it.
  async function markRead(entry: InboxEntry) {
    useChatStore.getState().markRead(entry.conv.id)
    if (entry.failed) {
      await api.dismissRun(entry.failed.run.id).catch(() => {})
      await reloadRecentRuns()
    }
  }

  // What waits on you is never swept by "mark all": an answer or a decision
  // is still owed there.
  const waiting = entries.filter((e) => e.reason === 'action')
  const news = entries.filter((e) => e.reason !== 'action')
  function markAllRead() {
    for (const e of news) useChatStore.getState().markRead(e.conv.id)
  }
  const summary = [
    waiting.length && `${waiting.length} ${waiting.length === 1 ? 'thing needs' : 'things need'} you`,
    news.length && `${news.length} new`,
  ].filter(Boolean).join(', ') || (runs ? 'All caught up' : '')
  const dateLine = new Date().toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' })

  const row = (e: InboxEntry) => (
    <InboxCard
      key={e.conv.id}
      conversation={e.conv}
      runs={e.runs}
      failed={e.failed}
      reason={e.reason}
      at={e.at}
      onOpen={() => navigate(`/c/${e.conv.id}`)}
      onRead={() => markRead(e)}
      onRetry={retry}
      onStop={stop}
    />
  )

  return (
    <div className='flex h-full flex-col'>
      <div className='flex h-12 shrink-0 items-center px-3 md:hidden'>
        <SidebarToggle />
        <span className='flex-1' />
        <SearchButton />
      </div>

      <div className='min-h-0 flex-1 overflow-y-auto'>
        <div className='mx-auto w-full min-w-0 max-w-3xl px-4 pb-8 pt-2 md:px-6 md:pt-11'>
          <header className='flex items-center gap-3.5'>
            <img
              src={`${BASE_PATH}/images/jarvis_wave.gif`}
              alt='Jarvis'
              className='h-14 w-14 shrink-0 mix-blend-multiply dark:mix-blend-screen'
            />
            <div className='min-w-0'>
              <h1 className='text-2xl font-medium leading-tight text-text-primary'>{getGreeting()}</h1>
              <p className='mt-0.5 text-sm text-text-muted'>
                {dateLine}
                {summary && <>. <span data-testid='today-summary'>{summary}.</span></>}
              </p>
            </div>
          </header>

          {loadError && runs === null && (
            <div className='py-6 text-sm text-text-muted'>
              Couldn't load today's inbox. <button onClick={() => reloadRecentRuns()} className='underline hover:text-text-primary'>Try again</button>
            </div>
          )}

          {entries.length > 0 && (
            <div data-testid='today-inbox'>
              {waiting.length > 0 && <Group title='Needs you'>{waiting.map(row)}</Group>}
              {news.length > 0 && (
                <Group
                  title='New'
                  action={news.length > 1 && (
                    <button
                      onClick={markAllRead}
                      className='inline-flex items-center gap-1 rounded-lg px-2 py-0.5 text-xs text-text-muted transition-colors hover:bg-surface2 hover:text-text-primary'
                      title='Mark every chat here read, except what waits on you'
                    >
                      <CheckCheck size={13} /> Mark all read
                    </button>
                  )}
                >
                  {news.map(row)}
                </Group>
              )}
            </div>
          )}
          <ComingUp />
        </div>
      </div>

      <section aria-label='New chat' className='mx-auto w-full max-w-3xl shrink-0 px-4 pb-4 pt-2 md:px-6'>
        <ChatInput
          onSend={() => {}}
          onSendNow={(text, files) => start({ kind: 'message', text, files })}
          onSendAudio={(audio, { text, files }) => start({ kind: 'voice', audio, text, files })}
          draftKey='today'
          onCancel={() => {}}
          isProcessing={false}
          focusKey={composeKey}
          initialText={draft}
          compact
          model={model}
          effort={effort}
          onModelChange={setPicked}
          onEffortChange={setEffort}
          onCreateRoutine={async (r) => {
            const id = await createRoutine(r, { model, effort })
            navigate(`/c/${id}`)
          }}
          routineKind={routineKind}
        />
      </section>
    </div>
  )
}

function Group({ title, action, children }: { title: string; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className='mt-6'>
      <div className='flex h-8 items-center justify-between border-b border-border/70'>
        <h2 className='text-[13px] font-semibold text-text-secondary'>{title}</h2>
        {action}
      </div>
      {children}
    </section>
  )
}

/** The routines about to run, within a day: at most four, the soonest first. */
function ComingUp() {
  const navigate = useNavigate()
  const [crons, setCrons] = useState<UpcomingCron[]>([])
  const load = useCallback(() => {
    const horizon = Date.now() / 1000 + 86_400
    api.getUpcomingCrons()
      .then((all) => setCrons(all.filter((c) => c.next_run && c.next_run < horizon).slice(0, 4)))
      .catch(() => {}) // nothing listed is the right failure for a hint
  }, [])
  useRunsNudge(load)
  if (crons.length === 0) return null
  return (
    <div data-testid='today-upcoming'>
      <Group title='Coming up'>
        <ul className='pt-1.5'>
          {crons.map((c) => (
            <li key={c.id}>
              <button
                onClick={() => navigate(c.conversation_id ? `/c/${c.conversation_id}` : `/routines?edit=${c.id}`)}
                className='flex w-full items-baseline gap-3 rounded-lg py-1 text-left text-[13.5px] text-text-secondary transition-colors hover:text-accent'
              >
                <span className='w-28 shrink-0 tabular-nums text-text-muted'>{upcomingLabel(c.next_run!)}</span>
                <span className='min-w-0 truncate'>{c.name}</span>
              </button>
            </li>
          ))}
        </ul>
      </Group>
    </div>
  )
}

function getGreeting(): string {
  const hour = new Date().getHours()
  if (hour < 5) return 'Good night'
  if (hour < 12) return 'Good morning'
  if (hour < 18) return 'Good afternoon'
  return 'Good evening'
}
