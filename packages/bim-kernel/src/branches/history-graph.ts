/**
 * Kernel History & Branch DAG Graph Primitive (`HistoryGraph`).
 *
 * Unifies `Changeset` history, `BranchRef` / working copies, and `SavedVersion`
 * checkpoints into one deterministic, host-independent Git-style DAG layout:
 *   - Lane 0 is always `main`.
 *   - Lanes 1..N are open/closed working copies sorted by recency & name.
 *   - Every node carries its `(laneIndex, rowIndex)`, commit metadata,
 *     attached branch tips, saved version tags, and fork/head markers.
 *   - Edges capture commit chains (`"commit"`), branch forks (`"fork"`), and
 *     merges (`"merge"`), ready for SVG, PDF, CLI, or AI-agent consumption.
 */
import type { Changeset } from "../changeset";
import { parseBranchModelId, type BranchRef, type SavedVersion } from "./types";

export const HISTORY_MAIN_LINEAGE_ID = "main";

export interface HistoryCommitSummary {
  readonly revision: number;
  readonly lineageId: string;
  readonly actorName: string;
  readonly actorKind: "human" | "agent" | "system";
  readonly committedAt: string;
  readonly summary: string;
  readonly commandType: string;
  readonly elementCount: number;
  readonly changedIds: readonly string[];
  readonly rebased: boolean;
  readonly synthetic?: boolean;
  /** Source branch id when this commit landed a branch merge (`merge_branch_part`), on Main or on another branch (#1339). */
  readonly mergedFromBranchId?: string;
  /** The source branch's head a branch-to-branch merge carried (#1339). */
  readonly mergedFromRevision?: number;
  /** Discipline landed by a partial or full branch merge commit, when recorded. */
  readonly mergedDiscipline?: string;
  /** All disciplines landed atomically when a merge commit combined a strongly-connected group. */
  readonly mergedDisciplines?: readonly string[];
}

export interface HistoryLane {
  readonly lineageId: string;
  readonly modelId: string;
  readonly label: string;
  readonly laneIndex: number;
  readonly colorToken: string;
  readonly state: "open" | "merge_proposed" | "merged" | "closed";
  readonly baseRevision: number | null;
  readonly headRevision: number;
  readonly aheadCount: number;
  readonly behindCount: number;
  readonly isMain: boolean;
  /** The lane this branch forked from (#1339): `"main"`, or a parent branch's id. */
  readonly parentLineageId?: string;
  readonly createdBy?: string;
  readonly createdAt?: string;
}

export interface HistoryGraphNode {
  /** Stable node id: `${lineageId}@${revision}` */
  readonly id: string;
  readonly revision: number;
  readonly lineageId: string;
  readonly laneIndex: number;
  readonly rowIndex: number;
  readonly commit: HistoryCommitSummary;
  /** Branch lineage IDs whose tip sits on this exact node (`"main"` or `branchId`). */
  readonly branchTips: readonly string[];
  /** Saved version tags pinned to this exact node. */
  readonly tags: readonly SavedVersion[];
  /** True when one or more branches forked off this node. */
  readonly isForkPoint: boolean;
  /** True when this node is the live head of the active session's lineage. */
  readonly isActiveHead: boolean;
  /** True when this node landed a full or partial branch merge into Main. */
  readonly isMergeCommit?: boolean;
}

export interface HistoryGraphEdge {
  readonly id: string;
  readonly fromNodeId: string;
  readonly toNodeId: string;
  readonly fromLane: number;
  readonly toLane: number;
  readonly fromRow: number;
  readonly toRow: number;
  readonly kind: "commit" | "fork" | "merge";
  readonly lineageId: string;
  readonly colorToken: string;
}

export interface HistoryGraph {
  readonly lanes: readonly HistoryLane[];
  readonly nodes: readonly HistoryGraphNode[];
  readonly edges: readonly HistoryGraphEdge[];
  readonly mainHead: number;
  readonly totalCommits: number;
}

