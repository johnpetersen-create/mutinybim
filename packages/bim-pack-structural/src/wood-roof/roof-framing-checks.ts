// SPDX-License-Identifier: Apache-2.0
import { lengthText, unitSystemOf, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { penetration, type Convex, type P3, type RuleContext, type RuleDef } from "@permitzip/bim-pack/runtime";
import { isConnectorSet } from "../connectors/connector-settings";
import { FRAMED_WALL_HINT, wallContactOf } from "../wood-framing/wall-contact";
import { isWallFraming } from "../wood-framing/wall-framing-settings";
import { planeZ } from "./roof-framing-members";
import { roofFramingOf, type PlacedRoofMember } from "./roof-framing-from-model";
import { savedRoofPartIds } from "./roof-framing-save";
import { isRoofFraming } from "./roof-framing-settings";

/**
 * Roof framing checks.
 *
 * - inputs (error): what could not be framed: a rafter over no support, a
 *   valley or angled edge, an opening it could not frame, a ridge beam with an
 *   end on nothing, a truss without adequate bearing on a listed wall or beam, a setting not stated.
 * - review (warning): a ridge board's thrust, a support that does not bear, a
 *   shallow ridge or hip, a long sawn piece, a truss off the slope or spacing,
 *   saved framing that no longer matches.
 * - clash (error): a derived member overlapping a structural or architectural
 *   solid (a beam, column, wall, floor, another set's members). Its own roof,
 *   its listed supports and its own saved parts are not clashes. Services
 *   crossing the rafters are reported by the service clash rules, from the
 *   service's side. Nothing is cut or moved.
 */

export const ROOF_FRAMING_INPUTS_RULE_ID = "struct.roof_framing_inputs";
export const ROOF_FRAMING_REVIEW_RULE_ID = "struct.roof_framing_review";
export const ROOF_FRAMING_CLASH_RULE_ID = "struct.roof_framing_clash";

const FT = 304.8;
const atOf = (el: BimElement, p: { x: number; y: number }, z = 0) => ({ level: el.kind === "component" && el.placement?.kind === "point" ? el.placement.levelId : "", x_ft: p.x / FT, y_ft: p.y / FT, z_ft: z / FT });

function runFor(severity: "error" | "warning", rule: string) {
  return (ctx: RuleContext, el: BimElement): void => {
    if (!isRoofFraming(el)) return;
    const read = roofFramingOf(ctx.model.elements, el, unitSystemOf(ctx.model));
    if (!read) return;
    const roof = read.roofId ? ctx.model.elements[read.roofId] : undefined;
    const pts = read.members.length ? read.members.map((m) => m.a) : [];
    const mid = pts.length ? { x: pts.reduce((a, p) => a + p.x, 0) / pts.length, y: pts.reduce((a, p) => a + p.y, 0) / pts.length } : { x: 0, y: 0 };
    for (const f of read.findings) {
      if (f.severity !== severity) continue;
      ctx.emit({
        rule, severity,
        elementIds: [el.id, ...(roof ? [roof.id] : [])],
        // A set can have several findings: each its own, stable while its words stay the same.
        subject: `${f.code}:${f.message}`,
        at: atOf(el, mid),
        message: f.message.slice(0, 160),
        fix: { tool: "bim_run_script", hint: "Change the framing with structural.frameRoof, or fix the roof, wall or beam it names" },
      });
    }
  };
}

const dependencyIds = (model: ModelState, el: BimElement): readonly string[] => roofFramingOf(model.elements, el)?.dependsOn ?? [];

export const roofFramingInputsRule = (pack: string): RuleDef => ({
  id: ROOF_FRAMING_INPUTS_RULE_ID, version: 1, pack, severity: "error",
  title: "Wood roof framing that cannot be framed: a rafter over no support, a valley, an opening or ridge beam it cannot frame, a truss without adequate bearing on a listed wall or beam, or a setting not stated",
  scope: "element", kinds: ["component"], dependencyIds,
  limits: "Geometry and stated inputs only. It does not size a rafter, ridge or header, checks no truss design, and checks no code requirement.",
  run: runFor("error", ROOF_FRAMING_INPUTS_RULE_ID),
});

export const roofFramingReviewRule = (pack: string): RuleDef => ({
  id: ROOF_FRAMING_REVIEW_RULE_ID, version: 1, pack, severity: "warning",
  title: "Wood roof framing to review: ridge board thrust, a support that does not bear, a shallow ridge or hip, a long piece, a truss off its slope or spacing, or saved framing that no longer matches its roof",
  scope: "element", kinds: ["component"], dependencyIds,
  limits: "Geometry and stated inputs only; it states nothing about strength.",
  run: runFor("warning", ROOF_FRAMING_REVIEW_RULE_ID),
});

/** A member as a convex solid, world mm: a sloped prism (its top and bottom follow its plane) or an upright post. */
export function roofMemberConvex(m: PlacedRoofMember): Convex {
  const ring = m.outline;
  const post = m.role === "post";
  const top = (p: { x: number; y: number }) => (post ? m.zMax : planeZ(m.top, p));
  const bottom = (p: { x: number; y: number }) => (post ? m.zMin : planeZ(m.top, p) - m.dropMm);
  const points: P3[] = [...ring.map((p) => ({ x: p.x, y: p.y, z: bottom(p) })), ...ring.map((p) => ({ x: p.x, y: p.y, z: top(p) }))];
  const [a, b, , d] = ring;
  const unit = (x: number, y: number, z = 0): P3 => { const l = Math.hypot(x, y, z) || 1; return { x: x / l, y: y / l, z: z / l }; };
  const rx = post ? 0 : m.top.rise.x;
  const ry = post ? 0 : m.top.rise.y;
  const e1 = a && b ? unit(b.x - a.x, b.y - a.y) : { x: 1, y: 0, z: 0 };
  const e2 = a && d ? unit(d.x - a.x, d.y - a.y) : { x: 0, y: 1, z: 0 };
  const lift = (e: P3) => unit(e.x, e.y, rx * e.x + ry * e.y);
  return { points, normals: [e1, e2, unit(-rx, -ry, 1)], edges: [lift(e1), lift(e2), { x: 0, y: 0, z: 1 }] };
}

const CLASH_KINDS = new Set(["structure", "architecture", "roof"]);

function runClash(ctx: RuleContext, el: BimElement): void {
  if (!isRoofFraming(el)) return;
  const units = unitSystemOf(ctx.model);
  const read = roofFramingOf(ctx.model.elements, el, units);
  if (!read || read.saved || read.duplicateOf || read.members.length === 0) return;
  const tol = ctx.config.tolerance_in * 25.4;
  // Its own roof, its listed supports and its own saved parts are where it is meant to be.
  const own = new Set<string>([el.id, ...(read.roofId ? [read.roofId] : []), ...read.settings.settings.joined, ...read.settings.settings.supports, ...savedRoofPartIds(ctx.model.elements, el.id)]);
  const contact = wallContactOf(ctx.model.elements, read.settings.settings.supports);
  const reported = new Set<string>();
  for (const m of read.members) {
    const piece = roofMemberConvex(m);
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
      if (isRoofFraming(other) && otherId < el.id) continue;
      // A framed wall is met stud by stud and plate by plate, in its framing set, not as one solid.
      if (contact.framed(otherId)) continue;
      // The solid here is the uncut rafter; its seat cut takes this much off where it sits on a plate.
      const allowed = contact.bearings.has(otherId) ? Math.max(tol, m.heelMm ?? 0) : tol;
      let depth = -Infinity;
      for (const p of near.pieces()) depth = Math.max(depth, penetration(piece, p));
      if (!(depth > allowed)) continue;
      reported.add(otherId);
      const c = { x: (box.min.x + box.max.x) / 2, y: (box.min.y + box.max.y) / 2 };
      ctx.emit({
        rule: ROOF_FRAMING_CLASH_RULE_ID, severity: "error", elementIds: [el.id, otherId], at: atOf(el, c, (box.min.z + box.max.z) / 2),
        message: `Roof framing member ${m.key} (${m.role.replace("_", " ")}, ${m.size}) overlaps ${ctx.name(otherId)} by ${lengthText(depth, units)}`.slice(0, 160),
        fix: { tool: "bim_run_script", hint: (isWallFraming(other) ? FRAMED_WALL_HINT : `move ${ctx.name(otherId)}, or change the roof framing; nothing is cut automatically`).slice(0, 120) },
      });
    }
  }
}

export const roofFramingClashRule = (pack: string): RuleDef => ({
  id: ROOF_FRAMING_CLASH_RULE_ID, version: 1, pack,
  coordinationGroup: "structure", hardClash: true, pairsOnly: true,
  pairObstacles: { kinds: ["beam", "column", "wall", "slab", "part", "component"], paddingMm: 0 },
  severity: "error",
  title: "Wood roof framing overlapping a beam, column, wall, floor or other framing (its own roof and listed supports excepted)",
  scope: "element", kinds: ["component"], dependencyIds,
  limits: "Derived (unsaved) roof framing only; saved parts are checked as parts. One finding per element met. Services are reported by the service clash rules. Nothing is cut or moved.",
  run: runClash,
});
