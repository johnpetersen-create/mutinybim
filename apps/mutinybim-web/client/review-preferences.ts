import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { z } from 'zod'
import { parseBranchModelId } from '@permitzip/bim-kernel'
import { parseReviewProgressNamespace, ReviewMarker as Marker } from '@permitzip/bim-editor/host'
import type { EditorPreferences, EditorPreferenceState, EditorPreferenceValue } from '@permitzip/bim-editor-host'

const MarkerReply = z.object({ marker: Marker.nullable(), missing: z.literal(true).optional() })

async function readMarker(reply: Response): Promise<EditorPreferenceValue> {
  const parsed = MarkerReply.safeParse(await reply.json())
  if (!parsed.success) throw new Error('Review marker reply was not understood')
  return parsed.data.missing ? { missing: true } : parsed.data.marker
}

function resolveMarkerUrl(key: string, providerId: string, userId: string, modelId: string, branches: boolean): string | null {
  const parsed = parseReviewProgressNamespace(key)
  if (!parsed || parsed.providerId !== providerId || parsed.userId !== userId || parsed.projectId !== modelId) return null
  const base = `/api/hosted/models/${encodeURIComponent(modelId)}/review-marker`
  if (parsed.modelId === modelId) return base
  if (!branches) return null
  const branch = parseBranchModelId(parsed.modelId)
  if (!branch || branch.baseModelId !== modelId) return null
  return `${base}?branch=${encodeURIComponent(branch.branchId)}`
}

/**
 * The hosted app persists each person's private review marker on Main and on each branch or named
 * copy of this model. Other models, other accounts, and non-marker preferences stay in the tab store.
 */
export function hostedReviewPreferences(
  fallback: EditorPreferences,
  input: { readonly userId: string; readonly modelId: string; readonly providerId: string; readonly branches?: boolean },
): EditorPreferences {
  const allowBranches = input.branches !== false
  const headers = { 'x-expected-user-id': input.userId }
  return {
    usePreferences<T extends Record<string, EditorPreferenceValue | undefined>>(key: string, defaults: T): EditorPreferenceState<T> {
      const local = fallback.usePreferences(key, defaults)
      const url = resolveMarkerUrl(key, input.providerId, input.userId, input.modelId, allowBranches)
      // Switching between Main and any branch/copy starts a fresh read for that exact line.
      const scope = useMemo(() => url ? { key, url } : null, [key, url])
      const active = useRef<{ scope: typeof scope; signal: AbortSignal } | null>(null)
      const [remote, setRemote] = useState<{ readonly scope: typeof scope; readonly marker: EditorPreferenceValue; readonly readUnavailable?: boolean } | null>(null)
      useEffect(() => {
        if (!scope) return
        const request = new AbortController()
        const { signal } = request
        active.current = { scope, signal }
        void fetch(scope.url, { headers, signal, credentials: 'same-origin', cache: 'no-store' }).then(async (reply) => {
          if (!reply.ok) throw new Error('Review marker unavailable')
          const marker = await readMarker(reply)
          if (!signal.aborted) setRemote({ scope, marker })
        }).catch(() => { if (!signal.aborted) setRemote({ scope, marker: null, readUnavailable: true }) })
        return () => request.abort()
      }, [scope])
      const save = useCallback(async <K extends keyof T & string>(field: K, value: T[K]) => {
        const request = active.current
        if (!scope || !request || request.scope !== scope || request.signal.aborted) throw new Error('Reload the editor before marking a version.')
        const checkpoint = Marker.safeParse(value)
        if (field !== 'marker' || !checkpoint.success) throw new Error('This private preference stores only a personal review marker.')
        const reply = await fetch(scope.url, {
          method: 'POST', credentials: 'same-origin', cache: 'no-store', signal: request.signal,
          headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(checkpoint.data),
        })
        const marker = reply.ok ? Marker.safeParse(await readMarker(reply)) : null
        if (!marker?.success || marker.data.versionId !== checkpoint.data.versionId || marker.data.revision !== checkpoint.data.revision) {
          throw new Error('The review marker could not be saved for this exact version. Reload the editor and try again.')
        }
        if (!request.signal.aborted) setRemote({ scope, marker: marker.data })
      }, [scope])
      return useMemo(() => {
        if (!scope) return local
        const state = remote?.scope === scope ? remote : null
        return { values: { ...defaults, marker: state?.marker ?? null }, loaded: !!state, readUnavailable: state?.readUnavailable, set: save }
      }, [defaults, local, remote, save, scope])
    },
  }
}
