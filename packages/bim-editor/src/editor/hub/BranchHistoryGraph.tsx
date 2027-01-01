'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { z } from 'zod'
import {
  branchCreator,
  branchRevisionStatus,
  type BranchRevisionStatus,
  buildHistoryGraph,
  collapseHistoryRows,
  defaultReversalBranchName,
  HISTORY_MAIN_LINEAGE_ID,
  type BranchRef,
  type HistoryCommitSummary,
  type HistoryGraphNode,
  type ModelState,
  type SavedVersion,
} from '@permitzip/bim-kernel'
import {
  Bot,
  ChevronLeft,
  ChevronRight,
  Star,
  Search,
  Focus,
  GitBranch,
  GitCommitHorizontal,
  GitCompare,
  GitMerge,
  GitPullRequestArrow,
  Plus,
  RefreshCw,
  RotateCcw,
  Tag,
  User,
} from 'lucide-react'
import { toast } from 'sonner'
import { Alert, AlertDescription, AlertTitle } from '../../ui/alert'
import { Badge } from '../../ui/badge'
import { Button } from '../../ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../../ui/dialog'
import { Input } from '../../ui/input'
import { Label } from '../../ui/label'
import { Spinner } from '../../ui/spinner'
import { Textarea } from '../../ui/textarea'
import { useOptionalEditorHost } from '@permitzip/bim-editor/host'
import { ask, branchParent, isOpenBranch, type BranchChannel, type BranchReverseMergeReply } from '../branches/useBranches'

export interface BranchHistoryGraphProps {
  readonly model: ModelState | null
  readonly channel: BranchChannel | null
  readonly connected: boolean
  readonly branches: readonly BranchRef[]
  readonly currentBranch: BranchRef | null
  readonly versions: readonly SavedVersion[]
  readonly canEdit: boolean
  readonly onSaveVersion?: (name: string) => Promise<void>
  readonly onOpenBranch?: (branch: BranchRef | null) => void
  readonly onCompareBranch?: (branchId: string) => void
  readonly onProposeMerge?: () => void
  readonly onCreateBranchFrom?: (revision: number, versionName?: string) => void
  readonly onReversalBranchCreated?: (result: BranchReverseMergeReply) => void
  readonly onShowInModel: (ids: readonly string[], label?: string) => void
  readonly onOpenVersionsDialog?: () => void
}

interface HistoryLogPayload {
  readonly hasOlder?: boolean
  readonly branchStatus?: readonly BranchRevisionStatus[]
  readonly rebaseReparents?: true
  readonly mainHead: number
  readonly mainCommits: readonly HistoryCommitSummary[]
  readonly branchCommits: Readonly<Record<string, readonly HistoryCommitSummary[]>>
}

function statusLabel(row: BranchRevisionStatus | undefined): string {
  if (!row) return 'Status unavailable'
  const ahead = row.ahead === null ? '' : `+${row.ahead} ahead · `
  switch (row.status) {
    case 'closed': return 'Closed'
    case 'merged': return 'Merged'
    case 'parent_merged': return ahead + 'Parent merged · review update'
    case 'parent_closed': return ahead + 'Parent closed'
    case 'protected': return ahead + 'Parent closed · return restricted to that parent'
    case 'unknown': return ahead + 'Status unavailable'
    default: return ahead + `${row.behind} behind` + (row.parentOnly ? ' · Parent only' : '')
  }
}

const ROW_H = 52
const LANE_W = 17
const PAGE_SIZE = 4
const HISTORY_LIMIT = 80
const MAX_HISTORY_LIMIT = 200 // history_log protocol ceiling
const SCOPES = ['Open', 'Mine', 'Merged', 'Closed', 'Watching', 'All'] as const
type Scope = typeof SCOPES[number]

function laneColor(index: number) {
  return ['var(--mutiny-viewer-hover)', 'var(--mutiny-viewer-axis-y)', 'var(--mutiny-warning)',
    'var(--mutiny-viewer-axis-x)', 'var(--mutiny-selection)'][index]
}

function readWatchlist(key: string): ReadonlySet<string> {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(key) ?? '[]')
    if (Array.isArray(ids)) return new Set(ids.filter((id): id is string => typeof id === 'string'))
  } catch { /* Storage may be unavailable in private windows. */ }
  return new Set()
}

const PAD_X = 16

function laneX(laneIndex: number): number {
  return PAD_X + laneIndex * LANE_W
}

function rowY(rowIndex: number): number {
  return rowIndex * ROW_H + ROW_H / 2
}

/**
 * SVG path for a commit or fork edge. Fork edges (`x0 !== x1`) curve out onto
 * the branch's own lane within at most one row (`ROW_H`) and then travel
 * straight along `x1` so long-lived branches never visually hug Main's rail.
 */
export function historyGraphEdgePath(x0: number, y0: number, x1: number, y1: number): string {
  if (x0 === x1) return `M ${x0} ${y0} L ${x1} ${y1}`
  const span = Math.abs(y0 - y1)
  const dir = y1 < y0 ? -1 : 1
  const bendSpan = Math.min(44, span)
  const bendY = y0 + dir * bendSpan
  const midY = y0 + dir * (bendSpan / 2)
  const curve = `M ${x0} ${y0} C ${x0} ${midY}, ${x1} ${midY}, ${x1} ${bendY}`
  return span > bendSpan ? `${curve} L ${x1} ${y1}` : curve
}

