import { lengthText, takeoffPairs, unitSystemOf, type RunSegment } from "@permitzip/bim-kernel";
import { clip, feet, type RuleDef } from "@permitzip/bim-lint";

/**
 * #1247: the kernel accepts takeoffs that leave opposite faces of a duct at
 * the same station, since their fittings never touch. On a level main that
 * is an opposed (bullhead-like) takeoff, which the SMACNA HVAC Duct
 * Construction Standards discourage where it can be avoided. Staggering
 * alone does not establish airflow balance or noise performance. This is
 * advice, not a refusal. Risers are left alone: branches leaving a shaft
 * riser on opposite faces at one ceiling height are the usual layout.
 *
 *   duct-opposed-takeoffs  two branches leave opposite faces of a level duct closer than the tap spacing
 *
 * Select: the two takeoffs. Fix: move one branch along the main by the spacing.
 */

export const DUCT_OPPOSED_TAKEOFFS_RULE_ID = "duct-opposed-takeoffs";

const isLevel = (seg: RunSegment): boolean => Math.abs(seg.end.z - seg.start.z) < 1 && Math.hypot(seg.end.x - seg.start.x, seg.end.y - seg.start.y) >= 1;

export const opposedTakeoffRules: readonly RuleDef[] = [
  {
    id: DUCT_OPPOSED_TAKEOFFS_RULE_ID,
    version: 1,
    pack: "systems",
    severity: "warning",
    title: "Two branches leave opposite faces of a level duct close together (an opposed takeoff)",
    scope: "element",
    kinds: ["run_segment"],
    run: (ctx, el) => {
      if (el.kind !== "run_segment" || el.domain !== "duct" || el.branches.length < 2 || !isLevel(el)) return;
      const spacing = ctx.model.settings.minTapSpacingMm;
      const units = unitSystemOf(ctx.model.settings);
      for (const pair of takeoffPairs(ctx.model.elements, el, spacing)) {
        if (pair.relation !== "opposite" || pair.gapMm >= spacing) continue;
        const a = ctx.model.elements[pair.a];
        const at = a?.kind === "run_fitting" ? a.position : el.start;
        ctx.emit({
          rule: DUCT_OPPOSED_TAKEOFFS_RULE_ID,
          severity: "warning",
          elementIds: [pair.a, pair.b],
          at: { level: ctx.levelNameOf(el), x_ft: feet(at.x), y_ft: feet(at.y), z_ft: feet(at.z) },
          message: clip(`Opposed takeoffs ${lengthText(pair.gapMm, units)} apart on ${ctx.name(el.id)}. Check airflow balance or stagger them by ${lengthText(spacing, units, { round: "up" })}`),
          fix: { tool: "bim_run_script", hint: clip(`move one branch at least ${lengthText(spacing, units, { round: "up" })} along the main from the other`, 120) },
        });
      }
    },
  },
];
