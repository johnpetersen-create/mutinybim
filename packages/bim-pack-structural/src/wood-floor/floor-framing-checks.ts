// SPDX-License-Identifier: Apache-2.0
import { lengthText, levelOf, unitSystemOf, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { penetration, type Convex, type P3, type RuleContext, type RuleDef } from "@permitzip/bim-pack/runtime";
import { isConnectorSet } from "../connectors/connector-settings";
import { FRAMED_WALL_HINT, wallContactOf } from "../wood-framing/wall-contact";
import { isWallFraming } from "../wood-framing/wall-framing-settings";
import { floorFramingOf, type PlacedFloorMember } from "./floor-framing-from-model";
import { savedFloorPartIds } from "./floor-framing-save";
import { isFloorFraming } from "./floor-framing-settings";

/**
 * Floor framing checks.
 *
 * - inputs (error): what could not be framed: a missing support, an opening
 *   or girder it could not frame, a setting not stated or unreadable.
 * - review (warning): a support that does not bear, a long sawn piece, an
 *   override for a hole that is gone, saved framing that no longer matches.
 * - clash (error): a derived member overlapping a structural or architectural
 *   solid (a beam, column, wall, other floor, roof, or another set's members).
 *   Its own floor, the supports it bears on and its own saved parts are not
 *   clashes. Services crossing the joists are reported by the service clash
 *   rules, from the service's side. Nothing is cut or moved: the finding says
 *   which member and by how much.
 */

export const FLOOR_FRAMING_INPUTS_RULE_ID = "struct.floor_framing_inputs";
export const FLOOR_FRAMING_REVIEW_RULE_ID = "struct.floor_framing_review";
export const FLOOR_FRAMING_CLASH_RULE_ID = "struct.floor_framing_clash";

const FT = 304.8;
const atOf = (el: BimElement, p: { x: number; y: number }, z = 0) => ({ level: el.kind === "component" && el.placement?.kind === "point" ? el.placement.levelId : "", x_ft: p.x / FT, y_ft: p.y / FT, z_ft: z / FT });

function runFor(severity: "error" | "warning", rule: string) {
  return (ctx: RuleContext, el: BimElement): void => {
    if (!isFloorFraming(el)) return;
    const read = floorFramingOf(ctx.model.elements, el, unitSystemOf(ctx.model));
    if (!read) return;
    const slab = read.floorId ? ctx.model.elements[read.floorId] : undefined;
    const pts = slab?.kind === "slab" ? slab.outline : [];
    const mid = pts.length ? { x: pts.reduce((a, p) => a + p.x, 0) / pts.length, y: pts.reduce((a, p) => a + p.y, 0) / pts.length } : { x: 0, y: 0 };
    for (const f of read.findings) {
      if (f.severity !== severity) continue;
      ctx.emit({
        rule, severity,
        elementIds: [el.id, ...(slab ? [slab.id] : [])],
        // A set can have several findings: each its own, stable while its words stay the same.
        subject: `${f.code}:${f.message}`,
        at: atOf(el, mid),
        message: f.message.slice(0, 160),
        fix: { tool: "bim_run_script", hint: "Change the framing with structural.frameFloor, or fix the floor or support it names" },
      });
    }
  };
}

const dependencyIds = (model: ModelState, el: BimElement): readonly string[] => floorFramingOf(model.elements, el)?.dependsOn ?? [];

export const floorFramingInputsRule = (pack: string): RuleDef => ({
  id: FLOOR_FRAMING_INPUTS_RULE_ID, version: 1, pack, severity: "error",
  title: "Wood floor framing that cannot be framed: a joist end over no support, an opening or girder it cannot frame, an edge too short or too near the joists' direction, a cantilever without its backspan, or a setting not stated",
  scope: "element", kinds: ["component"], dependencyIds,
  limits: "Geometry and stated inputs only. It does not size a joist, header or girder, and checks no code requirement.",
  run: runFor("error", FLOOR_FRAMING_INPUTS_RULE_ID),
});

export const floorFramingReviewRule = (pack: string): RuleDef => ({
  id: FLOOR_FRAMING_REVIEW_RULE_ID, version: 1, pack, severity: "warning",
  title: "Wood floor framing to review: a listed support that does not bear, a sawn piece over 24 ft, an override for a hole that is gone, or saved framing that no longer matches its floor",
  scope: "element", kinds: ["component"], dependencyIds,
  limits: "Geometry and stated inputs only; it states nothing about strength.",
  run: runFor("warning", FLOOR_FRAMING_REVIEW_RULE_ID),
});

/** A member's box as a convex solid, world mm. */
export function memberConvex(m: PlacedFloorMember, floorMm: number): Convex {
  const z0 = floorMm + m.zBottom;
  const z1 = floorMm + m.zTop;
  const ring = m.outline;
  const points: P3[] = [...ring.map((p) => ({ x: p.x, y: p.y, z: z0 })), ...ring.map((p) => ({ x: p.x, y: p.y, z: z1 }))];
  const unit = (x: number, y: number): P3 => { const l = Math.hypot(x, y) || 1; return { x: x / l, y: y / l, z: 0 }; };
  // Each side of its plan, once: an end cut at an angle is not square to its length.
  const sides: P3[] = [];
  ring.forEach((p, i) => {
    const q = ring[(i + 1) % ring.length] ?? p;
    const e = unit(q.x - p.x, q.y - p.y);
    if (Math.hypot(e.x, e.y) > 0.5 && !sides.some((x) => Math.abs(x.x * e.y - x.y * e.x) < 1e-6)) sides.push(e);
  });
  const up = { x: 0, y: 0, z: 1 };
  return { points, normals: [...sides.map((e) => ({ x: e.y, y: -e.x, z: 0 })), up], edges: [...sides, up] };
}

const CLASH_KINDS = new Set(["structure", "architecture", "roof"]);

function runClash(ctx: RuleContext, el: BimElement): void {
  if (!isFloorFraming(el)) return;
  const units = unitSystemOf(ctx.model);
  const read = floorFramingOf(ctx.model.elements, el, units);
  if (!read || read.saved || read.duplicateOf || read.members.length === 0) return;
  const tol = ctx.config.tolerance_in * 25.4;
  const floorMm = levelOf(ctx.model.elements, el)?.elevationMm ?? 0;
  // Its own floor, the supports it bears on and its own saved parts are where it is meant to be.
  const own = new Set<string>([el.id, ...(read.floorId ? [read.floorId] : []), ...read.settings.settings.supports, ...savedFloorPartIds(ctx.model.elements, el.id)]);
  const contact = wallContactOf(ctx.model.elements, read.settings.settings.supports);
  const reported = new Set<string>();
  for (const m of read.members) {
    const piece = memberConvex(m, floorMm);
    const xs = piece.points.map((p) => p.x);
    const ys = piece.points.map((p) => p.y);
    const zs = piece.points.map((p) => p.z);
    const box = { min: { x: Math.min(...xs), y: Math.min(...ys), z: Math.min(...zs) }, max: { x: Math.max(...xs), y: Math.max(...ys), z: Math.max(...zs) } };
    for (const near of ctx.obstaclesNear(box)) {
      const otherId = near.elementId;
      if (!otherId || own.has(otherId) || !CLASH_KINDS.has(near.kind) || reported.has(otherId)) continue;
      const other = ctx.model.elements[otherId];
      // Hardware on a member's end is meant to touch it.
      if (!other || isConnectorSet(other) || !ctx.coexists(el.id, otherId)) continue;
      // Two floor sets report a meeting once, from the one whose id sorts first.
      if (isFloorFraming(other) && otherId < el.id) continue;
      // A framed wall is met stud by stud and plate by plate, in its framing set, not as one solid.
      if (contact.framed(otherId)) continue;
      let depth = -Infinity;
      for (const p of near.pieces()) depth = Math.max(depth, penetration(piece, p));
      if (!(depth > tol)) continue;
      reported.add(otherId);
      const c = { x: (box.min.x + box.max.x) / 2, y: (box.min.y + box.max.y) / 2 };
      const amount = lengthText(depth, units);
      ctx.emit({
        rule: FLOOR_FRAMING_CLASH_RULE_ID, severity: "error", elementIds: [el.id, otherId], at: atOf(el, c, (box.min.z + box.max.z) / 2),
        message: `Floor framing member ${m.key} (${m.role.replace("_", " ")}, ${m.size}) overlaps ${ctx.name(otherId)} by ${amount}`.slice(0, 160),
        fix: { tool: "bim_run_script", hint: (isWallFraming(other) ? FRAMED_WALL_HINT : `move ${ctx.name(otherId)}, or change the floor framing; nothing is cut automatically`).slice(0, 120) },
      });
    }
  }
}

export const floorFramingClashRule = (pack: string): RuleDef => ({
  id: FLOOR_FRAMING_CLASH_RULE_ID, version: 1, pack,
  coordinationGroup: "structure", hardClash: true, pairsOnly: true,
  pairObstacles: { kinds: ["beam", "column", "wall", "slab", "part", "component"], paddingMm: 0 },
  severity: "error",
  title: "Wood floor framing overlapping a beam, column, wall, floor, roof or other framing (its own floor and listed supports excepted)",
  scope: "element", kinds: ["component"], dependencyIds,
  limits: "Derived (unsaved) floor framing only; saved parts are checked as parts. One finding per element met. Services are reported by the service clash rules. Nothing is cut or moved.",
  run: runClash,
});
