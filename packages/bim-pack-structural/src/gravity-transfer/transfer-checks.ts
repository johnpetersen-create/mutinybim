// SPDX-License-Identifier: Apache-2.0
import { lengthText, unitSystemOf, type BimElement, type ModelState, type Vec2 } from "@permitzip/bim-kernel";
import { penetration, type Convex, type P3, type RuleContext, type RuleDef } from "@permitzip/bim-pack/runtime";
import { gravityTransferOf } from "./transfer-from-model";
import { isGravityTransfer } from "./transfer-settings";

/**
 * Gravity transfer checks, on each gravity transfer set.
 *
 * - path (error): a load that reaches no support (a member end over nothing,
 *   a bearing wall over nothing), a loop in the supports, a framing set
 *   counted twice, framing listed that is not framing, no stated load.
 * - review (warning): a concentrated load on a wall or over an opening, a
 *   wall or post standing on floor framing between its supports, a reaction
 *   handed to a steel or concrete member, incomplete framing, a ridge board
 *   that needs ties, a stale review.
 * - coordination (error): a post on the load path, or one the path needs
 *   (a proposal), that a duct, pipe or piece of equipment passes through.
 *   Nothing is moved: the finding names both.
 *
 * None of them sizes anything or checks a capacity.
 */

export const GRAVITY_TRANSFER_PATH_RULE_ID = "struct.gravity_transfer_path";
export const GRAVITY_TRANSFER_REVIEW_RULE_ID = "struct.gravity_transfer_review";
export const GRAVITY_TRANSFER_CLASH_RULE_ID = "struct.gravity_transfer_coordination";

/**
 * The kinds the path finds by place, with no id to list until it has found them: a wall, a steel or concrete beam or
 * column, and a post, footing or other component. A sheet and the live checks both read the path again when one changes.
 */
export const TRANSFER_SUPPORT_KINDS: readonly BimElement["kind"][] = ["wall", "beam", "column", "component"];

const FT = 304.8;
const atOf = (el: BimElement, p: Vec2, z = 0) => ({ level: el.kind === "component" && el.placement?.kind === "point" ? el.placement.levelId : "", x_ft: p.x / FT, y_ft: p.y / FT, z_ft: z / FT });
const positionOf = (el: BimElement): Vec2 => (el.kind === "component" && el.placement?.kind === "point" ? el.placement.position : { x: 0, y: 0 });

function runFor(severity: "error" | "warning", rule: string) {
  return (ctx: RuleContext, el: BimElement): void => {
    if (!isGravityTransfer(el)) return;
    const read = gravityTransferOf(ctx.model.elements, el, unitSystemOf(ctx.model));
    if (!read) return;
    for (const f of read.findings) {
      if (f.severity !== severity) continue;
      ctx.emit({
        rule, severity,
        elementIds: [...new Set(f.ids.filter((id) => ctx.model.elements[id]))],
        // A set has many findings: each its own, stable while its words stay the same.
        subject: `${f.code}:${f.message}`,
        at: atOf(el, f.at ?? positionOf(el), f.z ?? 0),
        message: f.message.slice(0, 160),
        fix: { tool: "bim_run_script", hint: "Read the path with structural.gravityTransferOf; fix the framing, walls or footings it names, or restate the loads" },
      });
    }
  };
}

const dependencyIds = (model: ModelState, el: BimElement): readonly string[] => gravityTransferOf(model.elements, el)?.dependsOn ?? [];

export const gravityTransferPathRule = (pack: string): RuleDef => ({
  id: GRAVITY_TRANSFER_PATH_RULE_ID, version: 1, pack, severity: "error",
  title: "Gravity load that reaches no support: a member end or bearing wall over nothing, a loop in the supports, a framing set counted twice, or no stated load",
  scope: "element", kinds: ["component"], reads: [...TRANSFER_SUPPORT_KINDS], dependencyIds,
  limits: "Geometric bearing and the engineer's stated loads only. It sizes nothing and checks no capacity, connection or code requirement.",
  run: runFor("error", GRAVITY_TRANSFER_PATH_RULE_ID),
});

