// SPDX-License-Identifier: Apache-2.0
import {
  branchAcceptsEdits,
  compareCoordinationBaseline,
  MAIN_LINE_ID,
  type BimElement,
  type BranchRef,
  type CoordinationDependency,
  type CoordinationDifference,
} from "@permitzip/bim-kernel";

export type ReadCoordinationElements = (
  branchId: string,
  ids: readonly string[],
) => Promise<Readonly<Record<string, BimElement | null>>>;

/**
 * The stored stale flag is a commit-time hint shared by every reader. Rebuild
 * it from this reader's sources. Never publish the result back to the board.
 */
export async function verifyDependencies(
  dependencies: readonly CoordinationDependency[],
  readable: ReadonlySet<string>,
  branches: readonly BranchRef[],
  read: ReadCoordinationElements,
): Promise<readonly CoordinationDependency[]> {
  const sources = [
    { branchId: MAIN_LINE_ID, name: "Main" },
    ...branches.filter(b => branchAcceptsEdits(b.state)),
  ].filter(b => readable.has(b.branchId));
  const differences = new Map<string, CoordinationDifference[]>();
  const unchecked = new Set<string>();
  const checked = new Set<string>();
  const pending = dependencies.filter(d => d.status !== "resolved");

  // One batch of distinct watched ids per source, even when many agents use the same element.
  for (const source of sources) {
    const watching = pending.filter(d => d.branchId !== source.branchId &&
      (!d.target.sourceBranchId || d.target.sourceBranchId === source.branchId));
    if (!watching.length) continue;
    const ids = [...new Set(watching.map(d => d.target.elementId))];
    let elements: Awaited<ReturnType<ReadCoordinationElements>>;
    try {
      elements = await read(source.branchId, ids);
    } catch {
      for (const d of watching) unchecked.add(d.id);
      continue;
    }
    for (const d of watching) {
      const element = elements[d.target.elementId];
      if (!d.baseline || element === undefined) {
        unchecked.add(d.id);
        continue;
      }
      checked.add(d.id);
      const changes = compareCoordinationBaseline(d.baseline, element ?? undefined, d.target.fields);
      if (!changes.length) continue;
      const list = differences.get(d.id) ?? [];
      list.push({ sourceBranchId: source.branchId, sourceBranchName: source.name, changes });
      differences.set(d.id, list);
    }
  }
  return dependencies.map(d => {
    if (d.status === "resolved") return d;
    const changed = differences.get(d.id);
    const incomplete = unchecked.has(d.id) || !d.baseline || (d.target.sourceBranchId && !checked.has(d.id));
    return {
      ...d,
      status: changed ? "stale" : "active",
      ...(changed ? { differences: changed } : {}),
      ...(incomplete ? { unchecked: true } : {}),
    };
  });
}
