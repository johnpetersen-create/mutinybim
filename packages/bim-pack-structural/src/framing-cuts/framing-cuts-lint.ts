// SPDX-License-Identifier: Apache-2.0
import { unitSystemOf, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import type { RuleContext, RuleDef } from "@permitzip/bim-pack/runtime";
import { cutBoxesOf, framingCutsOf, isWoodFramingSet, type CutBox, type FramingCutsRead } from "./framing-cuts";

/**
 * Pipes, ducts and conduits through wood framing members, against the 2021
 * IRC's cutting, boring and notching limits. The shared `clash-hard` still
 * says that a run and a framing set meet, since no hole is drawn in the
 * framing; these say which members, how much of each, whether the code
 * allows it, and what the trade or the engineer can do. A cut within the
 * limits is not reported: read it with `structural.framingCuts`.
 */
export const FRAMING_CUTS_LIMIT_RULE_ID = "struct.framing_cut_limits";
export const FRAMING_CUTS_REVIEW_RULE_ID = "struct.framing_cut_review";
const FT = 304.8;

function corners(b: CutBox) {
  return [0, 1].flatMap((i) => [0, 1].flatMap((j) => [0, 1].map((k) => ({
    x: b.corner.x + b.l.x * b.length * i + b.d.x * b.depth * j + b.t.x * b.thickness * k,
    y: b.corner.y + b.l.y * b.length * i + b.d.y * b.depth * j + b.t.y * b.thickness * k,
    z: b.corner.z + b.l.z * b.length * i + b.d.z * b.depth * j + b.t.z * b.thickness * k,
  }))));
}

function readNear(ctx: RuleContext, el: BimElement): FramingCutsRead | null {
  const points = cutBoxesOf(ctx.model.elements, el).boxes.flatMap(corners);
  if (points.length === 0) return null;
  const of = (k: "x" | "y" | "z", f: (...v: number[]) => number) => points.reduce((a, p) => f(a, p[k]), points[0]?.[k] ?? 0);
  const box = { min: { x: of("x", Math.min), y: of("y", Math.min), z: of("z", Math.min) }, max: { x: of("x", Math.max), y: of("y", Math.max), z: of("z", Math.max) } };
  const ids = new Set(ctx.obstaclesNear(box).flatMap((b) => (b.elementId ? [b.elementId] : [])));
  const runs = [...ids].sort().flatMap((id) => { const e = ctx.model.elements[id]; return e?.kind === "run_segment" ? [e] : []; });
  return runs.length ? framingCutsOf(ctx.model.elements, el, unitSystemOf(ctx.model), runs) : null;
}

const run = (rule: string, severity: "error" | "warning") => (ctx: RuleContext, el: BimElement): void => {
  if (!isWoodFramingSet(el)) return;
  const read = ctx.once(`struct.framing_cuts:${el.id}`, () => readNear(ctx, el));
  const levelId = el.kind === "component" && el.placement?.kind === "point" ? el.placement.levelId : "";
  for (const g of read?.groups ?? []) {
    const bad = g.cuts.filter((c) => c.status === "over");
    const ask = g.cuts.filter((c) => c.status === "review" || (c.status !== "over" && c.shieldPlate));
    const mine = severity === "error" ? bad : ask;
    const [first] = mine;
    if (!first) continue;
    const what = `${first.role.replace(/_/g, " ")} ${first.member.split(":")[0]} (${first.size})${mine.length > 1 ? ` and ${mine.length - 1} more` : ""}`;
    const why = first.status === "over" || first.status === "review" ? `${first.why}${first.clause ? ` (IRC ${first.clause})` : ""}` : "under 1-1/4 in from its edge (IRC P2603.2.1): steel shield plate, unless cast iron or galvanized";
    ctx.emit({
      rule, severity, elementIds: [el.id, g.runId], subject: `${g.runId}|${severity}`, at: { level: levelId, x_ft: first.at.x / FT, y_ft: first.at.y / FT, z_ft: first.at.z / FT },
      message: `${ctx.name(g.runId)} through ${what}: ${why}`.slice(0, 160),
      fix: { tool: "bim_run_script", hint: (g.options[0] ? `${g.options[0].text}. Nothing is moved or cut` : "read it with structural.framingCuts").slice(0, 120) },
    });
  }
};
const dependencyIds = (model: ModelState, el: BimElement): readonly string[] => { const d = isWoodFramingSet(el) ? cutBoxesOf(model.elements, el).dependsOn : []; return d; };
const shared = { version: 1, coordinationGroup: "structure", pairsOnly: true, pairObstacles: { kinds: ["run_segment"], paddingMm: 0 }, scope: "element", kinds: ["component"], dependencyIds } as const;
export const framingCutLimitsRule = (pack: string): RuleDef => ({
  ...shared, id: FRAMING_CUTS_LIMIT_RULE_ID, pack, severity: "error",
  title: "A pipe, duct or conduit cutting a stud, plate, joist, beam or rafter past the 2021 IRC's limits, right through it, or lengthwise",
  limits: "Straight runs through wall, floor and roof framing sets, by the run's outside size. Judged only under a confirmed IRC 2021 Code of Record; without one, only a member cut right through or lengthwise is reported. Truss parts, flexible runs and the member's strength aren't checked. Nothing is moved or cut.",
  run: run(FRAMING_CUTS_LIMIT_RULE_ID, "error"),
});
export const framingCutReviewRule = (pack: string): RuleDef => ({
  ...shared, id: FRAMING_CUTS_REVIEW_RULE_ID, pack, severity: "warning",
  title: "A pipe, duct or conduit through wood framing that the 2021 IRC allows only with a tie, doubled studs, a shield plate, the manufacturer's word or a stated nonbearing wall",
  limits: "Only under a confirmed IRC 2021 Code of Record. It can't see ties, plates or a manufacturer's hole chart, so accept the finding once one is in place.",
  run: run(FRAMING_CUTS_REVIEW_RULE_ID, "warning"),
});
