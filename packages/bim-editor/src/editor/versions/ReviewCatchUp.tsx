'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import type { EditorPreferenceValue } from '@permitzip/bim-editor-host'
import { parseBranchModelId, type SavedVersion } from '@permitzip/bim-kernel'
import { Alert, AlertDescription, AlertTitle, Button, Card, Spinner } from '@permitzip/bim-ui'
import { ReviewMarker, reviewProgressNamespace, useEditorHost } from '../../host'
import type { VersionEntry } from '../../contracts/building-model/branch-versions'
import { ask, type BranchChannel } from '../branches/useBranches'

const DEFAULTS: { readonly marker: EditorPreferenceValue } = { marker: null }

function orderedCheckpoints<T extends SavedVersion>(versions: readonly T[], modelId: string): T[] {
  // Several named saves can pin the same revision. List rows are sorted by
  // label there, so use save time and a stable ID tie-break on both reads.
  return versions.filter((version) => version.modelId === modelId && ReviewMarker.safeParse(version).success).sort((a, b) =>
    b.revision - a.revision || Date.parse(b.savedAt) - Date.parse(a.savedAt) ||
    (b.versionId > a.versionId ? 1 : b.versionId < a.versionId ? -1 : 0))
}

export interface ReviewCatchUpProps {
  readonly projectId: string
  readonly modelId: string
  readonly entries: readonly VersionEntry[]
  readonly channel: BranchChannel | null
  readonly savedListStale: boolean
  readonly isCurrent: (channel: BranchChannel, modelId: string) => boolean
  readonly refresh: () => void
  readonly jumpTo: (key: string) => void
}

/** Anonymous and shared local identities never enter the preference hook. */
export function ReviewCatchUp(props: ReviewCatchUpProps) {
  const host = useEditorHost()
  const { reviewerProgress: capability, accountReviewModelId } = host.capabilities
  const tabOnly = capability === 'browser' ? !!parseBranchModelId(props.modelId) : capability === 'account' && accountReviewModelId && accountReviewModelId !== props.modelId
  const scope = tabOnly ? 'tab' : capability
  if (!scope || !host.identity.userId.trim()) return null
  const namespace = reviewProgressNamespace(host.identity.provider?.id ?? 'host', host.identity.userId, props.projectId, props.modelId, scope === 'tab')
  return <PersonalReviewCatchUp key={namespace} {...props} namespace={namespace} scope={scope} />
}

