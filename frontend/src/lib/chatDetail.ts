// How much of a turn's in-between the chat shows. A per-device preference,
// like the theme: the same account can read the full trail on a laptop and
// just the answers on a phone.
//
//   simple    the answers. Short narration that only introduced a step
//             ("Let me check the calendar first…") is left out.
//   detailed  every paragraph Jarvis wrote along the way.

import { useSyncExternalStore } from 'react'

export type ChatDetail = 'simple' | 'detailed'

const KEY = 'jarvis-chat-detail'
const listeners = new Set<() => void>()

function read(): ChatDetail {
  return localStorage.getItem(KEY) === 'detailed' ? 'detailed' : 'simple'
}

export function setChatDetail(detail: ChatDetail): void {
  localStorage.setItem(KEY, detail)
  for (const l of listeners) l()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  // Another tab changing it.
  const onStorage = (e: StorageEvent) => { if (e.key === KEY) listener() }
  window.addEventListener('storage', onStorage)
  return () => {
    listeners.delete(listener)
    window.removeEventListener('storage', onStorage)
  }
}

export function useChatDetail(): ChatDetail {
  return useSyncExternalStore(subscribe, read, () => 'simple')
}
