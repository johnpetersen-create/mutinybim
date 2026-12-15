'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  buildHistoryGraph,
  collapseHistoryRows,
  HISTORY_MAIN_LINEAGE_ID,
  type BranchRef,
  type HistoryCommitSummary,
  type HistoryGraphNode,
  type ModelState,
  type SavedVersion,
} from '@permitzip/bim-kernel'
import {
  Bot,
  ChevronRight,
  Focus,
  GitBranch,
  GitCommitHorizontal,
  GitCompare,
  GitMerge,
  GitPullRequestArrow,
  Plus,
  RefreshCw,
  Tag,
  User,
} from 'lucide-react'
import { toast } from 'sonner'
import { Badge } from '../../ui/badge'
import { Button } from '../../ui/button'
import { Input } from '../../ui/input'
import { Spinner } from '../../ui/spinner'
import { ask, type BranchChannel } from '../branches/useBranches'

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
  readonly onShowInModel: (ids: readonly string[], label?: string) => void
  readonly onOpenVersionsDialog?: () => void
}

interface HistoryLogPayload {
  readonly mainHead: number
  readonly mainCommits: readonly HistoryCommitSummary[]
  readonly branchCommits: Readonly<Record<string, readonly HistoryCommitSummary[]>>
}

const ROW_H = 44
const LANE_W = 22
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
  const bendSpan = Math.min(ROW_H, span)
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

