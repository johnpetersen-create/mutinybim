// SPDX-License-Identifier: Apache-2.0
import { lengthText, unitSystemOf, type BimElement, type ModelState, type Vec2 } from "@permitzip/bim-kernel";
import { penetration, type Convex, type P3, type RuleContext, type RuleDef } from "@permitzip/bim-pack/runtime";
import { feetIn } from "../feet-text";
import { lateralSystemOf } from "./lateral-from-model";
import { isLateralSystem } from "./lateral-settings";
import { holdDownsOf } from "./lateral-views";

/**
 * Lateral system checks, on each lateral system.
 *
 * - path (error): a force that reaches nothing (no line under a diaphragm, a
 *   cantilevered diaphragm carrying a line, a line on nothing, a chord over
 *   nothing, a segment base with no footing), a demand over a stated
 *   capacity, an unreadable value, no confirmed ASCE 7 Code of Record.
 * - review (warning): a chord through a wall below that needs a post and a
 *   tie, a hold-down needed and none stated, demands with no stated capacity,
 *   segments not counted, a line mixing types, a wall off its line, a
 *   cantilevered diaphragm, a stale review.
 * - coordination (error): a duct, pipe or piece of equipment through a
 *   hold-down's chord (the end post, a storey high from the segment's base).
 *
 * None of them looks up a capacity, a coefficient or a connector.
 */

export const LATERAL_PATH_RULE_ID = "struct.lateral_load_path";
export const LATERAL_REVIEW_RULE_ID = "struct.lateral_review";
export const LATERAL_CLASH_RULE_ID = "struct.lateral_coordination";

const FT = 304.8;
const atOf = (el: BimElement, p: Vec2, z = 0) => ({ level: el.kind === "component" && el.placement?.kind === "point" ? el.placement.levelId : "", x_ft: p.x / FT, y_ft: p.y / FT, z_ft: z / FT });
const positionOf = (el: BimElement): Vec2 => (el.kind === "component" && el.placement?.kind === "point" ? el.placement.position : { x: 0, y: 0 });

function runFor(severity: "error" | "warning", rule: string) {
  return (ctx: RuleContext, el: BimElement): void => {
    if (!isLateralSystem(el)) return;
    const read = lateralSystemOf(ctx.model.elements, el, unitSystemOf(ctx.model));
    if (!read) return;
    for (const f of read.findings) {
      if (f.severity !== severity) continue;
      ctx.emit({
        rule, severity,
        elementIds: [...new Set(f.ids.filter((id) => ctx.model.elements[id]))],
        subject: `${f.code}:${f.message}`,
        at: atOf(el, f.at ?? positionOf(el), f.z ?? 0),
        message: feetIn(f.message, unitSystemOf(ctx.model)).slice(0, 160),
        fix: { tool: "bim_run_script", hint: "Read the system with structural.lateralSystemOf; fix the walls, footings or lines it names, or restate the forces and capacities" },
      });
    }
  };
}

const dependencyIds = (model: ModelState, el: BimElement): readonly string[] => lateralSystemOf(model.elements, el)?.dependsOn ?? [];
/**
 * What a system's read reads, by kind: an edit to any of them (a new opening, a slab's hole, a footing, the ASCE 7
 * record) reruns the checks on every lateral system, not only those near the edit. A record has no place in plan, and
 * a new opening is not yet among the ids the last read named.
 */
const LATERAL_READS = ["wall", "opening", "slab", "architecture.roof", "determination", "component", "level"] as const;

export const lateralPathRule = (pack: string): RuleDef => ({
  id: LATERAL_PATH_RULE_ID, version: 1, pack, severity: "error",
  title: "Lateral force that reaches no footing, a shear wall demand over its stated capacity, or a lateral system with no confirmed loading standard",
  scope: "element", kinds: ["component"], reads: LATERAL_READS, dependencyIds,
  limits: "Statics on the engineer's stated story forces, with the capacities the engineer states, or an SDPWS 2021 capacity worked out from the nominal unit shear the engineer states. It computes no wind or seismic force, and looks up no table value, connector or coefficient.",
  run: runFor("error", LATERAL_PATH_RULE_ID),
});