export interface BuildHistoryGraphInput {
  readonly mainModelId: string;
  readonly mainHead: number;
  readonly mainCommits: readonly HistoryCommitSummary[];
  readonly branches: readonly BranchRef[];
  readonly branchCommits: Readonly<Record<string, readonly HistoryCommitSummary[]>>;
  readonly versions: readonly SavedVersion[];
  readonly activeLineageId?: string;
}

const LANE_COLORS = [
  "#2563eb", // main (royal blue)
  "#16a34a", // lane 1 (emerald)
  "#d97706", // lane 2 (amber)
  "#9333ea", // lane 3 (purple)
  "#0891b2", // lane 4 (cyan)
  "#e11d48", // lane 5 (rose)
  "#4f46e5", // lane 6 (indigo)
] as const;

function laneColor(index: number): string {
  return LANE_COLORS[index % LANE_COLORS.length]!;
}

/** Human-readable one-line summary of a kernel `Changeset` without building-discipline coupling. */
export function summarizeChangeset(cs: Changeset, lineageId: string): HistoryCommitSummary {
  const touchedSet = new Set<string>();
  for (const el of cs.elements) touchedSet.add(el.id);
  for (const id of cs.removedIds ?? []) touchedSet.add(id);
  const changedIds = [...touchedSet];

  const cmd = cs.command as Record<string, unknown>;
  const cmdType = typeof cmd.type === "string" ? cmd.type : "edit";
  const summary = formatCommandSummary(cmdType, cmd, cs);
  let mergedFromBranchId: string | undefined;
  let mergedDiscipline: string | undefined;
  let mergedDisciplines: readonly string[] | undefined;
  let mergedFromRevision: number | undefined;
  if (cmdType === "merge_branch_part") {
    if (typeof cmd.sourceRevision === "number" && Number.isInteger(cmd.sourceRevision)) mergedFromRevision = cmd.sourceRevision;
    if (typeof cmd.branchModelId === "string") {
      mergedFromBranchId = parseBranchModelId(cmd.branchModelId)?.branchId;
    }
    if (typeof cmd.discipline === "string" && cmd.discipline.trim().length > 0) {
      mergedDiscipline = cmd.discipline.trim();
    }
    if (Array.isArray(cmd.disciplines)) {
      const cleaned = cmd.disciplines.filter((d): d is string => typeof d === "string" && d.trim().length > 0).map((d) => d.trim());
      if (cleaned.length > 1) mergedDisciplines = cleaned;
    }
  }

  return {
    revision: Number(cs.revision),
    lineageId,
    actorName: cs.actor.name || cs.actor.id || "Unknown",
    actorKind: cs.actor.kind === "agent" ? "agent" : (cs.actor.kind as string) === "system" ? "system" : "human",
    committedAt: cs.committedAt,
    summary,
    commandType: cmdType,
    elementCount: changedIds.length,
    changedIds: changedIds.slice(0, 64),
    rebased: cs.rebased,
    ...(mergedFromBranchId ? { mergedFromBranchId } : {}),
    ...(mergedFromRevision !== undefined ? { mergedFromRevision } : {}),
    ...(mergedDiscipline ? { mergedDiscipline } : {}),
    ...(mergedDisciplines ? { mergedDisciplines } : {}),
  };
}

