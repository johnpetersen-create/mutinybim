// SPDX-License-Identifier: Apache-2.0
import { recessProblems, wallCutsOf } from "@permitzip/bim-kernel";
import { feet } from "../format";
import type { RuleDef } from "../registry";

export const WALL_RECESS_FIT = "wall-recess-fit";

const HINT = {
  not_cut: "change the recess or the wall so it fits, or remove the recess; nothing was changed",
  cut_off: "move or shorten the recess, or make the wall longer or taller; nothing was changed",
  recess: "move or resize a recess to keep both clear on this face",
  opening: "move the recess or the opening so they are clear of each other; nothing was changed",
  wall: "move the recess or the other wall so they are clear of each other; nothing was changed",
} as const;

/**
 * Recesses that aren't there as stored: not cut, cut off by the wall's edge, over another recess on the same face, under a
 * door or window, or where another wall stops. An edit that causes one says so once; this keeps saying it, also for what a merge or an import left.
 */
export const wallRecessFitRule: RuleDef = {
  id: WALL_RECESS_FIT, title: "A wall recess that isn't cut, is cut off, or is in the way of an opening, a wall or another recess", version: 1,
  pack: "coordination", severity: "warning", scope: "element", kinds: ["wall"], reads: ["element_type"],
  run(ctx, wall) {
    if (wall.kind !== "wall" || !wall.cuts) return;
    const { recesses } = wallCutsOf(ctx.model.elements, wall);
    const length = Math.hypot(wall.end.x - wall.start.x, wall.end.y - wall.start.y) || 1;
    const level = ctx.levelNameOf(wall);
    for (const { cutId, problem, words, otherId, otherCutId } of recessProblems(ctx.model.elements, wall)) {
      const cut = recesses.find((r) => r.id === cutId);
      const s = cut ? (cut.a + cut.b) / 2 : length / 2;
      const z = cut ? cut.footMm + (cut.lo + cut.hi) / 2 : 0;
      ctx.emit({
        rule: WALL_RECESS_FIT, severity: "warning", elementIds: otherId ? [wall.id, otherId] : [wall.id],
        subject: [wall.id, cutId ?? "?", problem, ...(otherId ? [otherId] : []), ...(otherCutId ? [otherCutId] : [])].join("/"),
        at: { level, x_ft: feet(wall.start.x + ((wall.end.x - wall.start.x) * s) / length, 5), y_ft: feet(wall.start.y + ((wall.end.y - wall.start.y) * s) / length, 5), z_ft: feet((ctx.elevationOfLevel(level) ?? 0) + z, 5) },
        message: `${cutId === null ? "A cut" : `Recess ${cutId}`} in ${ctx.name(wall.id)} ${words}.`,
        fix: { tool: "bim_run_script", hint: HINT[problem] },
      });
    }
  },
};