export const lateralReviewRule = (pack: string): RuleDef => ({
  id: LATERAL_REVIEW_RULE_ID, version: 1, pack, severity: "warning",
  title: "Lateral load path to review: a chord needing a post and tie, a missing hold-down, an unchecked demand, an uncounted segment or a stale review",
  scope: "element", kinds: ["component"], reads: LATERAL_READS, dependencyIds,
  limits: "The lateral system's own findings; it states nothing about strength beyond the stated capacities and the SDPWS ones worked out from stated values.",
  run: runFor("warning", LATERAL_REVIEW_RULE_ID),
});

const SERVICES = new Set(["mep", "equipment"]);
/** A chord's plan size for coordination: a double 2x end post. */
const CHORD_MM = 89;

function box(at: Vec2, half: number, z0: number, z1: number): Convex {
  const ring = [{ x: at.x - half, y: at.y - half }, { x: at.x + half, y: at.y - half }, { x: at.x + half, y: at.y + half }, { x: at.x - half, y: at.y + half }];
  const points: P3[] = [...ring.map((p) => ({ ...p, z: z0 })), ...ring.map((p) => ({ ...p, z: z1 }))];
  const axes: P3[] = [{ x: 1, y: 0, z: 0 }, { x: 0, y: 1, z: 0 }, { x: 0, y: 0, z: 1 }];
  return { points, normals: axes, edges: axes };
}

function runClash(ctx: RuleContext, el: BimElement): void {
  if (!isLateralSystem(el)) return;
  const units = unitSystemOf(ctx.model);
  const read = lateralSystemOf(ctx.model.elements, el, units);
  if (!read) return;
  const tol = ctx.config.tolerance_in * 25.4;
  const reported = new Set<string>();
  for (const h of holdDownsOf(read)) {
    const seg = read.segments.find((s) => s.id === h.segmentId);
    if (!seg) continue;
    const what = `the chord and hold-down at ${h.segmentId} ${h.end}`;
    const half = CHORD_MM / 2;
    const piece = box(h.at, half, seg.baseZ, seg.topZ);
    const aabb = { min: { x: h.at.x - half, y: h.at.y - half, z: seg.baseZ }, max: { x: h.at.x + half, y: h.at.y + half, z: seg.topZ } };
    for (const near of ctx.obstaclesNear(aabb)) {
      const otherId = near.elementId;
      if (!otherId || !SERVICES.has(near.kind) || reported.has(`${otherId}:${what}`) || !ctx.coexists(el.id, otherId)) continue;
      let depth = -Infinity;
      for (const p of near.pieces()) depth = Math.max(depth, penetration(piece, p));
      if (!(depth > tol)) continue;
      reported.add(`${otherId}:${what}`);
      ctx.emit({
        rule: LATERAL_CLASH_RULE_ID, severity: "error", elementIds: [el.id, otherId], at: atOf(el, h.at, (seg.baseZ + seg.topZ) / 2),
        subject: `${otherId}:${what}`,
        message: `${ctx.name(otherId)} passes through ${what} (by ${lengthText(depth, units)}): move the service or the shear wall segment`.slice(0, 160),
        fix: { tool: "bim_run_script", hint: `reroute ${ctx.name(otherId)} clear of the end post; nothing is moved automatically`.slice(0, 120) },
      });
    }
  }
}

/**
 * A script that reads part of the model must hold everything a lateral system reads. Any other component (a door, a
 * footing) is passed over by the check, so it asks for nothing.
 */
const lateralReadIssue: RuleDef["partialReadIssue"] = (_model, subject, scope) => {
  if (!isLateralSystem(subject)) return null;
  const missing = LATERAL_READS.filter((k) => !scope.holdsAll(k));
  return missing.length ? `To run ${LATERAL_CLASH_RULE_ID} on a lateral system, include ${missing.join(", ")} in reads.kinds or set reads.all to true.` : null;
};

export const lateralClashRule = (pack: string): RuleDef => ({
  id: LATERAL_CLASH_RULE_ID, version: 1, pack,
  coordinationGroup: "structure", pairsOnly: true,
  pairObstacles: { kinds: ["part", "component", "riser_segment"], paddingMm: 0 },
  severity: "error",
  title: "A duct, pipe or equipment through a shear wall's chord and hold-down",
  scope: "element", kinds: ["component"], reads: LATERAL_READS, dependencyIds, partialReadIssue: lateralReadIssue,
  limits: "Each segment end that takes tension, as a double 2x end post from the segment's base to its top. Services only. Nothing is moved.",
  run: runClash,
});
