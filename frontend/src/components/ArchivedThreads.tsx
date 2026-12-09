import { ArchiveRestore, Clock, Hash, Link2 } from 'lucide-react'
import type { Conversation } from '../api'
import { relative } from '../lib/runs'
import { archiveDeadline, routineKindOf, threadTitle } from '../lib/threads'
import { SubChatRow } from './SubChatRow'

/**
 * A chat's archived threads, as a tab of its side pane (reached from the
 * chat's ⋯ menu). Each opens beside the chat as any thread does, or comes back
 * into the chat's list; left alone, the Archive deletes it after a week.
 */
export default function ArchivedThreads({ threads, onOpen, onRestore }: {
  threads: Conversation[]
  onOpen: (id: string) => void
  onRestore: (id: string) => void
}) {
  return (
    <div className='flex-1 overflow-y-auto p-2' data-testid='archived-threads'>
      {threads.length === 0 ? (
        <p className='px-2.5 py-6 text-center text-[12.5px] text-text-muted'>No archived threads.</p>
      ) : (
        <>
          <p className='px-2.5 pb-2 pt-1 text-[11.5px] text-text-muted'>
            Put away. Each is deleted a week after it was archived, unless brought back.
          </p>
          {threads.map((t) => {
            const kind = routineKindOf(t)
            return (
              <SubChatRow
                key={t.id}
                testId='thread-row'
                icon={kind === 'cron' ? <Clock size={12} className='text-text-muted' /> : kind === 'webhook' ? <Link2 size={12} className='text-text-muted' /> : <Hash size={12} className='text-accent' />}
                title={threadTitle(t.title)}
                right={<span title={`Deleted ${t.archived_at ? archiveDeadline(t.archived_at) : 'soon'}`}>{relative(t.updated_at)}</span>}
                onOpen={() => onOpen(t.id)}
                actions={[{ label: `Bring back ${t.title}`, icon: <ArchiveRestore size={12} />, run: () => onRestore(t.id) }]}
              />
            )
          })}
        </>
      )}
    </div>
  )
}