function formatCommandSummary(cmdType: string, cmd: Record<string, unknown>, cs: Changeset): string {
  if (cmdType === "merge_branch_part" && typeof cmd.label === "string" && cmd.label.trim().length > 0) {
    const count = cs.elements.length + (cs.removedIds?.length ?? 0);
    return `${cmd.label.trim()}${count > 0 ? ` (${count} record${count === 1 ? "" : "s"})` : ""}`;
  }
  if (cmdType === "batch_edits" && Array.isArray(cmd.commands)) {
    const inner = cmd.commands as readonly Record<string, unknown>[];
    if (inner.length === 1 && typeof inner[0]?.type === "string") {
      return formatCommandSummary(inner[0].type, inner[0], cs);
    }
    const types = [...new Set(inner.map((c) => (typeof c.type === "string" ? c.type.replaceAll("_", " ") : "edit")))];
    const preview = types.slice(0, 2).join(", ");
    return `Batch (${inner.length} steps): ${preview}${types.length > 2 ? ", …" : ""}`;
  }
  if (cmdType === "record_determination" && typeof cmd.title === "string") {
    return `Decision: ${cmd.title}`;
  }
  if (cmdType === "set_parameters" && typeof cmd.id === "string") {
    const vals = cmd.values && typeof cmd.values === "object" ? Object.keys(cmd.values as Record<string, unknown>) : [];
    return `Updated ${cmd.id}${vals.length > 0 ? ` (${vals.slice(0, 3).join(", ")})` : ""}`;
  }
  if (cmdType === "edit_text_note" && typeof cmd.itemId === "string") {
    return `Edited note ${cmd.itemId}`;
  }
  if (cmdType === "create_text_note" && typeof cmd.itemId === "string") {
    return `Added note ${cmd.itemId}`;
  }
  if (cmdType === "place_part" && typeof cmd.mark === "string") {
    return `Placed ${cmd.mark}`;
  }
  if (cmdType === "edit_schedule" && typeof cmd.viewId === "string") {
    return `Edited schedule ${cmd.viewId}`;
  }
  if (cmdType === "lock_group" && typeof cmd.groupId === "string") {
    return `${cmd.locked ? "Locked" : "Unlocked"} group ${cmd.groupId}`;
  }
  const readable = cmdType.replaceAll("_", " ");
  const count = cs.elements.length + (cs.removedIds?.length ?? 0);
  return `${readable.charAt(0).toUpperCase()}${readable.slice(1)}${count > 0 ? ` (${count} record${count === 1 ? "" : "s"})` : ""}`;
}

function nodeIdOf(lineageId: string, revision: number): string {
  return `${lineageId}@${revision}`;
}

