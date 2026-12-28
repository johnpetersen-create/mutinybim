import { useEffect, useMemo, useRef, useSyncExternalStore, type RefObject } from 'react'
import { flushSync } from 'react-dom'
import { z } from 'zod'
import { CHORD_MS } from './create-similar'
import { finishShortcut, listenForChords, shortcutBlocked } from './input/shortcut-chords'

export const labels = { line: 'Detail line', text: 'Text', tag: 'Tag', tagAll: 'Tag all',
  dimension: 'Dimension', rect: 'Rectangle', circle: 'Circle', arc: 'Arc', polyline: 'Lines (chain)',
  polygon: 'Polygon', spline: 'Spline', cloud: 'Revision cloud', keynote: 'Keynote' }
export type Action = keyof typeof labels
export type Aliases = Record<string, Action>
const commandIds = new Map<string, Action>([
  ['ID_OBJECTS_TEXT_NOTE', 'text'], ['ID_OBJECTS_DETAIL_CURVES', 'line'],
  ['ID_BUTTON_TAG', 'tag'], ['ID_BUTTON_TAG_ALL', 'tagAll'],
])
const reservedPairs = new Set(['TR', 'AL', 'CC', 'CS', 'RW', 'RF'])
// Fit, Marker and Highlighter act on the first letter. Text can wait for a second key.
const reservedSingles = new Set(['T', 'C', 'A', 'R'])
const names = new Map<string, Action>([
  ['detail line', 'line'], ['detail lines', 'line'], ['text', 'text'], ['text note', 'text'],
  ['tag by category', 'tag'], ['tag all not tagged', 'tagAll'], ['tag all', 'tagAll'],
])
const storageKey = 'mutinybim.drawingShortcuts.v1'

export function available(key: string) {
  return /^[A-Z]{1,2}$/.test(key) && !reservedSingles.has(key) && !reservedPairs.has(key) && !/^[FMH]/.test(key)
}

// Both ends matter: a slow TG must never fall through to G (possibly Tag All).
export function conflictingKey(key: string, aliases: Aliases) {
  return Object.keys(aliases).find(other => key.includes(other) || other.includes(key))
}

const storedAliases: z.ZodType<Aliases> = z.record(
  z.string().refine(available),
  z.custom<Action>(value => typeof value === 'string' && Object.hasOwn(labels, value)),
).refine(aliases => new Set(Object.values(aliases)).size === Object.keys(aliases).length)

function unambiguous(aliases: Aliases) {
  const seen: Aliases = {}
  for (const [key, action] of Object.entries(aliases)) {
    if (conflictingKey(key, seen)) return false
    seen[key] = action
  }
  return true
}

const shortcutFile = z.looseObject({ format: z.literal(storageKey), shortcuts: storedAliases.refine(unambiguous) })

function readStored(userId: string) {
  try {
    return localStorage.getItem(storageKey + ':' + userId)
  } catch {
    return null
  }
}

function decodeStored(raw: string | null): Aliases | null {
  if (raw === null) return {}
  try {
    return storedAliases.safeParse(JSON.parse(raw)).data ?? null
  } catch {
    return null
  }
}

// Older settings may contain a pair and its final letter. Keep them editable but inactive.
function activeAliases(stored: Aliases | null): Aliases {
  return stored && unambiguous(stored) ? stored : {}
}

export function loadAliases(userId: string): Aliases {
  return activeAliases(decodeStored(readStored(userId)))
}

const changed = 'mutinybim:drawing-shortcuts-changed'

function subscribe(notify: () => void) {
  // Storage events only reach other tabs. Notify editors in this document too.
  window.addEventListener('storage', notify)
  window.addEventListener(changed, notify)
  return () => {
    window.removeEventListener('storage', notify)
    window.removeEventListener(changed, notify)
  }
}

export function useShortcutSettings(userId: string) {
  const raw = useSyncExternalStore(subscribe, () => readStored(userId), () => null)
  return useMemo(() => {
    const stored = decodeStored(raw)
    return { raw, stored, aliases: activeAliases(stored) }
  }, [raw])
}

