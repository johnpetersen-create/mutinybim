'use client'

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { EditorPreferenceValue } from '@permitzip/bim-editor-host'
import type { SavedVersion } from '@permitzip/bim-kernel'
import { Alert, AlertDescription, AlertTitle, Button, Card, Spinner } from '@permitzip/bim-ui'
import { ReviewMarker, reviewProgressNamespace, useEditorHost } from '../../host'
import type { VersionEntry } from '../../contracts/building-model/branch-versions'
import { ask, type BranchChannel } from '../branches/useBranches'
import type { VersionRowReviewState } from './VersionRow'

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

export interface ReviewProgressRenderValue {
  readonly card: ReactNode
  readonly rowReview?: (entry: VersionEntry) => VersionRowReviewState | undefined
}

export interface ReviewProgressProviderProps {
  readonly projectId: string
  readonly modelId: string | null
  readonly entries: readonly VersionEntry[] | null
  readonly channel: BranchChannel | null
  readonly savedListStale: boolean
  readonly isCurrent?: (channel: BranchChannel, modelId: string) => boolean
  readonly refresh: () => void
  readonly jumpTo: (key: string) => void
  readonly children: (value: ReviewProgressRenderValue) => ReactNode
}

/** Anonymous and shared local identities never enter the preference hook. */
export function ReviewProgressProvider({ projectId, modelId, entries, channel, savedListStale, isCurrent, refresh, jumpTo, children }: ReviewProgressProviderProps) {
  const host = useEditorHost()
  const { reviewerProgress: capability, accountReviewModelId } = host.capabilities
  const tabOnly = capability === 'account' && Boolean(accountReviewModelId && accountReviewModelId !== modelId)
  const scope = tabOnly ? 'tab' : capability
  if (!scope || !host.identity.userId.trim() || !modelId || !isCurrent) {
    return <>{children({ card: null })}</>
  }
  const namespace = reviewProgressNamespace(host.identity.provider?.id ?? 'host', host.identity.userId, projectId, modelId, scope === 'tab')
  return (
    <PersonalReviewProgress
      key={namespace}
      namespace={namespace}
      scope={scope}
      projectId={projectId}
      modelId={modelId}
      entries={entries}
      channel={channel}
      savedListStale={savedListStale}
      isCurrent={isCurrent}
      refresh={refresh}
      jumpTo={jumpTo}
    >
      {children}
    </PersonalReviewProgress>
  )
}

/** Standalone catch-up card when rendered without per-row controls. */
export function ReviewCatchUp(props: ReviewCatchUpProps) {
  return <ReviewProgressProvider {...props}>{({ card }) => card}</ReviewProgressProvider>
}

interface PersonalReviewProgressProps extends Omit<ReviewCatchUpProps, 'entries'> {
  readonly namespace: string
  readonly scope: 'account' | 'browser' | 'tab'
  readonly entries: readonly VersionEntry[] | null
  readonly children: (value: ReviewProgressRenderValue) => ReactNode
}

function PersonalReviewProgress({ namespace, scope, modelId, entries, channel, savedListStale, isCurrent, refresh, jumpTo, children }: PersonalReviewProgressProps) {
  const preferences = useEditorHost().preferences.usePreferences(namespace, DEFAULTS)
  const current = Boolean(channel && isCurrent(channel, modelId))
  const readScope = useMemo(() => ({ channel, current, savedListStale }), [channel, current, savedListStale])
  const [pending, setPending] = useState<{ readonly scope: typeof readScope; readonly versionId: string } | null>(null)
  const [problem, setProblem] = useState<{ readonly scope: typeof readScope; readonly message: string } | null>(null)
  const busy = pending?.scope === readScope
  const pendingVersionId = busy ? pending.versionId : null
  const error = problem?.scope === readScope ? problem.message : null
  const request = useRef(0)
  useEffect(() => () => { request.current += 1 }, [readScope])

  const versions = useMemo(() => {
    if (!entries) return []
    return orderedCheckpoints(entries.flatMap((entry) => entry.kind === 'saved' && entry.revision === entry.version.revision ? [entry.version] : []), modelId)
  }, [entries, modelId])
  const eligibleById = useMemo(() => new Map(versions.map((version) => [version.versionId, version])), [versions])
  const latest = versions[0]
  const marker = preferences.values.marker
  const saved = ReviewMarker.safeParse(marker).data
  const index = saved ? versions.findIndex((version) => version.versionId === saved.versionId && version.revision === saved.revision) : -1
  const marked = versions[index]
  const firstLater = index > 0 ? versions[index - 1] : null
  const changes = Math.max(0, index)
  const tied = latest && latest.revision === versions[1]?.revision
  const canMark = current && !savedListStale && preferences.loaded && !preferences.readUnavailable

  async function markVersion(target: SavedVersion) {
    if (!channel || !current || savedListStale || !preferences.loaded || preferences.readUnavailable || busy) return
    const attempt = ++request.current
    setPending({ scope: readScope, versionId: target.versionId })
    setProblem(null)
    try {
      // Check the same authenticated model at the moment of marking. Nothing
      // is written if the displayed checkpoints changed or the target was removed.
      const read = await ask(channel, { type: 'version_list' }, 'versions')
      if (request.current !== attempt || !isCurrent(channel, modelId)) return
      const checkpoints = orderedCheckpoints(read.versions, modelId)
      const changed = checkpoints.length !== versions.length || checkpoints.some((version, i) =>
        version.versionId !== versions[i]?.versionId || version.revision !== versions[i]?.revision)
      const stillExists = checkpoints.some((version) => version.versionId === target.versionId && version.revision === target.revision)
      if (changed || !stillExists || target.revision > read.head) {
        setProblem({ scope: readScope, message: 'The saved versions changed. Refresh the list before marking one reviewed.' })
        return
      }
      await preferences.set('marker', { versionId: target.versionId, revision: target.revision })
    } catch (failure) {
      if (request.current === attempt && isCurrent(channel, modelId)) {
        setProblem({ scope: readScope, message: failure instanceof Error ? failure.message : "Couldn't save your review marker." })
      }
    } finally {
      if (request.current === attempt) setPending(null)
    }
  }

  if (!entries) {
    return <>{children({ card: null })}</>
  }

  const rowReview = (entry: VersionEntry): VersionRowReviewState | undefined => {
    if (entry.kind !== 'saved') return undefined
    const checkpoint = eligibleById.get(entry.version.versionId)
    if (!checkpoint || checkpoint.revision !== entry.revision || checkpoint.revision !== entry.version.revision) return undefined
    const isMarked = Boolean(marked && marked.versionId === checkpoint.versionId && marked.revision === checkpoint.revision)
    return {
      isMarked,
      canMark: canMark && !isMarked,
      pending: pendingVersionId === checkpoint.versionId,
      busy,
      onMark: () => { void markVersion(checkpoint) },
    }
  }

  const card = (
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
        {canMark && latest && latest !== marked ? (
          <Button type="button" size="sm" disabled={busy} onClick={() => void markVersion(latest)}>
            {pendingVersionId === latest.versionId ? <Spinner aria-hidden /> : null} Mark revision {latest.revision}{tied ? ` · ${latest.name}` : ''} reviewed up to here
          </Button>
        ) : null}
      </div>
    </Card>
  )

  return <>{children({ card, rowReview })}</>
}