function PersonalReviewCatchUp({ namespace, scope, modelId, entries, channel, savedListStale, isCurrent, refresh, jumpTo }: ReviewCatchUpProps & { readonly namespace: string; readonly scope: 'account' | 'browser' | 'tab' }) {
  const preferences = useEditorHost().preferences.usePreferences(namespace, DEFAULTS)
  const current = Boolean(channel && isCurrent(channel, modelId))
  const readScope = useMemo(() => ({ channel, current, savedListStale }), [channel, current, savedListStale])
  const [pending, setPending] = useState<typeof readScope | null>(null)
  const [problem, setProblem] = useState<{ readonly scope: typeof readScope; readonly message: string } | null>(null)
  const busy = pending === readScope
  const error = problem?.scope === readScope ? problem.message : null
  const request = useRef(0)
  useEffect(() => () => { request.current += 1 }, [readScope])

  const versions = useMemo(() => orderedCheckpoints(entries.flatMap((entry) => entry.kind === 'saved' && entry.revision === entry.version.revision ? [entry.version] : []), modelId), [entries, modelId])
  const latest = versions[0]
  const marker = preferences.values.marker
  const saved = ReviewMarker.safeParse(marker).data
  const index = saved ? versions.findIndex((version) => version.versionId === saved.versionId && version.revision === saved.revision) : -1
  const marked = versions[index]
  const firstLater = index > 0 ? versions[index - 1] : null
  const changes = Math.max(0, index)
  const tied = latest && latest.revision === versions[1]?.revision

  async function markLatest() {
    if (!latest || !channel || !current || savedListStale || !preferences.loaded || preferences.readUnavailable || busy) return
    const attempt = ++request.current
    setPending(readScope)
    setProblem(null)
    try {
      // Check the same authenticated model at the moment of marking. Nothing
      // is written if the displayed checkpoint was removed or superseded.
      const read = await ask(channel, { type: 'version_list' }, 'versions')
      if (request.current !== attempt || !isCurrent(channel, modelId)) return
      const checkpoints = orderedCheckpoints(read.versions, modelId)
      const changed = checkpoints.length !== versions.length || checkpoints.some((version, i) =>
        version.versionId !== versions[i]?.versionId || version.revision !== versions[i]?.revision)
      if (changed || latest.revision > read.head) {
        setProblem({ scope: readScope, message: 'The saved versions changed. Refresh the list before marking one reviewed.' })
        return
      }
      await preferences.set('marker', { versionId: latest.versionId, revision: latest.revision })
    } catch (failure) {
      if (request.current === attempt && isCurrent(channel, modelId)) {
        setProblem({ scope: readScope, message: failure instanceof Error ? failure.message : "Couldn't save your review marker." })
      }
    } finally {
      if (request.current === attempt) setPending(null)
    }
  }

  return (
    <Card aria-label="Your version catch-up" className="gap-2 p-3">
      <h3 className="text-sm font-medium">Your version catch-up</h3>
      <p className="text-xs text-(--mutiny-muted)">
        {scope === 'tab' ? 'Your marker stays in this tab and is lost on reload. ' : scope === 'browser' ? 'Your marker stays in this browser. ' : 'Only your account sees this marker. '}
        It is never shared or exported.
        It does not change the model or mark anything reviewed for other people.
      </p>
      {!current || savedListStale ? <p role="status" className="text-sm">Saved versions are not current. Refresh to check what changed.</p> :
        !preferences.loaded ? <p role="status" className="text-sm"><Spinner aria-hidden /> Loading your marker…</p> :
          preferences.readUnavailable ? <p role="status" className="text-sm">Your review marker could not be read. Reload the page to try again.</p> :
          <div role="status" className="text-sm">
            {marked ? <><p>Reviewed up to revision {marked.revision} · {marked.name}</p><p>{changes === 0 ? 'No newer versions since you last reviewed.' : `${changes} newer version${changes === 1 ? '' : 's'} since you last reviewed.`}</p></> :
              marker !== null ? <p>Your marked saved version isn't available. It cannot be used to count changes.</p> :
                <p>You haven't marked a version reviewed yet.</p>}
            {!latest ? <p>No named saved versions are available.</p> : null}
          </div>}
      {error ? <Alert><AlertTitle>Review marker not saved</AlertTitle><AlertDescription>{error}</AlertDescription></Alert> : null}
      <div className="flex flex-wrap gap-2">
        {!current || savedListStale || error ? <Button type="button" size="sm" variant="outline" onClick={refresh}>Refresh versions</Button> : null}
        {current && !savedListStale && marked ? <Button type="button" size="sm" variant="outline" onClick={() => jumpTo(`saved:${marked.versionId}`)}>Go to your reviewed version</Button> : null}
        {current && !savedListStale && firstLater ? <Button type="button" size="sm" variant="outline" onClick={() => jumpTo(`saved:${firstLater.versionId}`)}>Jump to earliest newer version</Button> : null}
        {current && !savedListStale && preferences.loaded && !preferences.readUnavailable && latest && latest !== marked ? (
          <Button type="button" size="sm" disabled={busy} onClick={() => void markLatest()}>
            {busy ? <Spinner aria-hidden /> : null} Mark revision {latest.revision}{tied ? ` · ${latest.name}` : ''} reviewed up to here
          </Button>
        ) : null}
      </div>
    </Card>
  )
}
