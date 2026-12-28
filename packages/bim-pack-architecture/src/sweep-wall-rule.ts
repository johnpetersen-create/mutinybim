// SPDX-License-Identifier: Apache-2.0
import { recordsOfKinds, unitSystemOf, fineLengthText, type BimElement } from "@permitzip/bim-kernel";
import { feet, type RuleDef } from "@permitzip/bim-lint";
import { asSweep, sweepPath } from "./sweep";
import { SWEEP_WALL_BINDING_KEY, sweepWallBindingOf, sweepWallFrame } from "./sweep-wall";

export const SWEEP_WALL_RULE = "architecture.sweep_wall_alignment";
const TOLERANCE_MM = 1;

function hasBinding(el: BimElement): boolean {
  return "values" in el && (el.values as Readonly<Record<string, unknown>> | undefined)?.[SWEEP_WALL_BINDING_KEY] !== undefined;
}

/** Check only sweeps explicitly made along a wall. Free paths have no wall to compare. */
export const sweepWallRule: RuleDef = {
  id: SWEEP_WALL_RULE, version: 1, title: "Trim no longer follows its wall",
  severity: "warning", pack: "architecture", scope: "element", kinds: ["architecture.sweep"],
  reads: ["wall", "level"],
  dependencyIds: (_, el) => {
    const binding = sweepWallBindingOf(el);
    return binding ? [binding.wallId] : [];
  },
  partialModelReadIssue(model, scope) {
    for (const el of recordsOfKinds(model.elements, ["architecture.sweep"])) {
      const binding = sweepWallBindingOf(el);
      if (binding && !model.elements[binding.wallId] && !scope.holdsAll("wall")) {
        return `To check trim ${el.id}, include wall "${binding.wallId}" in reads.ids or add wall to reads.kinds.`;
      }
      if (binding && !scope.holdsAll("level")) return "To check wall trim, include levels in reads.levels.";
    }
    return null;
  },
  notChecked: {
    skips: (_, el) => hasBinding(el) && (!sweepWallBindingOf(el) || !asSweep(el)),
    words: n => `${n} trim ${n === 1 ? "has" : "records have"} an unreadable wall reference or sweep. Recreate it with building.sweepAlongWall.`,
  },
  run(ctx, el) {
    const sweep = asSweep(el);
    const binding = sweepWallBindingOf(el);
    if (!sweep || !binding) return;
    const frame = sweepWallFrame(ctx.model.elements, binding);
    let problem: string | null = null;
    if (frame.status !== "ready") problem = `Its wall placement cannot be checked. ${frame.reason}`;
    else {
      const path = sweepPath(sweep);
      const near = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y) <= TOLERANCE_MM;
      const [a, b] = frame.points;
      const [first, last] = path;
      // Section x is measured to the left of travel. Reversing the path alone
      // puts an unchanged profile on the opposite side of the wall face.
      const matches = path.length === 2 && first && last && near(first, a) && near(last, b);
      if (sweep.levelId !== frame.levelId || !matches || !Number.isFinite(sweep.baseOffsetMm ?? 0) || Math.abs((sweep.baseOffsetMm ?? 0) - frame.baseMm) > TOLERANCE_MM) {
        problem = "Its path or height no longer matches the wall face.";
      }
    }
    if (!problem) return;
    const length = fineLengthText(TOLERANCE_MM, unitSystemOf(ctx.model));
    ctx.emit({
      rule: SWEEP_WALL_RULE, severity: "warning", elementIds: [el.id], dependencyIds: [binding.wallId],
      message: `Trim ${el.id} refers to wall ${binding.wallId}. ${problem} Recreate the trim with building.sweepAlongWall. Placement tolerance ${length}.`,
      at: { level: ctx.levelNameOf(el), x_ft: feet((sweep.start.x + sweep.end.x) / 2), y_ft: feet((sweep.start.y + sweep.end.y) / 2), z_ft: feet(sweep.baseOffsetMm ?? 0) },
    });
  },
};