export function saveAliases(userId: string, aliases: Aliases, baseline: string | null) {
  if (readStored(userId) !== baseline) return false
  localStorage.setItem(storageKey + ':' + userId, JSON.stringify(aliases))
  window.dispatchEvent(new Event(changed))
  return true
}

// Only the binding map travels between computers. No account, model or project identifiers.
export function serializeShortcuts(aliases: Aliases) {
  return JSON.stringify({ format: storageKey, shortcuts: aliases }, null, 2)
}

export function parseShortcutFile(text: string): Aliases {
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    throw new Error('This file is not valid JSON. Choose a MutinyBIM shortcuts export.')
  }
  const result = shortcutFile.safeParse(data)
  if (result.success) return result.data.shortcuts
  throw new Error('Choose a MutinyBIM shortcuts file with valid, non-overlapping keys.')
}

export function previewXml(xml: string) {
  if (/<!DOCTYPE/i.test(xml)) throw new Error('Choose a shortcut file without a document type declaration.')
  const doc = new DOMParser().parseFromString(xml, 'application/xml')
  const items = doc.getElementsByTagName('ShortcutItem')
  if (!items.length || doc.querySelector('parsererror')) throw new Error('Choose a Revit keyboard shortcuts XML export.')
  const matches: Aliases = {}
  const seen = new Set<string>()
  let skipped = 0
  for (const item of Array.from(items)) {
    const action = commandIds.get(item.getAttribute('CommandId') ?? '') ?? names.get(item.getAttribute('CommandName')?.trim().toLowerCase() ?? '')
    for (const raw of (item.getAttribute('Shortcuts') ?? '').split('#')) {
      const key = raw.trim().toUpperCase()
      if (!key) continue
      if (action && available(key) && !seen.has(key)) matches[key] = action
      else {
        if (matches[key]) {
          delete matches[key]
          skipped++
        }
        skipped++
      }
      seen.add(key)
    }
  }
  return { matches, skipped }
}

export function useDrawingShortcuts(scope: string | null, aliases: Aliases | undefined, run: (action: Action) => boolean, paper?: RefObject<Element | null>) {
  const latest = useRef(run)
  useEffect(() => { latest.current = run })
  useEffect(() => {
    if (!scope || !aliases) return
    const waitForText = Object.keys(aliases).some(key => key.startsWith('T'))
    let prefix: { key: string; time: number; shifted: boolean } | undefined
    let timer: number | undefined
    const reset = () => {
      prefix = undefined
      window.clearTimeout(timer)
      timer = undefined
    }
    const pointerDown = (e: PointerEvent) => {
      const pendingText = timer !== undefined
      reset()
      if (!pendingText || e.button !== 0 || e.isPrimary === false || !(e.target instanceof Node) ||
          !paper?.current?.contains(e.target) || shortcutBlocked(e.target)) return
      // The overlay's normal pointer handler must see Text on this very press.
      flushSync(() => latest.current('text'))
    }
    return listenForChords(e => {
      const previous = prefix
      reset()
      const key = e.key.toUpperCase()
      const pair = previous && e.timeStamp - previous.time <= CHORD_MS ? previous.key + key : ''
      // Shifted letters can start canvas chords (e.g. Create Similar) but never personal ones.
      if (reservedPairs.has(pair)) return
      if (e.shiftKey) {
        prefix = { key, time: e.timeStamp, shifted: true }
        return
      }
      const action = (previous?.shifted ? undefined : aliases[pair]) ?? aliases[key]
      if (action) {
        if (latest.current(action)) finishShortcut(e)
        return
      }
      prefix = { key, time: e.timeStamp, shifted: false }
      if (key === 'T') {
        // Leave the first key visible to the existing TR listener.
        if (waitForText) {
          timer = window.setTimeout(() => {
            reset()
            if (!shortcutBlocked(document.activeElement)) latest.current('text')
          }, CHORD_MS)
        } else latest.current('text')
      }
    }, reset, pointerDown)
  }, [scope, aliases, paper])
}
