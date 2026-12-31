// SPDX-License-Identifier: Apache-2.0
import {
  elementsOfKind, isAnalyticalStandIn, lengthText, levelElevationOf, segmentAxisLengthMm, unitSystemOf,
  type BimElement, type PartInstance, type RunSegment,
} from "@permitzip/bim-kernel";
import { nearPlumb } from "../../index-state";
import { clip, feet } from "../format";
import type { RuleContext, RuleDef } from "../registry";

/**
 * A horizontal (non-vertical) duct, pipe or conduit run longer than its
 * support spacing threshold that has no declared support (`part.supportedRunId === run.id`,
 * set with `routes.setSupport` / read with `routes.supportedRun`).
 *
 * Vertical risers use floor-penetration clamps rather than horizontal hangers
 * and are skipped. Planned/unplaced support stubs and supports in a phase that
 * does not coexist with the run do not count.
 */

export const UNSUPPORTED_RUN_RULE = "unsupported-run";

/** Default maximum horizontal span before a run needs a declared support (10 ft). */
export const DEFAULT_MAX_UNSUPPORTED_SPAN_MM = 3048;
/** Rounding allowance so a run drawn at exactly the limit does not falsely fire. */
const SPAN_EPS_MM = 0.5;

const SUPPORTS_CACHE_KEY = "unsupported-run:supports";

function isHorizontalRun(el: RunSegment): boolean {
  if (isAnalyticalStandIn(el)) return false;
  return !nearPlumb({ x: el.end.x - el.start.x, y: el.end.y - el.start.y, z: el.end.z - el.start.z });
}

function thresholdMmOf(ctx: RuleContext, el: RunSegment): number {
  const custom = el.values?.support_spacing_mm ?? el.values?.max_unsupported_span_mm;
  if (typeof custom === "number" && Number.isFinite(custom) && custom > 0) return custom;
  const param = ctx.params.max_unsupported_span_mm;
  return typeof param === "number" && Number.isFinite(param) && param > 0 ? param : DEFAULT_MAX_UNSUPPORTED_SPAN_MM;
}

function supportsByRun(ctx: RuleContext): ReadonlyMap<string, readonly PartInstance[]> {
  return ctx.once(SUPPORTS_CACHE_KEY, () => {
    const map = new Map<string, PartInstance[]>();
    for (const part of elementsOfKind(ctx.model.elements, "part")) {
      if (part.planned !== undefined || !part.supportedRunId || isAnalyticalStandIn(part)) continue;
      const list = map.get(part.supportedRunId);
      if (list) list.push(part);
      else map.set(part.supportedRunId, [part]);
    }
    return map;
  });
}

function midpoint(ctx: RuleContext, el: RunSegment) {
  const levelZ = levelElevationOf(ctx.model.elements, el.levelId);
  return {
    level: ctx.levelNameOf(el),
    x_ft: feet((el.start.x + el.end.x) / 2),
    y_ft: feet((el.start.y + el.end.y) / 2),
    z_ft: feet((el.start.z + el.end.z) / 2 + levelZ),
  };
}

export const unsupportedRunRule: RuleDef = {
  id: UNSUPPORTED_RUN_RULE,
  version: 1,
  pack: "constructability",
  constructability: "unsupported",
  severity: "warning",
  title: "A horizontal run longer than its support spacing with no declared support",
  scope: "element",
  kinds: ["run_segment"],
  reads: ["part", "organization"],
  params: {
    max_unsupported_span_mm: {
      type: "number",
      default: DEFAULT_MAX_UNSUPPORTED_SPAN_MM,
      unit: "mm",
      min: 300,
      max: 30480,
      description: "Horizontal runs longer than this span (default 3048 mm / 10 ft) with no declared support (routes.setSupport / supportedRunId) are reported.",
    },
  },
  available: (ctx) => {
    for (const el of elementsOfKind(ctx.model.elements, "run_segment")) {
      if (isHorizontalRun(el)) return null;
    }
    return "No horizontal duct, pipe or conduit runs in this model to check for supports";
  },
  run(ctx: RuleContext, el: BimElement): void {
    if (el.kind !== "run_segment" || !isHorizontalRun(el)) return;
    const thresholdMm = thresholdMmOf(ctx, el);
    const lengthMm = segmentAxisLengthMm(el);
    if (!(lengthMm > thresholdMm + SPAN_EPS_MM)) return;
    const supports = supportsByRun(ctx).get(el.id);
    if (supports?.some((part) => ctx.coexists(el.id, part.id))) return;
    const units = unitSystemOf(ctx.model);
    ctx.emit({
      rule: UNSUPPORTED_RUN_RULE,
      severity: "warning",
      elementIds: [el.id],
      at: midpoint(ctx, el),
      message: clip(`${ctx.name(el.id)} is ${lengthText(lengthMm, units)} long (over ${lengthText(thresholdMm, units)}) with no declared support`),
      fix: { tool: "bim_run_script", hint: "place a hanger or saddle and assign it to this run with routes.setSupport(ctx, supportId, segmentId)" },
    });
  },
};