/** Builds a deterministic GitKraken-style commit & branch DAG from Main commits, branches, branch commits, and saved versions. */
export function buildHistoryGraph(input: BuildHistoryGraphInput): HistoryGraph {
  const activeLineageId = input.activeLineageId ?? HISTORY_MAIN_LINEAGE_ID;
  const ownCommitsOf = (b: BranchRef): HistoryCommitSummary[] => {
    const raw = input.branchCommits[b.branchId] ?? input.branchCommits[b.modelId] ?? [];
    const byRev = new Map<number, HistoryCommitSummary>();
    for (const c of raw) {
      if (c.revision > b.baseRevision) byRev.set(c.revision, c);
    }
    return [...byRev.values()].sort((a, c) => a.revision - c.revision);
  };

  const knownBranchIds = new Set(input.branches.map((b) => b.branchId));
  /** A branch's parent lane: its parent branch when that branch is listed, else Main (older servers send no parent). */
  const parentLaneOf = (b: BranchRef): string => (b.parentBranchId && knownBranchIds.has(b.parentBranchId) ? b.parentBranchId : HISTORY_MAIN_LINEAGE_ID);
  const sortedBranches = [...input.branches].sort((a, b) => {
    const aOpen = a.state === "open" ? 0 : 1;
    const bOpen = b.state === "open" ? 0 : 1;
    if (aOpen !== bOpen) return aOpen - bOpen;
    const aLen = ownCommitsOf(a).length;
    const bLen = ownCommitsOf(b).length;
    if (aLen !== bLen) return bLen - aLen;
    return a.name.localeCompare(b.name);
  });

  const lanes: HistoryLane[] = [
    {
      lineageId: HISTORY_MAIN_LINEAGE_ID,
      modelId: input.mainModelId,
      label: "Main",
      laneIndex: 0,
      colorToken: laneColor(0),
      state: "open",
      baseRevision: null,
      headRevision: input.mainHead,
      aheadCount: 0,
      behindCount: 0,
      isMain: true,
    },
  ];

  const laneById = new Map<string, HistoryLane>([[HISTORY_MAIN_LINEAGE_ID, lanes[0]!]]);

  sortedBranches.forEach((b, idx) => {
    const own = ownCommitsOf(b);
    const maxRev = own.reduce((m, c) => Math.max(m, c.revision), b.baseRevision);
    const lane: HistoryLane = {
      lineageId: b.branchId,
      modelId: b.modelId,
      label: b.name,
      laneIndex: idx + 1,
      colorToken: laneColor(idx + 1),
      state: b.state,
      baseRevision: b.baseRevision,
      headRevision: maxRev,
      aheadCount: own.length,
      behindCount: Math.max(0, input.mainHead - b.baseRevision),
      isMain: false,
      parentLineageId: parentLaneOf(b),
      createdBy: b.createdBy,
      createdAt: b.createdAt,
    };
    lanes.push(lane);
    laneById.set(b.branchId, lane);
  });

  // Collect all unique commits across Main + every branch, plus synthetic anchor nodes for mainHead, branch baseRevisions, and saved versions.
  const mainCommitByRev = new Map<number, HistoryCommitSummary>();
  for (const c of input.mainCommits) {
    mainCommitByRev.set(c.revision, { ...c, lineageId: HISTORY_MAIN_LINEAGE_ID });
  }

  const ensureMainRev = (rev: number, label: string, at: string): void => {
    if (!mainCommitByRev.has(rev)) {
      mainCommitByRev.set(rev, {
        revision: rev,
        lineageId: HISTORY_MAIN_LINEAGE_ID,
        actorName: "Model record",
        actorKind: "system",
        committedAt: at,
        summary: label,
        commandType: "checkpoint",
        elementCount: 0,
        changedIds: [],
        rebased: false,
        synthetic: true,
      });
    }
  };

  ensureMainRev(input.mainHead, `Main head (Rev ${input.mainHead})`, new Date(0).toISOString());
  const forkPointsOnMain = new Set<number>();
  for (const b of sortedBranches) {
    if (parentLaneOf(b) !== HISTORY_MAIN_LINEAGE_ID) continue;
    forkPointsOnMain.add(b.baseRevision);
    ensureMainRev(b.baseRevision, `Baseline Rev ${b.baseRevision}`, b.createdAt);
  }
  const versionsByMainRev = new Map<number, SavedVersion[]>();
  for (const v of input.versions) {
    if (v.modelId === input.mainModelId || !v.modelId.includes("~")) {
      ensureMainRev(v.revision, `Saved version: ${v.name}`, v.savedAt);
      const list = versionsByMainRev.get(v.revision) ?? [];
      list.push(v);
      versionsByMainRev.set(v.revision, list);
    }
  }

  type RawNode = {
    readonly id: string;
    readonly revision: number;
    readonly lineageId: string;
    readonly laneIndex: number;
    readonly commit: HistoryCommitSummary;
    readonly sortRev: number;
    readonly sortTime: number;
    readonly branchTips: string[];
    readonly tags: SavedVersion[];
    readonly isForkPoint: boolean;
  };

  const rawNodes: RawNode[] = [];
  const mainRevsAsc = [...mainCommitByRev.keys()].sort((a, b) => a - b);

  for (const rev of mainRevsAsc) {
    const commit = mainCommitByRev.get(rev)!;
    const tips: string[] = [];
    if (rev === input.mainHead) tips.push(HISTORY_MAIN_LINEAGE_ID);
    // Branches with 0 own commits sit visually at their own lane tip or share base — we render an explicit branch tip node for branches with 0 commits ONLY if they are open? Better: keep zero-commit branch tip on its own lane at baseRevision so every open branch has a clickable lane!
    rawNodes.push({
      id: nodeIdOf(HISTORY_MAIN_LINEAGE_ID, rev),
      revision: rev,
      lineageId: HISTORY_MAIN_LINEAGE_ID,
      laneIndex: 0,
      commit,
      sortRev: rev,
      sortTime: Date.parse(commit.committedAt) || 0,
      branchTips: tips,
      tags: versionsByMainRev.get(rev) ?? [],
      isForkPoint: forkPointsOnMain.has(rev),
    });
  }

  // Add branch nodes (commits strictly above baseRevision; if a branch has 0 commits yet, place a lightweight branch-tip node right above its baseRevision on its own lane so users can click/compare/open it!)
  const branchChains = new Map<string, RawNode[]>();
  for (const b of sortedBranches) {
    const lane = laneById.get(b.branchId)!;
    const own = ownCommitsOf(b);
    const chain: RawNode[] = [];
    if (own.length === 0) {
      const tipNode: RawNode = {
        id: nodeIdOf(b.branchId, b.baseRevision),
        revision: b.baseRevision,
        lineageId: b.branchId,
        laneIndex: lane.laneIndex,
        commit: {
          revision: b.baseRevision,
          lineageId: b.branchId,
          actorName: b.createdBy,
          actorKind: "human",
          committedAt: b.createdAt,
          summary: `Branched "${b.name}" from ${parentLaneOf(b) === HISTORY_MAIN_LINEAGE_ID ? "Main" : `"${laneById.get(parentLaneOf(b))?.label ?? parentLaneOf(b)}"`} Rev ${b.baseRevision} (no edits yet)`,
          commandType: "branch_create",
          elementCount: 0,
          changedIds: [],
          rebased: false,
          synthetic: true,
        },
        sortRev: b.baseRevision + 0.01 * lane.laneIndex,
        sortTime: Date.parse(b.createdAt) || 0,
        branchTips: [b.branchId],
        tags: [],
        isForkPoint: false,
      };
      chain.push(tipNode);
      rawNodes.push(tipNode);
    } else {
      own.forEach((c, i) => {
        const isTip = i === own.length - 1;
        const n: RawNode = {
          id: nodeIdOf(b.branchId, c.revision),
          revision: c.revision,
          lineageId: b.branchId,
          laneIndex: lane.laneIndex,
          commit: { ...c, lineageId: b.branchId },
          sortRev: c.revision + 0.001 * lane.laneIndex,
          sortTime: Date.parse(c.committedAt) || 0,
          branchTips: isTip ? [b.branchId] : [],
          tags: [],
          isForkPoint: false,
        };
        chain.push(n);
        rawNodes.push(n);
      });
    }
    branchChains.set(b.branchId, chain);
  }

  // Order rows newest-at-top (descending revision; tie-break by timestamp descending, then laneIndex descending so branches visually fan out above their fork point)
  rawNodes.sort((a, b) => {
    if (b.sortRev !== a.sortRev) return b.sortRev - a.sortRev;
    if (b.sortTime !== a.sortTime) return b.sortTime - a.sortTime;
    return b.laneIndex - a.laneIndex;
  });

  const nodes: HistoryGraphNode[] = rawNodes.map((n, rowIndex) => {
    const lane = laneById.get(n.lineageId)!;
    const isActiveHead = n.lineageId === activeLineageId && n.branchTips.includes(activeLineageId);
    // On a branch lane, only a landing from another branch is a merge (a rebase lands the branch's own records).
    const isMergeCommit = n.lineageId === HISTORY_MAIN_LINEAGE_ID
      ? n.commit.mergedFromBranchId !== undefined || n.commit.commandType === "merge_branch_part"
      : n.commit.mergedFromBranchId !== undefined && n.commit.mergedFromBranchId !== n.lineageId;
    return {
      id: n.id,
      revision: n.revision,
      lineageId: n.lineageId,
      laneIndex: lane.laneIndex,
      rowIndex,
      commit: n.commit,
      branchTips: n.branchTips,
      tags: n.tags,
      isForkPoint: n.isForkPoint,
      isActiveHead,
      ...(isMergeCommit ? { isMergeCommit: true } : {}),
    };
  });

  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  const edges: HistoryGraphEdge[] = [];
  /** The node on a parent branch's lane a child forked from: its newest node at or below the fork revision, else its first. */
  const forkNodeOnBranch = (parentId: string, revision: number): HistoryGraphNode | undefined => {
    const chain = branchChains.get(parentId) ?? [];
    const upTo = chain.filter((n) => n.revision <= revision);
    const picked = upTo.length > 0 ? upTo[upTo.length - 1] : chain[0];
    return picked ? nodeById.get(picked.id) : undefined;
  };

  // 1. Main commit chain edges (parent -> child)
  for (let i = 1; i < mainRevsAsc.length; i++) {
    const from = nodeById.get(nodeIdOf(HISTORY_MAIN_LINEAGE_ID, mainRevsAsc[i - 1]!));
    const to = nodeById.get(nodeIdOf(HISTORY_MAIN_LINEAGE_ID, mainRevsAsc[i]!));
    if (from && to) {
      edges.push({
        id: `${from.id}->${to.id}`,
        fromNodeId: from.id,
        toNodeId: to.id,
        fromLane: from.laneIndex,
        toLane: to.laneIndex,
        fromRow: from.rowIndex,
        toRow: to.rowIndex,
        kind: "commit",
        lineageId: HISTORY_MAIN_LINEAGE_ID,
        colorToken: laneColor(0),
      });
    }
  }

  // 2. Branch fork edge (main@baseRevision -> branch first node) + branch commit chain edges
  for (const b of sortedBranches) {
    const lane = laneById.get(b.branchId)!;
    const chain = branchChains.get(b.branchId) ?? [];
    if (chain.length === 0) continue;
    const parentLane = parentLaneOf(b);
    const baseNode = parentLane === HISTORY_MAIN_LINEAGE_ID ? nodeById.get(nodeIdOf(HISTORY_MAIN_LINEAGE_ID, b.baseRevision)) : forkNodeOnBranch(parentLane, b.baseRevision);
    const firstBranchNode = nodeById.get(chain[0]!.id);
    if (baseNode && firstBranchNode) {
      edges.push({
        id: `fork:${baseNode.id}->${firstBranchNode.id}`,
        fromNodeId: baseNode.id,
        toNodeId: firstBranchNode.id,
        fromLane: baseNode.laneIndex,
        toLane: firstBranchNode.laneIndex,
        fromRow: baseNode.rowIndex,
        toRow: firstBranchNode.rowIndex,
        kind: "fork",
        lineageId: b.branchId,
        colorToken: lane.colorToken,
      });
    }
    for (let i = 1; i < chain.length; i++) {
      const from = nodeById.get(chain[i - 1]!.id);
      const to = nodeById.get(chain[i]!.id);
      if (from && to) {
        edges.push({
          id: `${from.id}->${to.id}`,
          fromNodeId: from.id,
          toNodeId: to.id,
          fromLane: from.laneIndex,
          toLane: to.laneIndex,
          fromRow: from.rowIndex,
          toRow: to.rowIndex,
          kind: "commit",
          lineageId: b.branchId,
          colorToken: lane.colorToken,
        });
      }
    }
  }

  // 3b. Branch-to-branch merge edges (#1339): source commit -> the merge commit on the target branch's lane.
  for (const b of sortedBranches) {
    for (const raw of branchChains.get(b.branchId) ?? []) {
      const targetNode = nodeById.get(raw.id);
      const sourceBranchId = targetNode?.commit.mergedFromBranchId;
      if (!targetNode || !sourceBranchId || sourceBranchId === b.branchId) continue;
      const sourceLane = laneById.get(sourceBranchId);
      const sourceChain = branchChains.get(sourceBranchId);
      if (!sourceLane || !sourceChain || sourceChain.length === 0) continue;
      const at = targetNode.commit.mergedFromRevision;
      let sourceRaw = sourceChain[sourceChain.length - 1]!;
      if (at !== undefined) {
        const upTo = sourceChain.filter((n) => n.revision <= at);
        if (upTo.length > 0) sourceRaw = upTo[upTo.length - 1]!;
      }
      const sourceNode = nodeById.get(sourceRaw.id);
      if (!sourceNode) continue;
      edges.push({
        id: `merge:${sourceNode.id}->${targetNode.id}`,
        fromNodeId: sourceNode.id,
        toNodeId: targetNode.id,
        fromLane: sourceNode.laneIndex,
        toLane: targetNode.laneIndex,
        fromRow: sourceNode.rowIndex,
        toRow: targetNode.rowIndex,
        kind: "merge",
        lineageId: sourceBranchId,
        colorToken: sourceLane.colorToken,
      });
    }
  }

  // 3. Merge edges (branch commit -> Main merge commit) for both partial and full merges
  const mergedBranchesLinked = new Set<string>();
  for (const rev of mainRevsAsc) {
    const mainNode = nodeById.get(nodeIdOf(HISTORY_MAIN_LINEAGE_ID, rev));
    if (!mainNode) continue;
    const sourceBranchId = mainNode.commit.mergedFromBranchId;
    if (!sourceBranchId) continue;
    const lane = laneById.get(sourceBranchId);
    const chain = branchChains.get(sourceBranchId);
    if (!lane || !chain || chain.length === 0) continue;
    const mergeTime = Date.parse(mainNode.commit.committedAt) || 0;
    // Choose the newest branch commit at or before the merge commit's timestamp; fall back to the branch tip.
    let sourceRaw = chain[chain.length - 1]!;
    if (mergeTime > 0) {
      for (let i = chain.length - 1; i >= 0; i--) {
        const candidate = chain[i]!;
        if (candidate.sortTime > 0 && candidate.sortTime <= mergeTime) {
          sourceRaw = candidate;
          break;
        }
      }
    }
    const sourceNode = nodeById.get(sourceRaw.id);
    if (!sourceNode) continue;
    mergedBranchesLinked.add(sourceBranchId);
    edges.push({
      id: `merge:${sourceNode.id}->${mainNode.id}`,
      fromNodeId: sourceNode.id,
      toNodeId: mainNode.id,
      fromLane: sourceNode.laneIndex,
      toLane: mainNode.laneIndex,
      fromRow: sourceNode.rowIndex,
      toRow: mainNode.rowIndex,
      kind: "merge",
      lineageId: sourceBranchId,
      colorToken: lane.colorToken,
    });
  }

  // Fallback for already-merged branches whose merge commit predated the fetched history window:
  // connect the branch tip to the earliest Main node strictly above its baseRevision so merged lanes still visually close back into Main.
  for (const b of sortedBranches) {
    if (b.state !== "merged" || mergedBranchesLinked.has(b.branchId)) continue;
    const lane = laneById.get(b.branchId);
    const chain = branchChains.get(b.branchId);
    if (!lane || !chain || chain.length === 0) continue;
    const tipNode = nodeById.get(chain[chain.length - 1]!.id);
    if (!tipNode) continue;
    const targetRev = mainRevsAsc.find((r) => r > b.baseRevision);
    const targetNode = targetRev !== undefined ? nodeById.get(nodeIdOf(HISTORY_MAIN_LINEAGE_ID, targetRev)) : undefined;
    if (!targetNode) continue;
    edges.push({
      id: `merge:${tipNode.id}->${targetNode.id}`,
      fromNodeId: tipNode.id,
      toNodeId: targetNode.id,
      fromLane: tipNode.laneIndex,
      toLane: targetNode.laneIndex,
      fromRow: tipNode.rowIndex,
      toRow: targetNode.rowIndex,
      kind: "merge",
      lineageId: b.branchId,
      colorToken: lane.colorToken,
    });
  }

  return {
    lanes,
    nodes,
    edges,
    mainHead: input.mainHead,
    totalCommits: nodes.filter((n) => !n.commit.synthetic).length,
  };
}

