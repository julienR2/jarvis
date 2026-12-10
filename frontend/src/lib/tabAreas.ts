/**
 * Which of a chat's two areas each of its movable tabs sits in — the main one,
 * after the chat's own tab, or the side panel — and in what order. Threads,
 * documents, links and the archived list move; the chat, its app and a
 * dossier's memory don't.
 *
 * Per device, like the pane view: a phone shows one flat strip and has no use
 * for it beyond the order. A tab nothing says anything about goes to the end
 * of the side panel.
 */
export type Area = 'main' | 'side'
export interface Placement {
  main: string[]
  side: string[]
}

const KEY = 'tab-areas'
const MAX_CHATS = 200
export const EMPTY_PLACEMENT: Placement = { main: [], side: [] }

function load(): Record<string, Placement> {
  try {
    return JSON.parse(localStorage.getItem(KEY) || '{}') as Record<string, Placement>
  } catch {
    return {}
  }
}

export function readPlacement(chatId: string): Placement {
  const p = load()[chatId]
  return p && Array.isArray(p.main) && Array.isArray(p.side) ? p : EMPTY_PLACEMENT
}

export function savePlacement(chatId: string, placement: Placement) {
  const all = load()
  delete all[chatId]
  if (placement.main.length || placement.side.length) all[chatId] = placement
  const keys = Object.keys(all)
  for (const k of keys.slice(0, Math.max(0, keys.length - MAX_CHATS))) delete all[k]
  try {
    localStorage.setItem(KEY, JSON.stringify(all))
  } catch {
    /* site data blocked — the layout lasts until reload */
  }
}

/** The tabs open now (`keys`, in their natural order), split between the two areas. */
export function arrange(keys: string[], placement: Placement): Placement {
  const open = new Set(keys)
  const main = placement.main.filter((k) => open.has(k))
  const placed = new Set(main)
  const side = placement.side.filter((k) => open.has(k) && !placed.has(k))
  for (const k of side) placed.add(k)
  for (const k of keys) if (!placed.has(k)) side.push(k)
  return { main, side }
}

export function areaOf(key: string, placement: Placement): Area {
  return placement.main.includes(key) ? 'main' : 'side'
}

/** `key` moved to `area`, before the tab at `index` there (the end without one). */
export function moveTab(arranged: Placement, key: string, area: Area, index?: number): Placement {
  const next: Placement = {
    main: arranged.main.filter((k) => k !== key),
    side: arranged.side.filter((k) => k !== key),
  }
  const list = next[area]
  // Indexes count the tabs as they were drawn, the dragged one included.
  let at = index ?? list.length
  const from = arranged[area].indexOf(key)
  if (from !== -1 && from < at) at -= 1
  list.splice(Math.max(0, Math.min(at, list.length)), 0, key)
  return next
}

/** `from` renamed `to` where it sits — a new thread getting its id. */
export function renameTab(placement: Placement, from: string, to: string): Placement {
  return {
    main: placement.main.map((k) => (k === from ? to : k)),
    side: placement.side.map((k) => (k === from ? to : k)),
  }
}

export function withoutTab(placement: Placement, key: string): Placement {
  return { main: placement.main.filter((k) => k !== key), side: placement.side.filter((k) => k !== key) }
}
