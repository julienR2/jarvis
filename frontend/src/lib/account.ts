import { useSyncExternalStore } from 'react'
import { api, BUILD_APPS_ORIGIN, type AccountMe } from '../api'
import { APPS_ORIGIN_KEY } from './accountState'

/**
 * The account behind this session, as the router in front of per-account
 * backends describes it — and with it, the origin its generated apps open on.
 * An install without a router has no such route: it answers 404, and apps stay
 * on the origin the build was given.
 *
 * The origin is kept in localStorage, so a reload has it before the first
 * frame is built. Until it is known for the first time, no app frame or link
 * is built at all: on a guess, an app could open on the interface's own
 * origin, where it can read the session.
 */
const listeners = new Set<() => void>()
const notify = () => { for (const l of listeners) l() }

let me: AccountMe | null = null

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  // Another tab learning it, or signing out (a null key: everything cleared).
  const onStorage = (e: StorageEvent) => { if (e.key === APPS_ORIGIN_KEY || e.key === null) listener() }
  window.addEventListener('storage', onStorage)
  return () => {
    listeners.delete(listener)
    window.removeEventListener('storage', onStorage)
  }
}

/** Where apps open: '' for the interface's own origin, null while not known yet. */
export function appsOrigin(): string | null {
  const stored = localStorage.getItem(APPS_ORIGIN_KEY)
  // Stored empty: known, and the account has none of its own.
  return stored === null ? null : stored || BUILD_APPS_ORIGIN
}

export function useAppsOrigin(): string | null {
  return useSyncExternalStore(subscribe, appsOrigin)
}

/** The account, or null without a router and until it has answered. */
export function useAccountMe(): AccountMe | null {
  return useSyncExternalStore(subscribe, () => me)
}

/**
 * Asks who this is, and again later if there was no clear answer. Called by
 * the signed-in shell; returns what stops it.
 */
export function watchAccount(): () => void {
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let wait = 1000

  async function ask() {
    const token = localStorage.getItem('token')
    const answer = await api.getAccountMe()
    // Signed out, or in as someone else, while it was on its way.
    if (stopped || localStorage.getItem('token') !== token) return
    if (answer === undefined) {
      timer = setTimeout(ask, wait)
      wait = Math.min(wait * 2, 30_000)
      return
    }
    me = answer
    localStorage.setItem(APPS_ORIGIN_KEY, answer?.appsOrigin?.replace(/\/+$/, '') ?? '')
    notify()
  }

  ask()
  return () => {
    stopped = true
    clearTimeout(timer)
  }
}
