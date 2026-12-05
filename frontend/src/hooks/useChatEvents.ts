import { useEffect, useRef, useState } from 'react'
import { connectEvents, type ChatEvent } from '../api'
import { useChatStore } from '../stores/chatStore'
import { useTabsStore } from '../stores/tabsStore'

// Subscribes to the per-conversation SSE stream and dispatches into the chat store.
// Returns a key that bumps when the backend reports an app refresh, so callers
// can pass it to AppPreview's `refreshKey` to force the iframe to reload.
//
// `tabs`: also keep the chat's tabs in step. Off for a share-link visitor —
// tabs are the owner's, and asking for them would bounce the visitor to login.
export function useChatEvents(conversationId: string | undefined, { tabs = true }: { tabs?: boolean } = {}): {
  appRefreshKey: number
  bumpApp: () => void
} {
  const [appRefreshKey, setAppRefreshKey] = useState(0)
  const bumpApp = () => setAppRefreshKey((k) => k + 1)

  const convIdRef = useRef(conversationId)
  useEffect(() => {
    convIdRef.current = conversationId
  }, [conversationId])

  useEffect(() => {
    if (!conversationId) return
    const store = useChatStore.getState()
    store.setProcessing(conversationId, false)
    store.clearLive(conversationId)
    store.loadConversation(conversationId)
    store.loadRuns(conversationId)

    const handleEvent = (ev: ChatEvent) => {
      const cid = convIdRef.current
      if (!cid) return
      const s = useChatStore.getState()
      switch (ev.type) {
        case 'message':
          // The authoritative row supersedes whatever was streaming into the
          // live buffer, so drop it here rather than letting both render.
          if (ev.message.role === 'assistant') s.clearLive(cid)
          s.upsertMessage(cid, ev.message)
          break
        case 'delta':
          s.appendDelta(cid, ev.text)
          break
        case 'conversation':
          if (ev.title) s.setTitleFromEvent(cid, ev.title)
          break
        case 'thinking':
          s.setProcessing(cid, ev.thinking)
          break
        case 'runs':
          s.setActiveRuns(cid, ev.runs)
          break
        case 'question':
          s.setPendingQuestion(cid, ev.question)
          break
        case 'usage':
          s.setContextUsage(cid, ev.contextTokens, ev.contextWindow)
          break
        case 'tabs':
          if (tabs) useTabsStore.getState().setTabs(cid, ev.tabs, ev.focus)
          break
        case 'tab_updated':
          useTabsStore.getState().bump(ev.tab_id)
          break
        case 'app_updated':
          s.loadConversation(cid)
          setAppRefreshKey((k) => k + 1)
          break
      }
    }

    let wasConnected = false
    const conn = connectEvents(conversationId, handleEvent, (status) => {
      // The chat is loaded before the stream is up, so a turn that ends in
      // between (a fast answer, a local model) lands in neither: the load
      // was too early to see it, the stream too late to hear it — and the
      // question sat there unanswered until a reload. On a reconnect, and on
      // the first connect while the last thing loaded still awaits an answer,
      // load it again.
      const msgs = useChatStore.getState().messages[conversationId]
      const awaiting = !msgs || msgs[msgs.length - 1]?.role === 'user'
      if (status && (wasConnected || awaiting)) {
        useChatStore.getState().resyncConversation(conversationId)
      }
      // Tabs load once the stream is up (and again on every reconnect): none
      // opened meanwhile is missed, and landing on a chat sends no extra
      // request alongside the ones that mark it read.
      if (status && tabs) useTabsStore.getState().load(conversationId)
      wasConnected = true
    })

    return () => conn.close()
  }, [conversationId, tabs])

  return { appRefreshKey, bumpApp }
}
