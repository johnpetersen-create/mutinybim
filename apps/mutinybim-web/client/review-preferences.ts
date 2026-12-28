import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { z } from 'zod'
import { ReviewMarker as Marker, reviewProgressNamespace } from '@permitzip/bim-editor/host'
import type { EditorPreferences, EditorPreferenceState, EditorPreferenceValue } from '@permitzip/bim-editor-host'

const MarkerReply = z.object({ marker: Marker.nullable(), missing: z.literal(true).optional() })

async function readMarker(reply: Response): Promise<EditorPreferenceValue> {
  const parsed = MarkerReply.safeParse(await reply.json())
  if (!parsed.success) throw new Error('Review marker reply was not understood')
  return parsed.data.missing ? { missing: true } : parsed.data.marker
}

/** The hosted app persists only Main's personal marker. All other preference namespaces use the tab store. */
export function hostedReviewPreferences(fallback: EditorPreferences, input: { readonly userId: string; readonly modelId: string; readonly providerId: string }): EditorPreferences {
  const namespace = reviewProgressNamespace(input.providerId, input.userId, input.modelId, input.modelId)
  const url = `/api/hosted/models/${encodeURIComponent(input.modelId)}/main-review-marker`
  const headers = { 'x-expected-user-id': input.userId }
  return {
    usePreferences<T extends Record<string, EditorPreferenceValue | undefined>>(key: string, defaults: T): EditorPreferenceState<T> {
      const local = fallback.usePreferences(key, defaults)
      // A return from a branch starts a new read, even for the same account.
      const enabled = key === namespace
      const scope = useMemo(() => enabled ? { key } : null, [key, enabled])
      const active = useRef<{ scope: typeof scope; signal: AbortSignal } | null>(null)
      const [remote, setRemote] = useState<{ readonly scope: typeof scope; readonly marker: EditorPreferenceValue; readonly readUnavailable?: boolean } | null>(null)
      useEffect(() => {
        if (!scope) return
        const request = new AbortController()
        const { signal } = request
        active.current = { scope, signal }
        void fetch(url, { headers, signal, credentials: 'same-origin', cache: 'no-store' }).then(async (reply) => {
          if (!reply.ok) throw new Error('Review marker unavailable')
          const marker = await readMarker(reply)
          if (!signal.aborted) setRemote({ scope, marker })
        }).catch(() => { if (!signal.aborted) setRemote({ scope, marker: null, readUnavailable: true }) })
        return () => request.abort()
      }, [scope])
      const save = useCallback(async <K extends keyof T & string>(field: K, value: T[K]) => {
        const request = active.current
        if (!request || request.scope !== scope || request.signal.aborted) throw new Error('Reload the editor before marking a version.')
        const checkpoint = Marker.safeParse(value)
        if (field !== 'marker' || !checkpoint.success) throw new Error('This private preference stores only the Main review marker.')
        const reply = await fetch(url, {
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
