import { areaRingsProblem, inspectPlanRings, slabTopAt } from "@permitzip/bim-kernel";
import { clip, feet } from "../format";
import type { RuleDef } from "../registry";

/**
 * Stored slabs whose openings the writers would now refuse (#81).
 *
 * `create_element`, `set_element_placement` and the IFC import check a slab's
 * holes with `areaRingsProblem` before they save them, so a hole outside the
 * outline, a duplicate, an overlap or a ring that crosses itself cannot be
 * drawn today. A record saved before that check, or one that arrived another
 * way, keeps whatever it held: readers leave old records unchanged, and
 * `measuredPlanRings` gives such a slab no measured area. Nothing said so.
 *
 * This rule runs the same function over the stored geometry and reports the
 * first problem it names (it names the hole by its number). It reads only; it
 * never clips, repairs or removes an opening, and it does not change what a
 * quantity or a clash reads from the slab. Data that is not a list of corner
 * points is reported rather than thrown on, since this reads stored records
 * of any age.
 */
export const SLAB_OPENING_INVALID = "slab-opening-invalid";

export const slabOpeningRules: readonly RuleDef[] = [
  {
    id: SLAB_OPENING_INVALID,
    version: 1,
    pack: "placement",
    constructability: "opening conflict",
    severity: "warning",
    title: "A slab opening outside the slab, duplicated, overlapping another or crossing itself",
    scope: "element",
    kinds: ["slab"],
    run(ctx, el) {
      if (el.kind !== "slab") return;
      // The placement's holes are the slab's openings (the flat `outline` has none). Absent or empty: nothing to check.
      const stored: unknown = el.placement?.kind === "area" ? el.placement.holes : undefined;
      if (stored === undefined || (Array.isArray(stored) && stored.length === 0)) return;
      const rings = inspectPlanRings(el);
      const problem = rings ? rings.problem ?? areaRingsProblem(rings.outline, rings.holes)
        : "outline isn't a list of corner points, so its openings can't be checked";
      if (problem === null) return;
      // The geometry validator numbers holes from one. A damaged list can be
      // missing entries, so never index its filtered rings by the original number.
      const first = !rings?.problem && /^holes? (\d+)/.exec(problem)?.[1];
      const near = first ? rings?.holes[Number(first) - 1]?.[0] : undefined;
      const where = near ?? rings?.outline[0] ?? { x: 0, y: 0 };
      const level = ctx.levelNameOf(el);
      const top = rings && rings.outline === el.outline ? slabTopAt(el, where) : 0;
      ctx.emit({
        rule: SLAB_OPENING_INVALID,
        severity: "warning",
        elementIds: [el.id],
        at: { level, x_ft: feet(where.x, 5), y_ft: feet(where.y, 5), z_ft: feet((ctx.elevationOfLevel(level) ?? 0) + top, 5) },
        message: clip(`${ctx.name(el.id)}'s ${problem}`),
        fix: { tool: "bim_run_script", hint: "move the opening inside the slab, merge or remove a duplicate or overlapping one, or give the slab a new outline with its openings; nothing was changed" },
      });
    },
  },
];