export type HistoryDisplayRow =
  | {
      readonly kind: "node";
      readonly id: string;
      readonly rowIndex: number;
      readonly node: HistoryGraphNode;
    }
  | {
      readonly kind: "group";
      readonly id: string;
      readonly rowIndex: number;
      readonly lineageId: string;
      readonly laneIndex: number;
      readonly actorName: string;
      readonly actorKind: "human" | "agent" | "system";
      readonly commandType: string;
      readonly summary: string;
      readonly count: number;
      readonly fromRevision: number;
      readonly toRevision: number;
      readonly committedAt: string;
      readonly elementCount: number;
      readonly nodes: readonly HistoryGraphNode[];
    };

export interface CollapsedHistoryLayout {
  readonly rows: readonly HistoryDisplayRow[];
  /** Maps every original node id to its visible display row index (node row or enclosing group row). */
  readonly rowIndexByNodeId: ReadonlyMap<string, number>;
}

/**
 * Collapses consecutive repetitive single-command micro-commits on the same
 * lane and by the same actor (e.g. 8 back-to-back `delete_drawing_item` rows)
 * into expandable groups while preserving branch tips, tags, fork points,
 * merge endpoints, and synthetic anchors as standalone rows.
 */
export function collapseHistoryRows(
  nodes: readonly HistoryGraphNode[],
  edges: readonly HistoryGraphEdge[],
  options?: {
    readonly minRunLength?: number;
    readonly expandedGroupIds?: ReadonlySet<string>;
  },
): CollapsedHistoryLayout {
  const minRun = Math.max(2, options?.minRunLength ?? 3);
  const expanded = options?.expandedGroupIds;
  const pinnedNodeIds = new Set<string>();
  for (const e of edges) {
    if (e.kind === "fork" || e.kind === "merge") {
      pinnedNodeIds.add(e.fromNodeId);
      pinnedNodeIds.add(e.toNodeId);
    }
  }
  const isCollapsible = (n: HistoryGraphNode): boolean =>
    !n.commit.synthetic &&
    !n.isForkPoint &&
    !n.isActiveHead &&
    !n.isMergeCommit &&
    n.branchTips.length === 0 &&
    n.tags.length === 0 &&
    !pinnedNodeIds.has(n.id);

  const runKey = (n: HistoryGraphNode): string => `${n.lineageId}|${n.commit.actorName}|${n.commit.commandType}`;

  const rows: HistoryDisplayRow[] = [];
  const rowIndexByNodeId = new Map<string, number>();

  let i = 0;
  while (i < nodes.length) {
    const start = nodes[i]!;
    if (!isCollapsible(start)) {
      const rowIndex = rows.length;
      rows.push({ kind: "node", id: start.id, rowIndex, node: start });
      rowIndexByNodeId.set(start.id, rowIndex);
      i += 1;
      continue;
    }
    const key = runKey(start);
    let j = i + 1;
    while (j < nodes.length && isCollapsible(nodes[j]!) && runKey(nodes[j]!) === key) {
      j += 1;
    }
    const slice = nodes.slice(i, j);
    const groupId = `group:${start.lineageId}:${slice[slice.length - 1]!.revision}-${start.revision}`;
    if (slice.length < minRun || expanded?.has(groupId)) {
      for (const node of slice) {
        const rowIndex = rows.length;
        rows.push({ kind: "node", id: node.id, rowIndex, node });
        rowIndexByNodeId.set(node.id, rowIndex);
      }
    } else {
      const rowIndex = rows.length;
      const readableCmd = start.commit.commandType.replaceAll("_", " ");
      const title = `${readableCmd.charAt(0).toUpperCase()}${readableCmd.slice(1)}`;
      const totalElements = slice.reduce((acc, n) => acc + n.commit.elementCount, 0);
      const fromRevision = Math.min(...slice.map((n) => n.revision));
      const toRevision = Math.max(...slice.map((n) => n.revision));
      rows.push({
        kind: "group",
        id: groupId,
        rowIndex,
        lineageId: start.lineageId,
        laneIndex: start.laneIndex,
        actorName: start.commit.actorName,
        actorKind: start.commit.actorKind,
        commandType: start.commit.commandType,
        summary: `${title} ×${slice.length}`,
        count: slice.length,
        fromRevision,
        toRevision,
        committedAt: start.commit.committedAt,
        elementCount: totalElements,
        nodes: slice,
      });
      for (const node of slice) {
        rowIndexByNodeId.set(node.id, rowIndex);
      }
    }
    i = j;
  }

  return { rows, rowIndexByNodeId };
}
