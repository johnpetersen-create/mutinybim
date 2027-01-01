'use client'
// SPDX-License-Identifier: Apache-2.0
import { useMemo, useSyncExternalStore } from 'react'
import { isLiveElement, type ModelState } from '@permitzip/bim-kernel'
import { roomStudyIdentity as identity, type StudyIdentity as Intent } from '../../contracts/room-study-intent'

const prefix = '#room-study='

// Treat a link as untrusted navigation, even if it came from an agent.
// In particular it carries no scripts, solver settings or approval.
export function roomStudyIntent(hash: string): Intent | null {
  if (!hash.startsWith(prefix) || hash.length > 12000) return null
  try {
    const result = identity.safeParse(JSON.parse(decodeURIComponent(hash.slice(prefix.length))))
    return result.success ? result.data : null
  } catch {
    return null
  }
}

function subscribe(change: () => void) {
  window.addEventListener('hashchange', change)
  return () => window.removeEventListener('hashchange', change)
}

const snapshot = () => window.location.hash

export function useRoomStudyIntent(model: ModelState | null) {
  const hash = useSyncExternalStore(subscribe, snapshot, () => '')
  const intent = useMemo(() => roomStudyIntent(hash), [hash])
  // Retain a mismatched identity so the panel can explain the stale request.
  return model ? intent : null
}

// The trusted host runs the installed room-study example on its own copy.
export function prepareRoomStudy(model: ModelState, spaceId: string, selected?: Intent | null): { plan: Intent } | { refused: string } {
  const { modelId, revision } = model
  const plan = identity.safeParse({ modelId, revision, spaceId, ...(selected?.study && { study: selected.study }) })
  const room = model.elements[spaceId]
  if (!plan.success || room?.kind !== 'space' || !isLiveElement(room) || room.phaseDemolished) {
    return { refused: 'Select an active space in this saved model.' }
  }
  const link = roomStudyIntent(window.location.hash)
  if ((link && (link.modelId !== modelId || link.revision !== revision || link.spaceId !== spaceId)) ||
      JSON.stringify(link?.study) !== JSON.stringify(selected?.study)) {
    return { refused: 'The request changed. Open the latest room study link.' }
  }
  return { plan: plan.data }
}
