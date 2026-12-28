// SPDX-License-Identifier: Apache-2.0
import { distance, isPlumbRiserSegment, linkAt, pointSegmentDistanceMm, runEndIsOpen, type BimElement, type ModelState, type RunFitting, type RunSegment } from "@permitzip/bim-kernel";
import { feet, type RuleDef } from "@permitzip/bim-lint";

const RULE = "water-straight-drop";
const EPS_MM = 0.01;

// Follow a single pipe away from a fitting, in either drawing direction.
// An intermediate branch or accessory makes this more than a simple drop.
function leg(model: ModelState, fitting: RunFitting, from?: string) {
  const port = fitting.ports.find(p => p.link && p.link.elementId !== from);
  const ref = port?.link;
  if (!port || !ref || (ref.port !== "start" && ref.port !== "end")) return;
  const pipe = model.elements[ref.elementId];
  if (pipe?.kind !== "run_segment" || pipe.domain !== "pipe" || pipe.systemId !== fitting.systemId || pipe.branches.length) return;
  const back = linkAt(pipe, ref.port);
  if (back?.elementId !== fitting.id || back.port !== port.id) return;
  const far = ref.port === "start" ? "end" : "start";
  return { pipe, near: pipe[ref.port], point: pipe[far], far, next: pipe.links[far] };
}

function offset(model: ModelState, main: RunSegment, tee: BimElement) {
  if (tee.kind !== "run_fitting" || tee.fittingType !== "tee" || tee.domain !== "pipe" || tee.host?.face !== "bottom" || tee.ports.length !== 1) return;
  if (tee.host.segmentId !== main.id || main.systemId !== tee.systemId) return;
  const drop = leg(model, tee);
  // Heights are relative to each run's own level. Compare the two ends of the same pipe.
  if (!drop?.next || !isPlumbRiserSegment(drop.pipe) || drop.point.z >= drop.near.z) return;
  const bend = model.elements[drop.next.elementId];
  if (bend?.kind !== "run_fitting" || bend.fittingType !== "elbow" || bend.systemId !== tee.systemId || bend.ports.length !== 2) return;
  const inlet = linkAt(bend, drop.next.port);
  if (inlet?.elementId !== drop.pipe.id || inlet.port !== drop.far) return;
  const tail = leg(model, bend, drop.pipe.id);
  if (!tail || Math.abs(tail.point.z - tail.near.z) > EPS_MM ||
      !runEndIsOpen(model.elements, { elementId: tail.pipe.id, port: tail.far })) return;
  if (pointSegmentDistanceMm(tail.point, main.start, main.end) > EPS_MM ||
      distance(tail.point, main.start) <= EPS_MM || distance(tail.point, main.end) <= EPS_MM) return;
  return { drop: drop.pipe, bend, tail: tail.pipe };
}

export const waterStraightDrop: RuleDef = {
  id: RULE, version: 1, severity: "info", pack: "systems",
  title: "An open domestic water drop turns under its own main",
  scope: "system",
  partialModelReadIssue(_model, scope) {
    const missing = ["level", "mep_system", "run_segment", "run_fitting", "load_point"].filter(kind => !scope.holdsAll(kind));
    return missing.length ? `To run ${RULE}, include ${missing.join(", ")} in reads.kinds or set reads.all to true.` : null;
  },
  run(ctx, system) {
    if (system.kind !== "mep_system" || (system.systemKind !== "domestic_cold_water" && system.systemKind !== "domestic_hot_water")) return;
    for (const id of ctx.systemMembers(system.id)) {
      const main = ctx.model.elements[id];
      if (main?.kind !== "run_segment" || main.domain !== "pipe" || Math.abs(main.start.z - main.end.z) > EPS_MM) continue;
      // Follow the main's own takeoffs once. A detached tee can still name its old host.
      for (const branchId of main.branches) {
        const tee = ctx.model.elements[branchId];
        if (!tee) continue;
        const candidate = offset(ctx.model, main, tee);
        if (!candidate) continue;
        const { drop, bend, tail } = candidate;
        const { x, y, z } = bend.position;
        ctx.emit({
          rule: RULE, severity: "info", elementIds: [tee.id, bend.id, drop.id, tail.id, main.id],
          dependencyIds: [system.id],
          at: { level: ctx.levelNameOf(bend), x_ft: feet(x), y_ft: feet(y), z_ft: feet(z) },
          message: "The open end lies below this main. A straight drop could save one elbow. Check the inlet, tee spacing, supports and clearance before moving the tee.",
        });
      }
    }
  },
};
