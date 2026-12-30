import { useSyncExternalStore } from 'react'

const HIDDEN_KEY = 'mutiny.walk.controls-hidden'
const listeners = new Set<() => void>()
/** Private browsing: the choice lasts while this page is open. */
let unsaved: boolean | undefined

function hidden(): boolean {
  if (unsaved !== undefined) return unsaved
  try {
    return localStorage.getItem(HIDDEN_KEY) === '1'
  } catch {
    return false
  }
}

export function setWalkControlsHidden(next: boolean): void {
  try {
    localStorage.setItem(HIDDEN_KEY, next ? '1' : '0')
    unsaved = undefined
  } catch {
    unsaved = next
  }
  for (const listen of listeners) listen()
}

function subscribe(listen: () => void): () => void {
  listeners.add(listen)
  return () => { listeners.delete(listen) }
}

/** Whether H has put the walk's controls away. Everything drawn over a walk follows it. */
export function useWalkControlsHidden(): boolean {
  return useSyncExternalStore(subscribe, hidden, () => false)
}
