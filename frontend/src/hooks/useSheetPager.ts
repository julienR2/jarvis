import { useEffect, useRef } from 'react'
import { flushSync } from 'react-dom'

/** What an app's frame forwards of a touch (backend/src/app-swipe-bridge.ts, as for useSwipeToOpen). */
interface FrameSwipe {
  type: 'jarvis:swipe'
  phase: 'start' | 'move' | 'end' | 'cancel' | 'yield'
  x: number
  y: number
  owned?: boolean
  canLeft?: boolean
  canRight?: boolean
}

/** -1: the page before (a swipe right), 1: the page after (a swipe left). */
export type PageStep = -1 | 1

/** Under this many px, a touch isn't a swipe yet. */
const SLOP = 10
const OUT_MS = 140
const IN_MS = 180

/**
 * The launcher sheet's tabs as pages (docs/launcher.md, *The sheet*): a
 * sideways swipe on the element `ref` is put on moves it with the finger;
 * let go past a quarter of its width (or flicked), the page goes out that
 * way, `go` changes the tab, and the next one slides in from the other side.
 * With no page that way (`can`), it gives a little and comes back.
 *
 * What would use the swipe keeps it: a horizontal scroller under the finger
 * that can still move that way (a code block, a table, the tab strip), and in
 * a Jarvis app's frame — whose touches never reach this page — a scroller of
 * the app's or a touch the app handles itself, as its swipe bridge reports
 * them (the same messages the sidebar's swipe reads). Once the pager has the
 * swipe, it tells the frame (`jarvis:swipe-claim`), which stops scrolling.
 */
export function useSheetPager(enabled: boolean, can: (step: PageStep) => boolean, go: (step: PageStep) => void) {
  const ref = useRef<HTMLDivElement>(null)
  const latest = useRef({ can, go })
  latest.current = { can, go }

  useEffect(() => {
    const el = ref.current
    if (!enabled || !el) return
    let x0 = 0
    let y0 = 0
    let t0 = 0
    let dx = 0
    // maybe: not decided yet; paging: ours; off: someone else's, to the end of the touch.
    let phase: 'idle' | 'maybe' | 'paging' | 'off' = 'idle'
    let canScroll: ((dx: number) => boolean) | null = null
    let turning = false
    const timers: ReturnType<typeof setTimeout>[] = []

    const place = (px: number, ms = 0) => {
      el.style.transition = ms ? `translate ${ms}ms ease-out` : 'none'
      el.style.translate = px ? `${px}px` : ''
    }

    function begin(x: number, y: number, scrolls: ((dx: number) => boolean) | null, owned = false) {
      x0 = x
      y0 = y
      t0 = Date.now()
      dx = 0
      canScroll = scrolls
      phase = owned || turning ? 'off' : 'maybe'
    }

    /** Returns whether the pager has the swipe. */
    function move(x: number, y: number): boolean {
      if (phase === 'off' || phase === 'idle') return false
      const ddx = x - x0
      const ddy = y - y0
      if (phase === 'maybe') {
        if (Math.abs(ddx) < SLOP && Math.abs(ddy) < SLOP) return false
        if (Math.abs(ddy) >= Math.abs(ddx) || canScroll?.(ddx)) {
          phase = 'off'
          return false
        }
        phase = 'paging'
      }
      dx = latest.current.can(ddx < 0 ? 1 : -1) ? ddx : ddx * 0.25
      place(dx)
      return true
    }

    function end() {
      if (phase !== 'paging') { phase = 'idle'; return }
      phase = 'idle'
      const width = el!.clientWidth || 1
      const step: PageStep = dx < 0 ? 1 : -1
      const speed = Math.abs(dx) / Math.max(1, Date.now() - t0)
      const far = Math.abs(dx) > width / 4 || (speed > 0.4 && Math.abs(dx) > 24)
      if (!far || !latest.current.can(step)) { place(0, IN_MS); return }
      turning = true
      place(-step * width, OUT_MS)
      timers.push(setTimeout(() => {
        flushSync(() => latest.current.go(step))
        // The new page comes in from the other side; a swipe may take it on meanwhile.
        turning = false
        place(step * width)
        void el!.offsetWidth
        place(0, IN_MS)
      }, OUT_MS))
    }

    function cancel() {
      if (phase === 'paging') place(0, IN_MS)
      phase = 'idle'
    }

    // This page's own touches.
    const onStart = (e: TouchEvent) => {
      // The nearest ancestor that really scrolls sideways (overflow-x auto or
      // scroll, with more to show), as the sidebar's swipe finds it.
      let scroller: HTMLElement | null = null
      for (let n = e.target as HTMLElement | null; n && n !== el; n = n.parentElement) {
        if (n.scrollWidth > n.clientWidth + 1) {
          const ox = getComputedStyle(n).overflowX
          if (ox === 'auto' || ox === 'scroll') { scroller = n; break }
        }
      }
      const sc = scroller
      begin(e.touches[0].clientX, e.touches[0].clientY, sc && ((d) =>
        d > 0 ? sc.scrollLeft > 1 : sc.scrollLeft < sc.scrollWidth - sc.clientWidth - 1))
    }
    const onMove = (e: TouchEvent) => {
      if (move(e.touches[0].clientX, e.touches[0].clientY) && e.cancelable) e.preventDefault()
    }
    el.addEventListener('touchstart', onStart, { passive: true })
    el.addEventListener('touchmove', onMove, { passive: false })
    el.addEventListener('touchend', end)
    el.addEventListener('touchcancel', cancel)

    // An app frame's, forwarded by its swipe bridge, in the frame's coordinates.
    let claimed = false
    function onMessage(e: MessageEvent) {
      const d = e.data as FrameSwipe | null
      if (d?.type !== 'jarvis:swipe') return
      const frame = Array.from(el!.querySelectorAll('iframe')).find((f) => f.contentWindow === e.source)
      if (!frame) return
      const r = frame.getBoundingClientRect()
      const x = r.left + d.x
      const y = r.top + d.y
      switch (d.phase) {
        case 'start':
          claimed = false
          begin(x, y, (ddx) => !!(ddx > 0 ? d.canLeft : d.canRight), !!d.owned)
          break
        case 'move':
          if (move(x, y) && !claimed) {
            claimed = true
            ;(e.source as Window).postMessage({ type: 'jarvis:swipe-claim' }, '*')
          }
          break
        // The app took the touch for itself before the pager did.
        case 'yield':
          if (phase !== 'paging') phase = 'off'
          break
        case 'end':
          end()
          break
        case 'cancel':
          cancel()
          break
      }
    }
    window.addEventListener('message', onMessage)

    return () => {
      el.removeEventListener('touchstart', onStart)
      el.removeEventListener('touchmove', onMove)
      el.removeEventListener('touchend', end)
      el.removeEventListener('touchcancel', cancel)
      window.removeEventListener('message', onMessage)
      timers.forEach(clearTimeout)
      el.style.translate = ''
      el.style.transition = ''
    }
  }, [enabled])

  return ref
}