function formatShortTime(iso: string): string {
  const t = Date.parse(iso)
  if (!Number.isFinite(t) || t <= 0) return 'baseline'
  const diffSec = Math.max(0, Math.round((Date.now() - t) / 1000))
  if (diffSec < 60) return 'just now'
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`
  return new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

// Project changes must clear the old socket response and preferences before paint.
export function BranchHistoryGraph(props: BranchHistoryGraphProps) {
  return <HistoryBrowser key={props.model?.modelId} {...props} />
}

function HistoryBrowser({
  model,
  channel,
  connected,
  branches,
  currentBranch,
  versions,
  canEdit,
  onSaveVersion,
  onOpenBranch,
  onCompareBranch,
  onProposeMerge,
  onCreateBranchFrom,
  onReversalBranchCreated,
  onShowInModel,
  onOpenVersionsDialog,
}: BranchHistoryGraphProps) {
  const viewerId = useOptionalEditorHost()?.identity.userId
  const [log, setLog] = useState<HistoryLogPayload | null>(null)
  const [fetchedBranches, setFetchedBranches] = useState<readonly BranchRef[] | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null)
  const [historyLimit, setHistoryLimit] = useState(HISTORY_LIMIT)
  const [scope, setScope] = useState<Scope>('Open')
  const [mergesOnly, setMergesOnly] = useState(false)
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(0)
  const [trace, setTrace] = useState<{ source: string, target: string, landing: string } | null>(null)
  const [reversalRev, setReversalRev] = useState<number | null>(null)
  const [reversalPreview, setReversalPreview] = useState<BranchReverseMergeReply | null>(null)
  const [reversalLoading, setReversalLoading] = useState(false)
  const [reversalError, setReversalError] = useState<string | null>(null)
  const [reversalBranchName, setReversalBranchName] = useState('')
  const [reversalSummary, setReversalSummary] = useState('')
  const [reversalSubmitting, setReversalSubmitting] = useState(false)
  const reversalRequestSeq = useRef(0)
  const pendingTrace = useRef<string | null>(null)
  const pendingJump = useRef<string | null>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const mainModelId = currentBranch?.baseModelId ?? model?.modelId?.split('~')[0] ?? 'main'
  const watchKey = 'mutiny.history.watch.' + mainModelId
  const [watching, setWatching] = useState(() => readWatchlist(watchKey))

  function toggleWatch(id: string) {
    const next = new Set(watching)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    setWatching(next)
    if (scope === 'Watching') showPage(0)
    try {
      localStorage.setItem(watchKey, JSON.stringify([...next]))
    } catch {
      toast.info('Watch list changes will last only while this screen is open.')
    }
  }

  function showPage(index: number) {
    pendingTrace.current = null
    setTrace(null)
    setPage(index)
    setSelectedNodeId(null)
    if (scroller.current) scroller.current.scrollTop = 0
  }
  const [expandedGroups, setExpandedGroups] = useState<ReadonlySet<string>>(() => new Set())
  const [tagName, setTagName] = useState('')
  const [savingTag, setSavingTag] = useState(false)
  const [rebasing, setRebasing] = useState(false)
  const [nonce, setNonce] = useState(0)

  const refresh = useCallback(() => setNonce((n) => n + 1), [])

  const branchesKey = useMemo(
    () => branches.map((b) => `${b.branchId}:${b.state}:${b.baseRevision}:${b.parentBranchId ?? ""}:${b.name}`).join('|'),
    [branches],
  )

  useEffect(() => {
    setSelectedNodeId(null)
  }, [currentBranch?.branchId])

  useEffect(() => {
    if (!channel || !connected || !channel.branchesAvailable()) return
    let live = true
    ask(channel, { type: 'branch_list' }, 'branches')
      .then(r => { if (live) setFetchedBranches(r.branches) })
      .catch(() => { if (live) setFetchedBranches([]) })
    return () => { live = false }
  }, [channel, connected, model?.modelId, model?.revision, branchesKey, nonce])

  const effectiveBranches = useMemo(() => {
    const byId = new Map<string, BranchRef>()
    // A parent surface can still have a stale list after a role change.
    // Once our channel answered, its complete list is authoritative.
    for (const b of fetchedBranches ?? branches) byId.set(b.branchId, b)
    if (currentBranch) {
      // The live session owns state and revision. Older session messages
      // omit the parent carried by the authoritative branch list.
      const parentBranchId = currentBranch.parentBranchId ?? byId.get(currentBranch.branchId)?.parentBranchId
      byId.set(currentBranch.branchId, parentBranchId ? { ...currentBranch, parentBranchId } : currentBranch)
    }
    return [...byId.values()]
  }, [branches, fetchedBranches, currentBranch])

  const branchById = useMemo(() => new Map(effectiveBranches.map((b) => [b.branchId, b])), [effectiveBranches])
  const { id: rootId, name: rootName } = branchParent(currentBranch, effectiveBranches)
  const branchLabels = useMemo(() => {
    const labels = new Map(effectiveBranches.map(b => [b.branchId, b.name]))
    for (const b of effectiveBranches) {
      if (b.parentBranchId && !labels.has(b.parentBranchId)) labels.set(b.parentBranchId, 'Parent branch')
    }
    return labels
  }, [effectiveBranches])
  const matches = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return effectiveBranches.filter(b => {
      if (b.branchId === rootId) return false
      if ((scope === 'Open' || scope === 'Mine') && !isOpenBranch(b)) return false
      if (scope === 'Mine' && !branchCreator(b, viewerId).mine) return false
      if (scope === 'Merged' && b.state !== 'merged') return false
      if (scope === 'Closed' && b.state !== 'closed') return false
      if (scope === 'Watching' && !watching.has(b.branchId)) return false
      return !needle || [b.name, b.createdBy, b.branchId].some(label => label.toLowerCase().includes(needle))
    }).sort((a, b) =>
      Number(b.branchId === currentBranch?.branchId) - Number(a.branchId === currentBranch?.branchId)
      || b.createdAt.localeCompare(a.createdAt) || a.name.localeCompare(b.name) || a.branchId.localeCompare(b.branchId))
  }, [effectiveBranches, rootId, scope, watching, query, currentBranch?.branchId, viewerId])
  const currentPage = Math.min(page, Math.max(0, Math.ceil(matches.length / PAGE_SIZE) - 1))
  const offset = currentPage * PAGE_SIZE
  // Recompute lane numbers, fork anchors and edges together. Hiding individual
  // nodes in a project-wide layout still allocates space for every old lane.
  const pageBranches = useMemo(() => matches.slice(offset, offset + PAGE_SIZE), [matches, offset])

  const visibleBranches = useMemo(() => {
    if (!trace) return pageBranches
    return effectiveBranches.filter(b => b.branchId !== rootId && (b.branchId === trace.source || b.branchId === trace.target))
  }, [effectiveBranches, pageBranches, rootId, trace])

  // The request depends on lane identities, not on every keystroke or list refresh.
  const pageKey = JSON.stringify(pageBranches.map(b => b.branchId))
  const requestGeneration = useRef(0)
  useEffect(() => {
    if (!channel || !connected) return
    const generationRef = requestGeneration
    const generation = ++generationRef.current
    setLoading(true)
    setError(null)
    setTrace(null)
    setHistoryLimit(HISTORY_LIMIT)
    const lanes = z.array(z.string()).parse(JSON.parse(pageKey)).map(branchId => ({ branchId }))
    ask(channel, { type: 'history_log', includeStatus: true, limit: HISTORY_LIMIT, lanes }, 'history_log_result')
      .then(res => { if (generation === generationRef.current) setLog(res) })
      .catch((err: unknown) => {
        if (generation !== generationRef.current) return
        setLog(null)
        setError(err instanceof Error ? err.message : 'Could not load revision history.')
      })
      .finally(() => { if (generation === generationRef.current) setLoading(false) })
    return () => { generationRef.current++ }
  }, [pageKey, channel, connected, model?.modelId, model?.revision, currentBranch?.branchId, currentBranch?.state, currentBranch?.baseRevision, branchesKey, versions.length, nonce])

  // Fetch only the missing side. Keep the page (including older edits) so
  // returning from a merge never loses the landing that led us here.
  async function traceMerge(node: HistoryGraphNode, source: string) {
    if (!channel || !connected || !log || loading) return
    pendingTrace.current = node.id
    const generation = ++requestGeneration.current
    setLoading(true)
    setError(null)
    try {
      if (!Object.hasOwn(log.branchCommits, source) && source !== rootId) {
        const res = await ask(channel, {
          type: 'history_log', includeStatus: true, limit: HISTORY_LIMIT, mainBefore: 0, lanes: [{ branchId: source }],
        }, 'history_log_result')
        if (generation !== requestGeneration.current || pendingTrace.current !== node.id) return
        if (res.mainHead !== log.mainHead) { refresh(); return }
        const commits = res.branchCommits[source]
        if (!commits) throw new Error('Source history is unavailable.')
        // Bound the retained histories to the original page and this pair.
        const keep = new Set([...pageBranches.map(b => b.branchId), node.lineageId])
        const retained = Object.entries(log.branchCommits).filter(([id]) => keep.has(id))
        setLog({
          ...log, hasOlder: log.hasOlder === undefined ? undefined : log.hasOlder || res.hasOlder,
          branchStatus: log.branchStatus && [
            ...log.branchStatus.filter(row => keep.has(row.branchId)), ...(res.branchStatus ?? []),
          ],
          branchCommits: { ...Object.fromEntries(retained), [source]: commits },
        })
      }
      pendingJump.current = node.id
      setSelectedNodeId(node.id)
      setTrace({ source, target: node.lineageId, landing: node.id })
    } catch (err) {
      if (generation === requestGeneration.current && pendingTrace.current === node.id) {
        setError(err instanceof Error ? err.message : 'Could not load the source branch.')
      }
    } finally {
      if (generation === requestGeneration.current) setLoading(false)
    }
  }

  async function loadOlder() {
    if (!channel || !connected || !log || loading) return
    const generation = ++requestGeneration.current
    setLoading(true)
    setError(null)
    try {
      const ids = new Set([...pageBranches, ...visibleBranches].map(b => b.branchId))
      const lanes = [...ids].map(branchId => ({ branchId, before: log.branchCommits[branchId]?.[0]?.revision ?? 0 }))
      const res = await ask(channel, {
        type: 'history_log', includeStatus: true, limit: MAX_HISTORY_LIMIT,
        ...(log.hasOlder !== undefined ? { mainBefore: log.mainCommits[0]?.revision ?? 0, lanes } : { lanes: lanes.map(({ branchId }) => ({ branchId })) }),
      }, 'history_log_result')
      if (generation !== requestGeneration.current) return
      // Older servers return a replacement window, without cursor support.
      if (log.hasOlder === undefined || res.hasOlder === undefined) {
        setLog({ ...res, hasOlder: false })
        setHistoryLimit(MAX_HISTORY_LIMIT)
        return
      }
      if (res.mainHead !== log.mainHead) { refresh(); return }
      const branchCommits = Object.fromEntries(lanes.flatMap(({ branchId }) => {
        const earlier = res.branchCommits[branchId]
        return earlier ? [[branchId, [...earlier, ...(log.branchCommits[branchId] ?? [])]]] : []
      }))
      setLog({ ...res, mainCommits: [...res.mainCommits, ...log.mainCommits], branchCommits })
      setHistoryLimit(n => n + MAX_HISTORY_LIMIT)
    } catch (err) {
      if (generation === requestGeneration.current) setError(err instanceof Error ? err.message : 'Could not load older edits.')
    } finally {
      if (generation === requestGeneration.current) setLoading(false)
    }
  }

  const graph = useMemo(() => {
    const mainHead = log?.mainHead ?? (currentBranch ? currentBranch.baseRevision : Number(model?.revision ?? 0))
    return buildHistoryGraph({
      mainModelId: rootId ? branchById.get(rootId)?.modelId ?? mainModelId + '~' + rootId : mainModelId,
      rootBranch: rootId ? { branchId: rootId, name: rootName } : undefined,
      branchLabels,
      mainHead,
      mainCommits: log?.mainCommits ?? [],
      branches: visibleBranches,
      branchCommits: log?.branchCommits ?? {},
      versions,
      activeLineageId: currentBranch ? currentBranch.branchId : HISTORY_MAIN_LINEAGE_ID,
    })
  }, [log, mainModelId, rootId, rootName, branchById, branchLabels, currentBranch, model?.revision, visibleBranches, versions])

  const hasOlderEdits = log?.hasOlder ?? (graph.lanes.some(lane => lane.laneIndex > 0 && lane.headRevision - (lane.baseRevision ?? 0) > lane.aheadCount)
    || (log?.mainCommits.length ?? 0) >= historyLimit)
  const laneMap = useMemo(() => new Map(graph.lanes.map((l) => [l.lineageId, l])), [graph.lanes])
  const activeBranchHeadRev = currentBranch ? Math.max(
    Number(model?.revision ?? currentBranch.baseRevision),
    laneMap.get(currentBranch.branchId)?.headRevision ?? currentBranch.baseRevision,
  ) : null
  const merges = useMemo(() => {
    const incoming = new Map<string, HistoryGraphNode>()
    const outgoing = new Map<string, HistoryGraphNode[]>()
    for (const edge of graph.edges) {
      if (edge.kind !== 'merge') continue
      const source = graph.nodes[edge.fromRow]
      const target = graph.nodes[edge.toRow]
      if (!source || !target) continue
      incoming.set(edge.toNodeId, source)
      const targets = outgoing.get(edge.fromNodeId) ?? []
      targets.push(target)
      outgoing.set(edge.fromNodeId, targets)
    }
    return { incoming, outgoing }
  }, [graph])
  // A merge needs both endpoints and the forks that lead back to the base.
  // Walk only recorded links. A parent outside this page isn't Main.
  const display = useMemo(() => {
    if (!mergesOnly) return { nodes: graph.nodes, edges: graph.edges, firstMatch: null }
    const ids = new Set<string>()
    let firstMatch: HistoryGraphNode | null = null
    for (const node of graph.nodes) {
      if (!node.isMergeCommit) continue
      const source = merges.incoming.get(node.id)
      // A search can match a source whose exact revision is still loading.
      const sourceId = node.commit.mergedFromBranchId
      if (node.laneIndex === 0 && (trace || query.trim() || (scope !== 'Open' && scope !== 'All'))
        && (!sourceId || !laneMap.has(sourceId))) continue
      // The Main tip and fork anchors added below may be unrelated merges.
      firstMatch ??= node
      ids.add(node.id)
      if (source) ids.add(source.id)
    }
    const forks = new Map(graph.edges.filter(e => e.kind === 'fork').map(e => [e.toLane, e]))
    const lanes = new Set(graph.nodes.filter(n => ids.has(n.id)).map(n => n.laneIndex))
    for (const lane of lanes) {
      const fork = forks.get(lane)
      if (!fork) continue
      ids.add(fork.fromNodeId)
      ids.add(fork.toNodeId)
      lanes.add(fork.fromLane)
    }
    const nodes = graph.nodes.filter(n => ids.has(n.id) || (lanes.has(0) && n.laneIndex === 0 && n.branchTips.length))
    const edges = graph.edges.filter(e => e.kind !== 'commit' && ids.has(e.fromNodeId) && ids.has(e.toNodeId))
    return { nodes, edges, firstMatch }
  }, [graph, laneMap, merges, mergesOnly, query, scope, trace])
  const firstByLane = useMemo(() => {
    const first = new Map<string, HistoryGraphNode>()
    for (const node of display.nodes) {
      if (!mergesOnly && !node.branchTips.length) continue
      if (!first.has(node.lineageId)) first.set(node.lineageId, node)
    }
    return first
  }, [display.nodes, mergesOnly])

  const selectedNode = useMemo(() => {
    const hit = selectedNodeId && display.nodes.find(n => n.id === selectedNodeId)
    if (hit) return hit
    if (mergesOnly) return display.firstMatch
    if (query.trim() && !trace && pageBranches[0]) return firstByLane.get(pageBranches[0].branchId) ?? null
    return display.nodes.find(n => n.isActiveHead) ?? firstByLane.get(rootId ?? HISTORY_MAIN_LINEAGE_ID) ?? null
  }, [display, selectedNodeId, mergesOnly, pageBranches, query, rootId, firstByLane, trace])

  const sourceId = selectedNode?.isMergeCommit ? selectedNode.commit.mergedFromBranchId : undefined
  const sourceNode = selectedNode && merges.incoming.get(selectedNode.id)

  const selectedLane = selectedNode ? laneMap.get(selectedNode.lineageId) ?? null : null
  const parentId = selectedLane?.parentLineageId
  const parentName = parentId && parentId !== HISTORY_MAIN_LINEAGE_ID ? branchLabels.get(parentId) ?? 'Parent branch' : 'Main'
  const statuses = useMemo(() => {
    const rows = new Map<string, BranchRevisionStatus>()
    if (!log || !connected) return rows
    for (const row of log.branchStatus ?? []) {
      const branch = branchById.get(row.branchId)
      if (branch?.baseRevision === row.baseRevision && (branch.parentBranchId ?? null) === row.parentBranchId) rows.set(row.branchId, row)
    }
    // Older peers report only the active session's parent head. Other lanes
    // cannot be inferred from a truncated or inaccessible history window.
    if (!log.branchStatus && currentBranch && model?.modelId === currentBranch.modelId) {
      const active = branchById.get(currentBranch.branchId)
      if (active) rows.set(active.branchId, branchRevisionStatus(active, Number(model.revision),
        active.parentBranchId ? branchById.get(active.parentBranchId) : undefined, log.mainHead))
    }
    return rows
  }, [log, connected, currentBranch, branchById, model?.modelId, model?.revision])
  const selectedStatus = selectedLane ? statuses.get(selectedLane.lineageId) : undefined
  const restack = selectedStatus?.status === 'parent_merged' && log?.rebaseReparents
  const parentEnded = selectedStatus && ['parent_closed', 'parent_merged', 'protected'].includes(selectedStatus.status)
  const selectedBranch = selectedNode && selectedNode.lineageId !== HISTORY_MAIN_LINEAGE_ID
    ? branchById.get(selectedNode.lineageId) ?? null
    : null

  const collapsed = useMemo(
    () => collapseHistoryRows(display.nodes, display.edges, { expandedGroupIds: expandedGroups }),
    [display, expandedGroups],
  )

  const toggleGroup = useCallback((groupId: string) => {
    setExpandedGroups((prev) => {
      const next = new Set(prev)
      if (next.has(groupId)) next.delete(groupId)
      else next.add(groupId)
      return next
    })
  }, [])

  const svgWidth = PAD_X * 2 + (graph.lanes.length - 1) * LANE_W
  const svgHeight = Math.max(ROW_H, collapsed.rows.length * ROW_H)
  const visibleRowById = collapsed.rowIndexByNodeId

  // A rail shows continuity along a lineage, not a direct commit or merge
  // between the two visible revisions. Edits in between can be filtered out.
  const rails = useMemo(() => {
    const spans = new Map<number, { first: number, last: number }>()
    if (mergesOnly) {
      for (const node of display.nodes) {
        const row = visibleRowById.get(node.id)
        if (row === undefined) continue
        const span = spans.get(node.laneIndex)
        if (span) span.last = row
        else spans.set(node.laneIndex, { first: row, last: row })
      }
    }
    return [...spans].filter(([, span]) => span.first !== span.last)
  }, [display.nodes, mergesOnly, visibleRowById])

  const centerRow = useCallback((id: string) => {
    const row = visibleRowById.get(id)
    const view = scroller.current
    if (row !== undefined && view) view.scrollTop = Math.max(0, rowY(row) - view.clientHeight / 2)
  }, [visibleRowById])

  function selectNode(id: string) {
    pendingTrace.current = null
    setSelectedNodeId(id)
  }

  function jumpTo(id: string) {
    selectNode(id)
    centerRow(id)
  }

  // Re-center after the layout changes (search, entering or leaving a trace).
  useEffect(() => {
    if (pendingJump.current) {
      centerRow(pendingJump.current)
      pendingJump.current = null
    } else if (query.trim() && !selectedNodeId && selectedNode) centerRow(selectedNode.id)
  }, [centerRow, query, selectedNode, selectedNodeId])

  const canForkHere = selectedLane?.lineageId === (currentBranch?.branchId ?? HISTORY_MAIN_LINEAGE_ID)
  const openCount = effectiveBranches.filter(b => b.branchId !== rootId && isOpenBranch(b)).length
  const watchedCount = effectiveBranches.filter(b => b.branchId !== rootId && watching.has(b.branchId)).length

  async function handleSaveCheckpoint() {
    const trimmed = tagName.trim()
    if (!trimmed || !onSaveVersion || !canEdit) return
    setSavingTag(true)
    try {
      await onSaveVersion(trimmed)
      setTagName('')
      toast.success(`Saved version tag “${trimmed}” at Rev ${model?.revision ?? graph.mainHead}.`)
      refresh()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not save version.')
    } finally {
      setSavingTag(false)
    }
  }

  async function handleRebaseSelected() {
    if (!channel || !connected || !currentBranch || !canEdit || rebasing) return
    setRebasing(true)
    try {
      const reply = await ask(channel, { type: 'branch_rebase' }, 'branch_rebase_result')
      if (reply.status === 'conflict') {
        toast.warning(reply.message)
      } else if (reply.status === 'up_to_date') {
        toast.info(reply.message)
      } else {
        toast.success(reply.message)
      }
      refresh()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : `Could not update branch from ${rootName}.`)
    } finally {
      setRebasing(false)
    }
  }

  async function loadReversalPreview(revision: number) {
    if (!channel || !connected) return
    const seq = ++reversalRequestSeq.current
    setReversalLoading(true)
    setReversalError(null)
    try {
      const reply = await ask(
        channel,
        { type: 'branch_reverse_merge', revision, preview: true },
        'branch_reverse_merge_result',
      )
      if (seq !== reversalRequestSeq.current) return
      setReversalPreview(reply)
      setReversalBranchName(defaultReversalBranchName(reply.target, reply.sourceBranchName))
    } catch (err) {
      if (seq !== reversalRequestSeq.current) return
      setReversalPreview(null)
      setReversalError(err instanceof Error ? err.message : 'Could not preview merge reversal.')
    } finally {
      if (seq === reversalRequestSeq.current) setReversalLoading(false)
    }
  }

  function openReversalDialog(revision: number) {
    setReversalRev(revision)
    setReversalPreview(null)
    setReversalError(null)
    setReversalSummary('')
    setReversalBranchName('')
    void loadReversalPreview(revision)
  }

  async function handleConfirmReversal() {
    if (!channel || !connected || !canEdit || reversalRev === null || !reversalPreview || reversalPreview.status !== 'preview' || reversalSubmitting) return
    const name = reversalBranchName.trim()
    if (!name) return
    setReversalSubmitting(true)
    setReversalError(null)
    try {
      const summary = reversalSummary.trim()
      const reply = await ask(
        channel,
        {
          type: 'branch_reverse_merge',
          revision: reversalRev,
          preview: false,
          name,
          ...(summary ? { summary } : {}),
          expectMainHead: reversalPreview.mainHead,
        },
        'branch_reverse_merge_result',
      )
      if (reply.status !== 'created' || !reply.branch) {
        setReversalPreview(reply)
        setReversalError(reply.message)
        return
      }
      setReversalRev(null)
      setReversalPreview(null)
      setReversalError(null)
      toast.success(reply.message)
      refresh()
      onReversalBranchCreated?.(reply)
    } catch (err) {
      setReversalError(err instanceof Error ? err.message : 'Could not create the reversal proposal branch.')
    } finally {
      setReversalSubmitting(false)
    }
  }

  return (
    <div className="@container flex min-w-0 flex-col gap-3 rounded-lg border border-border bg-card/40 p-3" data-testid="branch-history-graph">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-3">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <GitBranch className="size-4 text-primary" aria-hidden />
          <h2 className="text-sm font-semibold">Revision history</h2>
          <Badge variant="outline" className="max-w-full whitespace-normal break-all font-mono text-[11px]">
            {rootName} @ Rev {graph.mainHead}
          </Badge>
          {currentBranch && activeBranchHeadRev !== null ? (
            <Badge variant="outline" className="max-w-full whitespace-normal break-all font-mono text-[11px]" data-testid="graph-active-branch-badge">
              {currentBranch.name} @ Rev {activeBranchHeadRev}
            </Badge>
          ) : null}
          <Badge variant="secondary" className="text-[11px]">
            {openCount} open branch{openCount === 1 ? '' : 'es'}
          </Badge>
          <Badge variant="secondary" className="text-[11px]">
            {versions.length} saved version{versions.length === 1 ? '' : 's'}
          </Badge>
        </div>

        <div className="flex min-w-0 flex-wrap items-center gap-2">
          {onSaveVersion && canEdit ? (
            <form
              className="flex min-w-0 items-center gap-1.5"
              onSubmit={(e) => {
                e.preventDefault()
                void handleSaveCheckpoint()
              }}
            >
              <Input
                value={tagName}
                onChange={(e) => setTagName(e.target.value)}
                aria-label="Checkpoint name" placeholder="Checkpoint name"
                className="h-7 w-44 text-xs"
                data-testid="graph-save-version-input"
              />
              <Button
                type="submit"
                size="sm"
                variant="outline"
                className="h-7 text-xs"
                disabled={savingTag || tagName.trim().length === 0}
                data-testid="graph-save-version-submit"
              >
                {savingTag ? <Spinner /> : <Tag className="mr-1 size-3" aria-hidden />}
                Tag Rev
              </Button>
            </form>
          ) : null}
          {onCreateBranchFrom ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7 text-xs"
              disabled={!canEdit}
              onClick={() => onCreateBranchFrom(Number(model?.revision ?? graph.mainHead))}
              data-testid="graph-new-branch"
            >
              <Plus className="mr-1 size-3" aria-hidden />
              New branch
            </Button>
          ) : null}
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="h-7 w-7 px-0"
            onClick={refresh}
            title="Refresh branch & commit graph"
            aria-label="Refresh branch & commit graph"
          >
            <RefreshCw className={`size-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden />
          </Button>
        </div>
      </div>

      <div className="flex min-w-0 flex-wrap items-center gap-2">
        {trace ? (
          <div className="flex w-full min-w-0 items-center gap-2 text-xs">
            <Button variant="outline" size="sm" onClick={() => {
              pendingJump.current = trace.landing
              selectNode(trace.landing)
              setTrace(null)
            }}>
              <ChevronLeft />Back to results
            </Button>
            <GitMerge className="size-4 shrink-0" aria-hidden />
            <strong className="min-w-0 truncate">{branchLabels.get(trace.source)} → {branchLabels.get(trace.target) ?? rootName}</strong>
          </div>
        ) : <>
          <div className="relative min-w-32 flex-1">
            <Search className="absolute top-2 left-2.5 size-3.5 text-muted-foreground" aria-hidden />
            <Input type="search" value={query} aria-label="Search branches" placeholder="Branch name, ID or creator"
              onChange={event => { setQuery(event.target.value); showPage(0) }} className="h-8 pl-8 text-xs" />
          </div>
          <div className="flex flex-wrap gap-0.5 rounded-md bg-muted p-0.5" role="group" aria-label="Branch visibility">
            {SCOPES.map(label => label === 'Mine' && !viewerId ? null : (
              <Button key={label} size="sm" variant="ghost" aria-pressed={scope === label}
                className="px-2 text-xs aria-pressed:bg-background aria-pressed:shadow-sm"
                title={label === 'All' ? 'Include closed and merged branches' : label === 'Mine' ? 'Open branches started by you or your assistant' : undefined}
                onClick={() => { setScope(label); showPage(0) }}>
                {label}{label === 'Watching' ? ' · ' + watchedCount : ''}
              </Button>
            ))}
          </div>
          <Button size="sm" variant="outline" aria-pressed={mergesOnly}
            className="text-xs aria-pressed:border-(--mutiny-selection) aria-pressed:bg-(--mutiny-accent-subtle)"
            title="Show merge commits, source revisions and their branch connections"
            onClick={() => { setMergesOnly(!mergesOnly); showPage(currentPage) }}>
            <GitMerge />Merges only
          </Button>
          {matches.length <= PAGE_SIZE && <span className="text-xs text-muted-foreground">{matches.length} {matches.length === 1 ? 'branch' : 'branches'}</span>}
          {matches.length > PAGE_SIZE && <div className="flex items-center gap-1 text-xs tabular-nums">
            <Button variant="outline" size="icon-sm" aria-label="Previous branches" disabled={!offset} onClick={() => showPage(currentPage - 1)}><ChevronLeft /></Button>
            <span>{offset + 1}–{offset + pageBranches.length} of {matches.length}</span>
            <Button variant="outline" size="icon-sm" aria-label="Next branches" disabled={offset + PAGE_SIZE >= matches.length} onClick={() => showPage(currentPage + 1)}><ChevronRight /></Button>
          </div>}
        </>}
      </div>

      {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
      <div className="grid min-w-0 grid-cols-1 gap-2 @[680px]:grid-cols-[minmax(0,1fr)_268px] @[960px]:grid-cols-[220px_minmax(0,1fr)_272px]">
        <div className="grid min-w-0 content-start gap-1 @[480px]:grid-cols-2 @[680px]:col-span-2 @[960px]:col-span-1 @[960px]:grid-cols-1" data-testid="graph-lane-pills">
          {graph.lanes.map(lane => {
            const id = lane.lineageId
            const first = firstByLane.get(id)
            const watched = watching.has(id)
            const active = selectedLane?.lineageId === id
            return (
              <div key={id} className={`flex min-w-0 items-center rounded-md border pr-1 ${active ? 'border-(--mutiny-selection) bg-(--mutiny-accent-subtle)' : 'border-border bg-background'}`}>
                <Button variant="ghost" size="sm" className="h-auto min-w-0 flex-1 shrink items-start justify-start gap-2 px-2 py-2 text-left"
                  disabled={!first} onClick={() => first && jumpTo(first.id)} aria-pressed={active} title={lane.label} data-testid={`graph-lane-${id}`}>
                  <svg className="mt-1 size-2.5" aria-hidden><circle cx="5" cy="5" r="4" fill={laneColor(lane.laneIndex)} /></svg>
                  <span className="min-w-0 text-xs">
                    <span className="line-clamp-2 whitespace-normal [overflow-wrap:anywhere] font-semibold">{lane.label}</span>
                    <span className="mt-0.5 block text-[11px] font-normal whitespace-normal text-muted-foreground tabular-nums">
                      {lane.laneIndex === 0 ? `Revision ${lane.headRevision}` :
                        lane.state === 'closed' || lane.state === 'merged' ? lane.state === 'merged' ? 'Merged' : 'Closed' :
                        statusLabel(statuses.get(id))}
                      {lane.state === 'merge_proposed' && ' · In review'}
                    </span>
                  </span>
                </Button>
                {lane.laneIndex > 0 && <Button variant="ghost" size="icon-sm" aria-label={`Watch ${lane.label}`} aria-pressed={watched}
                  title={watched ? 'Stop watching' : 'Watch on this device'} onClick={() => toggleWatch(id)}>
                  <Star className="size-3.5" fill={watched ? 'currentColor' : 'none'} />
                </Button>}
              </div>
            )
          })}
          {!trace && matches.length === 0 && <p className="px-1 py-2 text-xs text-muted-foreground" role="status">
            {query ? 'No matching branches in this view.' : scope === 'Watching' ? 'Star branches in Open or All to follow them here.' : 'No branches in this view.'}
          </p>}
          {!trace && query.trim() && scope !== 'All' && (
            <Button variant="outline" size="xs" onClick={() => { setScope('All'); showPage(0) }}>Search all branches</Button>
          )}
        </div>
        <div ref={scroller} className="max-h-[min(60vh,520px)] min-w-0 overflow-x-hidden overflow-y-auto rounded-md border border-border bg-background" data-testid="graph-dag-scroll">
          {!display.nodes.length && (
            <p role="status" className="p-3 text-xs text-muted-foreground">
              {loading ? 'Loading history…' : 'No merges in the loaded history for this view.'}
            </p>
          )}
          <div className="relative flex min-w-0">
            <svg width={svgWidth} height={svgHeight} className="shrink-0 select-none" aria-label="Branch and revision DAG">
              {rails.map(([lane, { first, last }]) => (
                <line key={lane} data-lineage={graph.lanes[lane]?.lineageId}
                  x1={laneX(lane)} x2={laneX(lane)} y1={rowY(first)} y2={rowY(last)}
                  stroke={laneColor(lane)} strokeWidth={lane === 0 ? 3 : 2.5}>
                  <title>{graph.lanes[lane]?.label} history · intermediate edits hidden</title>
                </line>
              ))}
              {/* Commit chains, smooth cubic Bezier fork curves & solid merge curves to the receiving lane */}
              {display.edges.map((edge) => {
                const r0 = visibleRowById.get(edge.fromNodeId)
                const r1 = visibleRowById.get(edge.toNodeId)
                if (r0 === undefined || r1 === undefined) return null
                if (r0 === r1 && edge.fromLane === edge.toLane) return null
                const x0 = laneX(edge.fromLane)
                const y0 = rowY(r0)
                const x1 = laneX(edge.toLane)
                const y1 = rowY(r1)
                const highlighted = edge.kind === 'merge' && (edge.toNodeId === selectedNode?.id || edge.fromNodeId === selectedNode?.id)
                const d = edge.kind === 'merge' ? historyGraphEdgePath(x1, y1, x0, y0) : historyGraphEdgePath(x0, y0, x1, y1)
                return (
                  <path
                    key={edge.id}
                    d={d}
                    fill="none"
                    stroke={laneColor(edge.kind === 'merge' ? edge.fromLane : edge.toLane)}
                    strokeWidth={highlighted ? 3.5 : edge.kind === 'merge' ? 2.6 : edge.kind === 'fork' ? 2.2 : 2.5}
                    strokeDasharray={edge.kind === 'fork' ? '4 2.5' : undefined}
                    strokeLinecap="round"
                    data-edge-kind={edge.kind}
                    data-edge-from={edge.fromNodeId}
                    data-edge-to={edge.toNodeId}
                  />
                )
              })}

              {/* Commit nodes & collapsed micro-commit groups */}
              {collapsed.rows.map((row, rowIdx) => {
                const cy = rowY(rowIdx)
                if (row.kind === 'group') {
                  const lane = laneMap.get(row.lineageId)
                  const color = laneColor(lane?.laneIndex ?? 0)
                  const cx = laneX(row.laneIndex)
                  return (
                    <g
                      key={row.id}
                      className="cursor-pointer"
                      onClick={() => toggleGroup(row.id)}
                    >
                      <rect
                        x={cx - 6}
                        y={cy - 6}
                        width={12}
                        height={12}
                        rx={3}
                        fill="var(--mutiny-surface)"
                        stroke={color}
                        strokeWidth={2}
                      />
                    </g>
                  )
                }
                const node = row.node
                const lane = laneMap.get(node.lineageId)
                const color = laneColor(lane?.laneIndex ?? 0)
                const cx = laneX(node.laneIndex)
                const isSelected = selectedNode?.id === node.id
                return (
                  <g
                    key={node.id}
                    className="cursor-pointer"
                    onClick={() => selectNode(node.id)}
                  >
                    {node.isActiveHead || isSelected ? (
                      <circle
                        cx={cx}
                        cy={cy}
                        r={isSelected ? 8.5 : 7.5}
                        fill="none"
                        stroke={color}
                        strokeOpacity={isSelected ? 0.9 : 0.45}
                        strokeWidth={2}
                      />
                    ) : null}
                    <circle
                      cx={cx}
                      cy={cy}
                      r={node.commit.synthetic ? 4.5 : node.isMergeCommit ? 6 : 5.5}
                      fill={node.commit.synthetic ? 'var(--mutiny-surface)' : color}
                      stroke={color}
                      strokeWidth={2}
                    />
                    {node.isMergeCommit ? (
                      <circle cx={cx} cy={cy} r={2.2} fill="var(--mutiny-surface)" />
                    ) : null}
                  </g>
                )
              })}
            </svg>

            <div className="min-w-0 flex-1 divide-y divide-border/50">
              {collapsed.rows.map(row => {
                const node = row.kind === 'node' ? row.node : null
                const lane = laneMap.get(row.kind === 'node' ? row.node.lineageId : row.lineageId)
                const source = node?.isMergeCommit ? node.commit.mergedFromBranchId : undefined
                const sourceLabel = source ? branchById.get(source)?.name : undefined
                const linked = merges.incoming.get(row.id)
                const outside = source && !laneMap.has(source)
                const discipline = node?.commit.mergedDisciplines?.join(' + ') ?? node?.commit.mergedDiscipline
                const selected = selectedNode?.id === row.id
                const summary = row.kind === 'node' ? row.node.commit.summary : row.summary
                return (
                  <Button key={row.id} type="button" variant="ghost"
                    onClick={() => row.kind === 'group' ? toggleGroup(row.id) : selectNode(row.id)}
                    style={{ height: ROW_H }} title={sourceLabel ? sourceLabel + ' → ' + lane?.label + ' · ' + summary : summary}
                    aria-pressed={node ? selected : undefined}
                    className={`flex w-full min-w-0 flex-col items-stretch justify-center gap-0.5 rounded-none px-2 text-left text-xs font-normal ${selected ? 'bg-(--mutiny-accent-subtle)' : ''}`}
                    data-testid={`graph-${row.kind}-${row.id}`}>
                    <span className="flex min-w-0 items-center gap-1">
                      {row.kind === 'group' && <ChevronRight className="size-3.5" />}
                      {node?.isMergeCommit ? <GitMerge className="size-3.5" aria-hidden /> : node?.branchTips.length ? <GitBranch className="size-3" /> : null}
                      {node?.isMergeCommit ? <>
                        <span className="truncate font-medium" data-testid={`graph-merge-badge-${node.id}`}>
                          {sourceLabel ? 'Merged ' + sourceLabel : summary}
                        </span>
                        <span aria-hidden>→</span>
                        <span className="max-w-[42%] shrink-0 truncate font-semibold">{lane?.label}</span>
                      </> : <span className="truncate font-medium">{summary}</span>}
                      {node?.tags.length ? <Tag className="size-3" /> : null}
                    </span>
                    <span className="flex min-w-0 items-center gap-1 text-[11px] text-muted-foreground">
                      {node?.isMergeCommit ? <>
                        {!linked && <Badge asChild variant="secondary" className="shrink-0 px-1 py-0 text-[10px]">
                          <span>{outside && sourceLabel ? 'Source hidden' : 'Source unavailable'}</span>
                        </Badge>}
                        <span className="truncate">
                          {node.commit.actorName}{discipline && discipline !== 'branch' && ' · ' + discipline}
                        </span>
                      </> : <span className="truncate font-medium" title={lane?.label}>{lane?.label}</span>}
                      {node?.commit.rebased && <span data-testid={`graph-rebased-badge-${node.id}`}>updated</span>}
                      {row.kind === 'group' && <span className="shrink-0">{row.count} commits</span>}
                      <span className="ml-auto shrink-0 font-mono">{row.kind === 'group' ? `r${row.fromRevision}–${row.toRevision}` : `r${row.node.revision}`}</span>
                    </span>
                  </Button>
                )
              })}
            </div>
          </div>
        </div>

        {/* Right: Commit & Branch Inspector */}
        <div className="flex min-w-0 flex-col gap-3 rounded-md border border-border bg-background p-3 text-xs [overflow-wrap:anywhere]" data-testid="graph-node-inspector">
          {selectedNode && selectedLane ? (
            <>
              <div className="space-y-2.5">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <svg className="size-2.5 shrink-0" aria-hidden><circle cx="5" cy="5" r="4" fill={laneColor(selectedLane.laneIndex)} /></svg>
                    <strong className="text-xs font-semibold">{selectedLane.label}</strong>
                  </div>
                  <Badge variant="outline" className="shrink-0 whitespace-nowrap font-mono text-[10px]">
                    Rev {selectedNode.revision}
                  </Badge>
                </div>

                <p className="font-medium leading-snug text-foreground">{selectedNode.commit.summary}</p>

                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
                  <span className="inline-flex items-center gap-1">
                    {selectedNode.commit.actorKind === 'agent' ? (
                      <Bot className="size-3" aria-hidden />
                    ) : (
                      <User className="size-3" aria-hidden />
                    )}
                    {selectedNode.commit.actorName}
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <GitCommitHorizontal className="size-3" aria-hidden />
                    <code>{selectedNode.commit.commandType}</code>
                  </span>
                  <span title={selectedNode.commit.committedAt}>
                    {formatShortTime(selectedNode.commit.committedAt)}
                  </span>
                </div>

                {sourceId && (
                  <div className="space-y-1.5 rounded-md border border-border p-2">
                    <p className="font-medium">
                      Merged from {branchById.get(sourceId)?.name ?? 'another branch'}
                      {branchById.has(sourceId) && selectedNode.commit.mergedFromRevision !== undefined && ` Rev ${selectedNode.commit.mergedFromRevision}`}
                    </p>
                    <p className="text-muted-foreground">Into {selectedLane.label} · r{selectedNode.revision}</p>
                    {sourceNode && selectedNode.commit.mergedFromRevision === undefined && (
                      <p className="text-muted-foreground">Source estimated from the merge time.</p>
                    )}
                    {sourceNode ? (
                      <Button size="xs" variant="outline" onClick={() => jumpTo(sourceNode.id)}>
                        Go to source · r{sourceNode.revision}
                      </Button>
                    ) : !laneMap.has(sourceId) && branchById.has(sourceId) ? (
                      <Button size="xs" variant="outline" disabled={!connected || loading || !channel}
                        onClick={() => void traceMerge(selectedNode, sourceId)}>
                        <GitMerge />Show connection
                      </Button>
                    ) : (
                      <p className="text-muted-foreground">
                        Source revision unavailable in this view.
                        {laneMap.has(sourceId) && hasOlderEdits && ' Load older edits to look further back.'}
                      </p>
                    )}
                  </div>
                )}
                {merges.outgoing.get(selectedNode.id)?.map(target => (
                  <Button key={target.id} size="sm" variant="outline" className="h-auto min-h-7 max-w-full whitespace-normal"
                    onClick={() => jumpTo(target.id)}>
                    <GitMerge />Merged into {laneMap.get(target.lineageId)?.label} · r{target.revision}
                  </Button>
                ))}

                {selectedLane.laneIndex > 0 ? (
                  <div className="rounded border border-border bg-muted/40 p-2 text-[11px] text-muted-foreground">
                    Forked from <strong className="text-foreground">{parentName} Rev {selectedLane.baseRevision}</strong> ·{' '}
                    <span className="font-mono text-foreground">{statusLabel(selectedStatus)}</span>
                    {selectedStatus?.parentRevision != null && <> · {parentName} now at Rev {selectedStatus.parentRevision}</>}
                  </div>
                ) : null}

                {selectedNode.tags.length > 0 ? (
                  <div className="flex flex-wrap gap-1">
                    {selectedNode.tags.map((t) => (
                      <Badge key={t.versionId} variant="secondary" className="max-w-full whitespace-normal break-all text-[10px]">
                        <Tag className="mr-1 size-2.5" aria-hidden />
                        {t.name}
                      </Badge>
                    ))}
                  </div>
                ) : null}

                {selectedNode.commit.changedIds.length > 0 ? (
                  <details key={selectedNode.id}>
                    <summary className="cursor-pointer text-muted-foreground">Touched records ({selectedNode.commit.elementCount})</summary>
                    <div className="mt-2 flex max-h-28 flex-wrap gap-1 overflow-y-auto">
                      {selectedNode.commit.changedIds.map(id => (
                        <code key={id} className="rounded bg-muted px-1.5 py-0.5 text-[10px]">{id}</code>
                      ))}
                    </div>
                    {selectedNode.commit.changedIds.length < selectedNode.commit.elementCount &&
                      <p className="mt-1 text-muted-foreground">Showing the first {selectedNode.commit.changedIds.length} records.</p>}
                  </details>
                ) : null}
              </div>

              <div className="flex flex-col gap-1.5 border-t border-border pt-2.5 [&_button]:h-auto [&_button]:min-h-7 [&_button]:max-w-full [&_button]:whitespace-normal">
                {selectedBranch && isOpenBranch(selectedBranch) && currentBranch?.branchId === selectedBranch.branchId && (restack || (selectedStatus?.behind ?? 0) > 0) && canEdit ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    disabled={rebasing || !connected || !channel}
                    onClick={() => void handleRebaseSelected()}
                    data-testid="graph-inspect-rebase"
                  >
                    {rebasing ? <Spinner /> : <GitPullRequestArrow className="mr-1.5 size-3.5" aria-hidden />}
                    {rebasing ? 'Updating…' : restack ? 'Rebase onto next open ancestor' : `Update from ${rootName} (-${selectedStatus?.behind} behind)`}
                  </Button>
                ) : null}

                {selectedBranch && isOpenBranch(selectedBranch) && currentBranch?.branchId === selectedBranch.branchId && !parentEnded && onProposeMerge && canEdit ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={onProposeMerge}
                    data-testid="graph-inspect-merge"
                  >
                    <GitMerge className="mr-1.5 size-3.5" aria-hidden />
                    Merge into {rootName}
                  </Button>
                ) : null}

                {selectedBranch && selectedLane.laneIndex > 0 && onCompareBranch ? (
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => onCompareBranch(selectedBranch.branchId)}
                    data-testid="graph-inspect-compare"
                  >
                    <GitCompare className="mr-1.5 size-3.5" aria-hidden />
                    Compare vs {rootName} (3D + Sheets)
                  </Button>
                ) : null}

                {selectedBranch && selectedBranch.branchId !== currentBranch?.branchId && onOpenBranch ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => onOpenBranch(selectedBranch)}
                    data-testid="graph-inspect-open-branch"
                  >
                    <GitBranch className="mr-1.5 size-3.5" aria-hidden />
                    Switch to branch
                  </Button>
                ) : currentBranch && selectedLane.isMain && onOpenBranch ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => onOpenBranch(null)}
                  >
                    <GitBranch className="mr-1.5 size-3.5" aria-hidden />
                    Switch back to Main
                  </Button>
                ) : null}

                {selectedNode.isMergeCommit && selectedLane.isMain && channel?.reverseMergeAvailable?.() ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    disabled={!canEdit || !connected}
                    title={!canEdit ? 'Edit access is required to propose a merge reversal.' : `Propose a reviewed reversal of merge Rev ${selectedNode.revision}`}
                    onClick={() => openReversalDialog(selectedNode.revision)}
                    data-testid="graph-inspect-reverse-merge"
                  >
                    <RotateCcw className="mr-1.5 size-3.5" aria-hidden />
                    Reverse this merge…
                  </Button>
                ) : null}

                {selectedNode.commit.changedIds.length > 0 ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() =>
                      onShowInModel(selectedNode.commit.changedIds, `Rev ${selectedNode.revision}: ${selectedNode.commit.summary}`)
                    }
                    data-testid="graph-inspect-show-3d"
                  >
                    <Focus className="mr-1.5 size-3.5" aria-hidden />
                    Inspect touched elements in 3D
                  </Button>
                ) : null}

                <div className="flex flex-wrap items-center gap-1.5">
                  {onCreateBranchFrom && canForkHere ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="flex-1 text-xs"
                      disabled={!canEdit}
                      onClick={() => onCreateBranchFrom(selectedNode.revision, selectedNode.tags[0]?.name)}
                    >
                      <Plus className="mr-1 size-3" aria-hidden />
                      Branch here
                    </Button>
                  ) : null}
                  {onOpenVersionsDialog ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="flex-1 text-xs"
                      onClick={onOpenVersionsDialog}
                    >
                      All versions
                    </Button>
                  ) : null}
                </div>
              </div>
            </>
          ) : (
            <p className="text-muted-foreground">Select any node in the graph to inspect its commit details, compare branches, or fork.</p>
          )}
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-1 text-[11px] text-muted-foreground">
        <span>Up to {historyLimit} recent edits per branch · {mergesOnly ? 'Solid lines follow history and merges · dashed lines show forks' : rootName + ' always shown'}</span>
        {hasOlderEdits && (
          <Button size="xs" variant="outline" disabled={loading || !connected} onClick={() => void loadOlder()}>
            Load older edits
          </Button>
        )}
        {!mergesOnly && expandedGroups.size > 0 && <Button size="xs" variant="ghost" onClick={() => setExpandedGroups(new Set())}>Collapse groups</Button>}
      </div>

      <Dialog
        open={reversalRev !== null}
        onOpenChange={(open) => {
          if (!open) {
            reversalRequestSeq.current += 1
            setReversalRev(null)
            setReversalPreview(null)
            setReversalError(null)
            setReversalSubmitting(false)
          }
        }}
      >
        <DialogContent className="max-h-[85vh] max-w-xl overflow-y-auto" data-testid="reverse-merge-dialog">
          <DialogHeader>
            <DialogTitle>Propose merge reversal · Rev {reversalRev}</DialogTitle>
            <DialogDescription>
              Compute a three-way reversal of this merge against Main without changing Main directly.
            </DialogDescription>
          </DialogHeader>

          {reversalLoading && (
            <p role="status" className="flex items-center gap-2 py-4 text-xs text-muted-foreground">
              <Spinner /> Computing reversal against current Main…
            </p>
          )}

          {reversalError && (
            <Alert variant="destructive" data-testid="reverse-merge-error">
              <AlertTitle>Reversal could not be prepared</AlertTitle>
              <AlertDescription>{reversalError}</AlertDescription>
            </Alert>
          )}

          {reversalPreview && !reversalLoading && (
            <div className="space-y-3 text-xs">
              <div className="rounded-md border border-border bg-muted/30 p-3 space-y-1">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold">
                    Merge Rev {reversalPreview.target.revision}
                    {reversalPreview.sourceBranchName ? ` · ${reversalPreview.sourceBranchName}` : ''}
                  </span>
                  <Badge variant="outline" className="font-mono text-[10px]">
                    Main head r{reversalPreview.mainHead}
                  </Badge>
                </div>
                <p className="text-muted-foreground">
                  {reversalPreview.target.label} · originally merged by {reversalPreview.target.actorName}
                </p>
              </div>

              {reversalPreview.status === 'conflict' && (
                <Alert variant="destructive" data-testid="reverse-merge-conflicts">
                  <AlertTitle>Conflicting later changes on Main</AlertTitle>
                  <AlertDescription className="space-y-2">
                    <p>{reversalPreview.message}</p>
                    <ul className="list-disc pl-4 space-y-1">
                      {reversalPreview.conflicts.slice(0, 8).map((c, idx) => (
                        <li key={`${c.elementId}-${idx}`}>
                          <code className="font-mono">{c.elementId}</code>: {c.words}
                        </li>
                      ))}
                    </ul>
                  </AlertDescription>
                </Alert>
              )}

              {reversalPreview.status === 'already_reversed' && (
                <Alert data-testid="reverse-merge-already-reversed">
                  <AlertTitle>Nothing remains to reverse</AlertTitle>
                  <AlertDescription>{reversalPreview.message}</AlertDescription>
                </Alert>
              )}

              <div className="rounded-md border border-border p-3 space-y-2" data-testid="reverse-merge-changes">
                <p className="font-semibold">What would change on Main once approved</p>
                <div className="flex flex-wrap gap-1.5">
                  <Badge variant={reversalPreview.deletes.length > 0 ? 'destructive' : 'secondary'}>
                    −{reversalPreview.deletes.length} removed
                  </Badge>
                  <Badge variant={reversalPreview.edits.length > 0 ? 'default' : 'secondary'}>
                    {reversalPreview.edits.length} reverted
                  </Badge>
                  <Badge variant={reversalPreview.creates.length > 0 ? 'default' : 'secondary'}>
                    +{reversalPreview.creates.length} restored
                  </Badge>
                  {reversalPreview.connectionCounts && (
                    <Badge variant="outline">
                      {reversalPreview.connectionCounts.added + reversalPreview.connectionCounts.removed} connections
                    </Badge>
                  )}
                  {reversalPreview.changedSettingsKeys && reversalPreview.changedSettingsKeys.length > 0 && (
                    <Badge variant="outline">settings: {reversalPreview.changedSettingsKeys.join(', ')}</Badge>
                  )}
                </div>
                {(reversalPreview.deletes.length > 0 || reversalPreview.edits.length > 0 || reversalPreview.creates.length > 0) && (
                  <div className="flex max-h-24 flex-wrap gap-1 overflow-y-auto pt-1">
                    {reversalPreview.deletes.slice(0, 24).map((id) => (
                      <code key={`del-${id}`} className="rounded bg-destructive/15 px-1.5 py-0.5 text-[10px]">−{id}</code>
                    ))}
                    {reversalPreview.edits.slice(0, 24).map((id) => (
                      <code key={`ed-${id}`} className="rounded bg-muted px-1.5 py-0.5 text-[10px]">~{id}</code>
                    ))}
                    {reversalPreview.creates.slice(0, 24).map((id) => (
                      <code key={`cr-${id}`} className="rounded bg-primary/15 px-1.5 py-0.5 text-[10px]">+{id}</code>
                    ))}
                  </div>
                )}
              </div>

              <div className="rounded-md border border-border p-3 space-y-1.5" data-testid="reverse-merge-kept-later">
                <p className="font-semibold">
                  Later work that stays ({reversalPreview.keptLaterRevisions.length})
                </p>
                {reversalPreview.keptLaterRevisions.length === 0 ? (
                  <p className="text-muted-foreground">No later revisions were saved on Main after Rev {reversalPreview.target.revision}.</p>
                ) : (
                  <ul className="max-h-28 space-y-1 overflow-y-auto">
                    {reversalPreview.keptLaterRevisions.map((kept) => (
                      <li key={kept.revision} className="flex items-center justify-between gap-2 rounded bg-muted/40 px-2 py-1">
                        <span className="min-w-0 truncate">
                          <span className="font-mono font-medium">r{kept.revision}</span> · {kept.summary}
                        </span>
                        <span className="shrink-0 text-[10px] text-muted-foreground">{kept.actorName}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              {reversalPreview.status === 'preview' && (
                <>
                  <p className="rounded-md border border-border bg-muted/30 p-2.5 text-[11px] text-muted-foreground">
                    Main stays unchanged at Rev {reversalPreview.mainHead}. Creating this reversal opens a branch so you can inspect branch comparison (3D + affected drawings) and send it through the same access, checks, and review rules as any other merge.
                  </p>
                  <div className="space-y-2">
                    <div className="space-y-1">
                      <Label htmlFor="reverse-merge-branch-name" className="text-xs">Reversal branch name</Label>
                      <Input
                        id="reverse-merge-branch-name"
                        data-testid="reverse-merge-branch-name"
                        maxLength={80}
                        value={reversalBranchName}
                        onChange={(e) => setReversalBranchName(e.target.value)}
                      />
                    </div>
                    <div className="space-y-1">
                      <Label htmlFor="reverse-merge-summary" className="text-xs">Reason for reversal (optional)</Label>
                      <Textarea
                        id="reverse-merge-summary"
                        data-testid="reverse-merge-summary"
                        maxLength={400}
                        rows={2}
                        placeholder="Explain why this merge should be reversed."
                        value={reversalSummary}
                        onChange={(e) => setReversalSummary(e.target.value)}
                      />
                    </div>
                  </div>
                </>
              )}
            </div>
          )}

          <DialogFooter className="gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={reversalSubmitting}
              onClick={() => setReversalRev(null)}
            >
              Cancel
            </Button>
            {reversalRev !== null && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={reversalLoading || reversalSubmitting || !connected}
                onClick={() => void loadReversalPreview(reversalRev)}
                data-testid="reverse-merge-refresh"
              >
                <RefreshCw className="mr-1.5 size-3.5" aria-hidden />
                Refresh preview
              </Button>
            )}
            <Button
              type="button"
              size="sm"
              disabled={
                !canEdit ||
                !connected ||
                reversalLoading ||
                reversalSubmitting ||
                reversalPreview?.status !== 'preview' ||
                !reversalBranchName.trim()
              }
              onClick={() => void handleConfirmReversal()}
              data-testid="reverse-merge-confirm"
            >
              {reversalSubmitting ? <Spinner /> : <RotateCcw className="mr-1.5 size-3.5" aria-hidden />}
              {reversalSubmitting ? 'Creating reversal…' : 'Create reversal proposal'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