export const gravityTransferReviewRule = (pack: string): RuleDef => ({
  id: GRAVITY_TRANSFER_REVIEW_RULE_ID, version: 1, pack, severity: "warning",
  title: "Gravity load path to review: a concentrated load on a wall or over an opening, a wall or post on floor framing, a reaction left to another analysis, or a stale review",
  scope: "element", kinds: ["component"], reads: [...TRANSFER_SUPPORT_KINDS], dependencyIds,
  limits: "Geometric bearing and the engineer's stated loads only; it states nothing about strength.",
  run: runFor("warning", GRAVITY_TRANSFER_REVIEW_RULE_ID),
});

const SERVICES = new Set(["mep", "equipment"]);
/** A post's plan size when the path only says where one is needed: a 4x4. */
const PROPOSED_POST_MM = 89;

function box(at: Vec2, half: number, z0: number, z1: number): Convex {
  const ring = [{ x: at.x - half, y: at.y - half }, { x: at.x + half, y: at.y - half }, { x: at.x + half, y: at.y + half }, { x: at.x - half, y: at.y + half }];
  const points: P3[] = [...ring.map((p) => ({ ...p, z: z0 })), ...ring.map((p) => ({ ...p, z: z1 }))];
  const axes: P3[] = [{ x: 1, y: 0, z: 0 }, { x: 0, y: 1, z: 0 }, { x: 0, y: 0, z: 1 }];
  return { points, normals: axes, edges: axes };
}

function runClash(ctx: RuleContext, el: BimElement): void {
  if (!isGravityTransfer(el)) return;
  const units = unitSystemOf(ctx.model);
  const read = gravityTransferOf(ctx.model.elements, el, units);
  if (!read) return;
  const tol = ctx.config.tolerance_in * 25.4;
  // The posts on the path, and the posts and supports it says are needed (from the base of what needs them, a storey down).
  const wanted: { readonly what: string; readonly at: Vec2; readonly z0: number; readonly z1: number; readonly half: number }[] = [];
  for (const p of read.result.posts) {
    const edge = read.edges.find((e) => e.from === p.id);
    if (edge) wanted.push({ what: `post ${p.label} on the load path`, at: edge.at, z0: edge.z, z1: edge.z + 2400, half: PROPOSED_POST_MM / 2 });
  }
  for (const pr of read.result.proposals) {
    if (pr.kind === "post" || pr.kind === "support") wanted.push({ what: `the ${pr.kind} the load path needs in ${pr.in}`, at: pr.at, z0: pr.z - 2400, z1: pr.z, half: PROPOSED_POST_MM / 2 });
  }
  const reported = new Set<string>();
  for (const w of wanted) {
    const piece = box(w.at, w.half, w.z0, w.z1);
    const aabb = { min: { x: w.at.x - w.half, y: w.at.y - w.half, z: w.z0 }, max: { x: w.at.x + w.half, y: w.at.y + w.half, z: w.z1 } };
    for (const near of ctx.obstaclesNear(aabb)) {
      const otherId = near.elementId;
      if (!otherId || !SERVICES.has(near.kind) || reported.has(`${otherId}:${w.what}`) || !ctx.coexists(el.id, otherId)) continue;
      let depth = -Infinity;
      for (const p of near.pieces()) depth = Math.max(depth, penetration(piece, p));
      if (!(depth > tol)) continue;
      reported.add(`${otherId}:${w.what}`);
      ctx.emit({
        rule: GRAVITY_TRANSFER_CLASH_RULE_ID, severity: "error", elementIds: [el.id, otherId], at: atOf(el, w.at, (w.z0 + w.z1) / 2),
        subject: `${otherId}:${w.what}`,
        message: `${ctx.name(otherId)} passes through ${w.what} (by ${lengthText(depth, units)}): move the service or the post`.slice(0, 160),
        fix: { tool: "bim_run_script", hint: `reroute ${ctx.name(otherId)}, or move the post and its load path; nothing is moved automatically`.slice(0, 120) },
      });
    }
  }
}

export const gravityTransferClashRule = (pack: string): RuleDef => ({
  id: GRAVITY_TRANSFER_CLASH_RULE_ID, version: 1, pack,
  coordinationGroup: "structure", pairsOnly: true,
  pairObstacles: { kinds: ["part", "component", "riser_segment"], paddingMm: 0 },
  severity: "error",
  title: "A duct, pipe or equipment through a post on the gravity load path, or through a post the path needs",
  scope: "element", kinds: ["component"], dependencyIds,
  limits: "Posts on the path (a storey of height above each base) and the posts and supports the path proposes (a storey below the load). Services only: framing clashes are the framing checks'. Nothing is moved.",
  run: runClash,
});
