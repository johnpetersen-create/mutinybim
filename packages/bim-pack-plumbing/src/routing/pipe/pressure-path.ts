// SPDX-License-Identifier: Apache-2.0
import { pipeNodeId, pipePositionOn, runHeightMm, type ModelState, type PipeWalk, type RunGraphNode, type RunSegment } from "@permitzip/bim-kernel";

/** Common source datum and branch stations for water sizing and pressure checks. */
export function pipeRootElevationMm(elements: ModelState["elements"], walk: PipeWalk): number {
  const el = elements[pipeNodeId(walk.root)];
  if (el?.kind === "run_segment") return runHeightMm(elements, el.levelId, el.start.z);
  if (el?.kind === "run_fitting") return runHeightMm(elements, el.levelId, el.position.z);
  const first = walk.children.get(walk.root)?.[0];
  const firstEl = first ? elements[pipeNodeId(first)] : undefined;
  if (firstEl?.kind === "run_segment") {
    const link = pipeNodeId(walk.root);
    const localZ = firstEl.links.start?.elementId === link ? firstEl.start.z : firstEl.end.z;
    return runHeightMm(elements, firstEl.levelId, localZ);
  }
  if (firstEl?.kind === "run_fitting") return runHeightMm(elements, firstEl.levelId, firstEl.position.z);
  if (el?.kind === "part") return runHeightMm(elements, el.levelId, el.offsetMm);
  return 0;
}

export function pipeStationMm(elements: ModelState["elements"], seg: RunSegment, n: RunGraphNode | null, total: number): number {
  if (n === null) return 0;
  const el = elements[pipeNodeId(n)];
  if (el?.kind === "load_point" && el.host?.elementId === seg.id) {
    return el.host.port === "end" ? total : 0;
  }
  return pipePositionOn(elements, seg, n, total);
}