export function BranchHistoryGraph({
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
  onShowInModel,
  onOpenVersionsDialog,
}: BranchHistoryGraphProps) {
  const [log, setLog] = useState<HistoryLogPayload | null>(null)
  const [fetchedBranches, setFetchedBranches] = useState<readonly BranchRef[] | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null)
  const [filterLane, setFilterLane] = useState<string | null>(null)
  const [expandedGroups, setExpandedGroups] = useState<ReadonlySet<string>>(() => new Set())
  const [tagName, setTagName] = useState('')
  const [savingTag, setSavingTag] = useState(false)
  const [rebasing, setRebasing] = useState(false)
  const [nonce, setNonce] = useState(0)

  const refresh = useCallback(() => setNonce((n) => n + 1), [])

  const branchesKey = useMemo(
    () => branches.map((b) => `${b.branchId}:${b.state}:${b.baseRevision}:${b.name}`).join('|'),
    [branches],
  )

  useEffect(() => {
    setSelectedNodeId(null)
  }, [currentBranch?.branchId])

  useEffect(() => {
    if (!channel || !connected) return
    let live = true
    setLoading(true)
    setError(null)
    const shouldRefreshBranches = channel.branchesAvailable()
    const branchListPromise = shouldRefreshBranches
      ? ask(channel, { type: 'branch_list' }, 'branches')
          .then((r) => r.branches)
          .catch(() => null)
      : Promise.resolve(null)
    Promise.all([
      ask(channel, { type: 'history_log', limit: 80, includeBranches: true }, 'history_log_result'),
      branchListPromise,
    ])
      .then(([res, freshBranches]) => {
        if (!live) return
        setLog({
          mainHead: res.mainHead,
          mainCommits: res.mainCommits,
          branchCommits: res.branchCommits,
        })
        if (freshBranches) setFetchedBranches(freshBranches)
      })
      .catch((err: unknown) => {
        if (!live) return
        setError(err instanceof Error ? err.message : 'Could not load revision history.')
      })
      .finally(() => {
        if (live) setLoading(false)
      })
    return () => {
      live = false
    }
  }, [channel, connected, model?.modelId, model?.revision, currentBranch?.branchId, currentBranch?.state, currentBranch?.baseRevision, branches.length, branchesKey, versions.length, nonce])

  const effectiveBranches = useMemo(() => {
    const byId = new Map<string, BranchRef>()
    for (const b of branches) byId.set(b.branchId, b)
    if (fetchedBranches) {
      for (const b of fetchedBranches) byId.set(b.branchId, b)
    }
    if (currentBranch) {
      byId.set(currentBranch.branchId, currentBranch)
    }
    return [...byId.values()]
  }, [branches, fetchedBranches, currentBranch])

  const mainModelId = useMemo(() => {
    const raw = model?.modelId ?? 'main'
    const idx = raw.indexOf('~')
    return idx > 0 ? raw.slice(0, idx) : raw
  }, [model?.modelId])

  const graph = useMemo(() => {
    const mainHead = log?.mainHead ?? (currentBranch ? currentBranch.baseRevision : Number(model?.revision ?? 0))
    return buildHistoryGraph({
      mainModelId,
      mainHead,
      mainCommits: log?.mainCommits ?? [],
      branches: effectiveBranches,
      branchCommits: log?.branchCommits ?? {},
      versions,
      activeLineageId: currentBranch ? currentBranch.branchId : HISTORY_MAIN_LINEAGE_ID,
    })
  }, [log, mainModelId, currentBranch, model?.revision, effectiveBranches, versions])

  const laneMap = useMemo(() => new Map(graph.lanes.map((l) => [l.lineageId, l])), [graph.lanes])
  const branchById = useMemo(() => new Map(effectiveBranches.map((b) => [b.branchId, b])), [effectiveBranches])
  const activeBranchLane = currentBranch ? laneMap.get(currentBranch.branchId) ?? null : null
  const activeBranchHeadRev = currentBranch
    ? Math.max(Number(model?.revision ?? currentBranch.baseRevision), activeBranchLane?.headRevision ?? currentBranch.baseRevision)
    : null

  const visibleNodes = useMemo(() => {
    if (!filterLane) return graph.nodes
    return graph.nodes.filter((n) => n.lineageId === filterLane || n.lineageId === HISTORY_MAIN_LINEAGE_ID)
  }, [graph.nodes, filterLane])

  const selectedNode: HistoryGraphNode | null = useMemo(() => {
    if (selectedNodeId) {
      const hit = graph.nodes.find((n) => n.id === selectedNodeId)
      if (hit) return hit
    }
    return graph.nodes.find((n) => n.isActiveHead) ?? graph.nodes[0] ?? null
  }, [graph.nodes, selectedNodeId])

  const selectedLane = selectedNode ? laneMap.get(selectedNode.lineageId) ?? null : null
  const selectedBranch = selectedNode && selectedNode.lineageId !== HISTORY_MAIN_LINEAGE_ID
    ? branchById.get(selectedNode.lineageId) ?? null
    : null

  const collapsed = useMemo(
    () => collapseHistoryRows(visibleNodes, graph.edges, { expandedGroupIds: expandedGroups }),
    [visibleNodes, graph.edges, expandedGroups],
  )

  const toggleGroup = useCallback((groupId: string) => {
    setExpandedGroups((prev) => {
      const next = new Set(prev)
      if (next.has(groupId)) next.delete(groupId)
      else next.add(groupId)
      return next
    })
  }, [])

  const svgWidth = Math.max(64, PAD_X * 2 + Math.max(1, graph.lanes.length) * LANE_W)
  const svgHeight = Math.max(ROW_H, collapsed.rows.length * ROW_H)
  const visibleRowById = collapsed.rowIndexByNodeId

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
      toast.error(err instanceof Error ? err.message : 'Could not update branch from Main.')
    } finally {
      setRebasing(false)
    }
  }

  return (
    <div className="flex flex-col gap-3 rounded-lg border border-border bg-card/40 p-4" data-testid="branch-history-graph">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-3">
        <div className="flex flex-wrap items-center gap-2">
          <GitBranch className="size-4 text-primary" aria-hidden />
          <h2 className="text-sm font-semibold">Branch &amp; Revision Graph</h2>
          <Badge variant="outline" className="font-mono text-[11px]">
            main @ Rev {graph.mainHead}
          </Badge>
          {currentBranch && activeBranchHeadRev !== null ? (
            <Badge variant="outline" className="font-mono text-[11px]" data-testid="graph-active-branch-badge">
              {currentBranch.name} @ Rev {activeBranchHeadRev}
            </Badge>
          ) : null}
          <Badge variant="secondary" className="text-[11px]">
            {effectiveBranches.filter((b) => b.state === 'open').length} open branch{effectiveBranches.filter((b) => b.state === 'open').length === 1 ? '' : 'es'}
          </Badge>
          <Badge variant="secondary" className="text-[11px]">
            {versions.length} saved version{versions.length === 1 ? '' : 's'}
          </Badge>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {onSaveVersion && canEdit ? (
            <form
              className="flex items-center gap-1.5"
              onSubmit={(e) => {
                e.preventDefault()
                void handleSaveCheckpoint()
              }}
            >
              <Input
                value={tagName}
                onChange={(e) => setTagName(e.target.value)}
                placeholder="Save checkpoint tag…"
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
              onClick={() => onCreateBranchFrom(selectedNode?.revision ?? graph.mainHead)}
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

      {/* Lane legend & quick filter pills */}
      <div className="flex flex-wrap items-center gap-1.5" data-testid="graph-lane-pills">
        <Button
          type="button"
          size="sm"
          variant={filterLane === null ? 'secondary' : 'ghost'}
          className="h-6 px-2 text-[11px]"
          onClick={() => setFilterLane(null)}
        >
          All lanes ({graph.lanes.length})
        </Button>
        {graph.lanes.map((lane) => {
          const isFiltered = filterLane === lane.lineageId
          return (
            <Button
              key={lane.lineageId}
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                setFilterLane((cur) => (cur === lane.lineageId ? null : lane.lineageId))
                const tip = graph.nodes.find((n) => n.branchTips.includes(lane.lineageId))
                if (tip) setSelectedNodeId(tip.id)
              }}
              className={`h-auto inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-colors ${
                isFiltered ? 'border-foreground bg-accent text-foreground' : 'border-border bg-background text-muted-foreground hover:text-foreground'
              }`}
              data-testid={`graph-lane-${lane.lineageId}`}
            >
              <span className="size-2 rounded-full shrink-0" style={{ backgroundColor: lane.colorToken }} />
              <span className="max-w-[180px] truncate">{lane.label}</span>
              {!lane.isMain ? (
                <span className="font-mono text-[10px] opacity-80">
                  +{lane.aheadCount}
                  {lane.behindCount > 0 ? ` / -${lane.behindCount}` : ''}
                </span>
              ) : (
                <span className="font-mono text-[10px] opacity-80">r{lane.headRevision}</span>
              )}
            </Button>
          )
        })}
      </div>

      {error ? (
        <div className="rounded border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs text-destructive">
          {error}
        </div>
      ) : null}

      {/* Main GitKraken-style split: SVG DAG + commit list on left, live inspector on right */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="max-h-[420px] overflow-auto rounded-md border border-border bg-background" data-testid="graph-dag-scroll">
          <div className="relative flex min-w-[520px]">
            {/* SVG Swimlanes, Bezier fork curves & commit nodes */}
            <svg
              width={svgWidth}
              height={svgHeight}
              className="shrink-0 select-none"
              aria-label="Branch and revision DAG"
            >
              {/* Faint vertical lane guide rails */}
              {graph.lanes.map((lane) => (
                <line
                  key={`guide-${lane.lineageId}`}
                  x1={laneX(lane.laneIndex)}
                  y1={0}
                  x2={laneX(lane.laneIndex)}
                  y2={svgHeight}
                  stroke={lane.colorToken}
                  strokeOpacity={0.14}
                  strokeWidth={1.5}
                />
              ))}

              {/* Commit chains, smooth cubic Bezier fork curves & solid merge curves back to Main */}
              {graph.edges.map((edge) => {
                const r0 = visibleRowById.get(edge.fromNodeId)
                const r1 = visibleRowById.get(edge.toNodeId)
                if (r0 === undefined || r1 === undefined) return null
                if (r0 === r1 && edge.fromLane === edge.toLane) return null
                const x0 = laneX(edge.fromLane)
                const y0 = rowY(r0)
                const x1 = laneX(edge.toLane)
                const y1 = rowY(r1)
                const d = historyGraphEdgePath(x0, y0, x1, y1)
                return (
                  <path
                    key={edge.id}
                    d={d}
                    fill="none"
                    stroke={edge.colorToken}
                    strokeWidth={edge.kind === 'merge' ? 2.6 : edge.kind === 'fork' ? 2.2 : 2.5}
                    strokeDasharray={edge.kind === 'fork' ? '4 2.5' : undefined}
                    strokeLinecap="round"
                    data-edge-kind={edge.kind}
                  />
                )
              })}

              {/* Commit nodes & collapsed micro-commit groups */}
              {collapsed.rows.map((row, rowIdx) => {
                const cy = rowY(rowIdx)
                if (row.kind === 'group') {
                  const lane = laneMap.get(row.lineageId)
                  const color = lane?.colorToken ?? '#2563eb'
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
                        fill="var(--background)"
                        stroke={color}
                        strokeWidth={2}
                      />
                    </g>
                  )
                }
                const node = row.node
                const lane = laneMap.get(node.lineageId)
                const color = lane?.colorToken ?? '#2563eb'
                const cx = laneX(node.laneIndex)
                const isSelected = selectedNode?.id === node.id
                return (
                  <g
                    key={node.id}
                    className="cursor-pointer"
                    onClick={() => setSelectedNodeId(node.id)}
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
                      fill={node.commit.synthetic ? 'var(--background)' : color}
                      stroke={color}
                      strokeWidth={2}
                    />
                    {node.isMergeCommit ? (
                      <circle cx={cx} cy={cy} r={2.2} fill="var(--background)" />
                    ) : null}
                  </g>
                )
              })}
            </svg>

            {/* Aligned interactive commit rows */}
            <div className="min-w-0 flex-1 divide-y divide-border/50">
              {collapsed.rows.map((row) => {
                if (row.kind === 'group') {
                  return (
                    <Button
                      key={row.id}
                      type="button"
                      variant="ghost"
                      onClick={() => toggleGroup(row.id)}
                      style={{ height: `${ROW_H}px` }}
                      className="flex w-full items-center justify-between gap-2 rounded-none px-3 text-left text-xs font-normal text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground"
                      data-testid={`graph-group-${row.id}`}
                    >
                      <div className="flex min-w-0 items-center gap-1.5 overflow-hidden">
                        <ChevronRight className="size-3.5 shrink-0" aria-hidden />
                        <span className="inline-flex shrink-0 items-center rounded border border-border bg-muted px-1.5 py-0.5 text-[10px] font-medium">
                          {row.count} commits
                        </span>
                        <span className="truncate font-medium text-foreground">{row.summary}</span>
                        <span className="truncate text-[11px] text-muted-foreground">by {row.actorName}</span>
                      </div>
                      <div className="flex shrink-0 items-center gap-2 text-[11px] text-muted-foreground">
                        {row.elementCount > 0 ? (
                          <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px]">
                            {row.elementCount} el
                          </span>
                        ) : null}
                        <span className="font-mono text-[10px]">r{row.fromRevision}–r{row.toRevision}</span>
                      </div>
                    </Button>
                  )
                }
                const node = row.node
                const isSelected = selectedNode?.id === node.id
                const mergedSourceLane = node.commit.mergedFromBranchId ? laneMap.get(node.commit.mergedFromBranchId) : undefined
                return (
                  <Button
                    key={node.id}
                    type="button"
                    variant="ghost"
                    onClick={() => setSelectedNodeId(node.id)}
                    style={{ height: `${ROW_H}px` }}
                    className={`flex w-full items-center justify-between gap-2 rounded-none px-3 text-left text-xs font-normal transition-colors ${
                      isSelected ? 'bg-accent/70 text-foreground' : 'hover:bg-muted/50 text-foreground'
                    }`}
                    data-testid={`graph-node-${node.id}`}
                  >
                    <div className="flex min-w-0 items-center gap-1.5 overflow-hidden">
                      {node.branchTips.map((tipId) => {
                        const tipLane = laneMap.get(tipId)
                        if (!tipLane) return null
                        return (
                          <span
                            key={tipId}
                            className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-semibold text-white"
                            style={{ backgroundColor: tipLane.colorToken }}
                          >
                            <GitBranch className="size-2.5" aria-hidden />
                            <span className="max-w-[130px] truncate">{tipLane.label}</span>
                          </span>
                        )
                      })}
                      {node.isMergeCommit ? (
                        <span
                          className="inline-flex shrink-0 items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-semibold"
                          style={
                            mergedSourceLane
                              ? { borderColor: mergedSourceLane.colorToken, color: mergedSourceLane.colorToken }
                              : undefined
                          }
                          data-testid={`graph-merge-badge-${node.id}`}
                        >
                          <GitMerge className="size-2.5" aria-hidden />
                          <span className="max-w-[140px] truncate">
                            {mergedSourceLane ? `Merged ${mergedSourceLane.label}` : 'Merged'}
                          </span>
                        </span>
                      ) : null}
                      {node.tags.map((v) => (
                        <span
                          key={v.versionId}
                          className="inline-flex shrink-0 items-center gap-1 rounded border border-warning-500/40 bg-warning-500/15 px-1.5 py-0.5 text-[10px] font-medium text-warning-700 dark:text-warning-300"
                        >
                          <Tag className="size-2.5" aria-hidden />
                          <span className="max-w-[120px] truncate">{v.name}</span>
                        </span>
                      ))}
                      {node.commit.rebased ? (
                        <span
                          className="inline-flex shrink-0 items-center rounded border border-border bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground"
                          data-testid={`graph-rebased-badge-${node.id}`}
                        >
                          updated
                        </span>
                      ) : null}
                      <span className={`truncate ${node.commit.synthetic ? 'text-muted-foreground italic' : 'font-medium'}`}>
                        {node.commit.summary}
                      </span>
                    </div>

                    <div className="flex shrink-0 items-center gap-2 text-[11px] text-muted-foreground">
                      {node.commit.elementCount > 0 ? (
                        <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px]">
                          {node.commit.elementCount} el
                        </span>
                      ) : null}
                      <span className="font-mono text-[10px]">r{node.revision}</span>
                      <span className="hidden w-16 truncate text-right sm:inline">{formatShortTime(node.commit.committedAt)}</span>
                    </div>
                  </Button>
                )
              })}
            </div>
          </div>
        </div>

        {/* Right: Commit & Branch Inspector */}
        <div className="flex flex-col justify-between gap-3 rounded-md border border-border bg-background p-3.5 text-xs" data-testid="graph-node-inspector">
          {selectedNode && selectedLane ? (
            <>
              <div className="space-y-2.5">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <span className="size-2.5 rounded-full shrink-0" style={{ backgroundColor: selectedLane.colorToken }} />
                    <strong className="text-xs font-semibold">{selectedLane.label}</strong>
                  </div>
                  <Badge variant="outline" className="font-mono text-[10px]">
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
                </div>

                {!selectedLane.isMain ? (
                  <div className="rounded border border-border bg-muted/40 p-2 text-[11px] text-muted-foreground">
                    Forked from <strong className="text-foreground">Main Rev {selectedLane.baseRevision}</strong> ·{' '}
                    <span className="font-mono text-foreground">+{selectedLane.aheadCount} ahead</span>
                    {selectedLane.behindCount > 0 ? (
                      <>
                        {' '}· <span className="font-mono text-warning-600 dark:text-warning-400">-{selectedLane.behindCount} behind Main</span>
                      </>
                    ) : (
                      <> · up to date with Main</>
                    )}
                  </div>
                ) : null}

                {selectedNode.tags.length > 0 ? (
                  <div className="flex flex-wrap gap-1">
                    {selectedNode.tags.map((t) => (
                      <Badge key={t.versionId} variant="secondary" className="text-[10px]">
                        <Tag className="mr-1 size-2.5" aria-hidden />
                        {t.name}
                      </Badge>
                    ))}
                  </div>
                ) : null}

                {selectedNode.commit.changedIds.length > 0 ? (
                  <div className="space-y-1">
                    <div className="text-[11px] font-medium text-muted-foreground">
                      Touched records ({selectedNode.commit.elementCount})
                    </div>
                    <div className="flex flex-wrap gap-1">
                      {selectedNode.commit.changedIds.slice(0, 8).map((id) => (
                        <code key={id} className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-foreground">
                          {id}
                        </code>
                      ))}
                      {selectedNode.commit.changedIds.length > 8 ? (
                        <span className="text-[10px] text-muted-foreground">
                          +{selectedNode.commit.changedIds.length - 8} more
                        </span>
                      ) : null}
                    </div>
                  </div>
                ) : null}
              </div>

              <div className="flex flex-col gap-1.5 border-t border-border pt-2.5">
                {selectedBranch && selectedBranch.state === 'open' && currentBranch?.branchId === selectedBranch.branchId && selectedLane.behindCount > 0 && canEdit ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    disabled={rebasing || !connected || !channel}
                    onClick={() => void handleRebaseSelected()}
                    data-testid="graph-inspect-rebase"
                  >
                    {rebasing ? <Spinner /> : <GitPullRequestArrow className="mr-1.5 size-3.5" aria-hidden />}
                    {rebasing ? 'Updating from Main…' : `Update from Main (-${selectedLane.behindCount} behind)`}
                  </Button>
                ) : null}

                {selectedBranch && selectedBranch.state === 'open' && currentBranch?.branchId === selectedBranch.branchId && onProposeMerge && canEdit ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={onProposeMerge}
                    data-testid="graph-inspect-merge"
                  >
                    <GitMerge className="mr-1.5 size-3.5" aria-hidden />
                    Merge into Main
                  </Button>
                ) : null}

                {selectedBranch && onCompareBranch ? (
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => onCompareBranch(selectedBranch.branchId)}
                    data-testid="graph-inspect-compare"
                  >
                    <GitCompare className="mr-1.5 size-3.5" aria-hidden />
                    Compare vs Main (3D + Sheets)
                  </Button>
                ) : null}

                {selectedBranch && onOpenBranch ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => onOpenBranch(selectedBranch)}
                    data-testid="graph-inspect-open-branch"
                  >
                    <GitBranch className="mr-1.5 size-3.5" aria-hidden />
                    Switch to {selectedBranch.name}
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

                <div className="flex items-center gap-1.5">
                  {onCreateBranchFrom ? (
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
    </div>
  )
}
