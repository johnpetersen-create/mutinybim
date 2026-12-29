// SPDX-License-Identifier: Apache-2.0
import { lengthText, levelOf, unitSystemOf, type BimElement, type ModelState, type Vec2 } from "@permitzip/bim-kernel";
import { penetration, type Convex, type P3, type RuleContext, type RuleDef } from "@permitzip/bim-pack/runtime";
import { framingFindingSubject } from "../wood-framing/wall-framing-checks";
import { cfsSolids, cfsWallOf } from "./cfs-wall-from-model";
import { isCfsWall } from "./cfs-wall-settings";

export const CFS_WALL_INPUTS_RULE_ID = "struct.cfs_wall_inputs";
export const CFS_WALL_REVIEW_RULE_ID = "struct.cfs_wall_review";
export const CFS_WALL_CLASH_RULE_ID = "struct.cfs_wall_clash";

const run = (severity: "error" | "warning", rule: string) => (ctx: RuleContext, el: BimElement): void => {
  if (!isCfsWall(el)) return;
  const elements = ctx.model.elements;
  const read = cfsWallOf(elements, el, unitSystemOf(ctx.model));
  const wall = read?.wallId ? elements[read.wallId] : undefined;
  const mid = wall?.kind === "wall" ? { x: (wall.start.x + wall.end.x) / 2, y: (wall.start.y + wall.end.y) / 2 } : { x: 0, y: 0 };
  for (const f of read?.findings ?? []) {
    if (f.severity !== severity) continue;
    ctx.emit({
      rule, severity, subject: framingFindingSubject(f), message: f.message.slice(0, 160),
      elementIds: [el.id, ...(wall ? [wall.id] : []), ...(f.openingId && elements[f.openingId] ? [f.openingId] : [])],
      at: { level: el.kind === "component" && el.placement?.kind === "point" ? el.placement.levelId : "", x_ft: mid.x / 304.8, y_ft: mid.y / 304.8, z_ft: 0 },
      fix: { tool: "bim_run_script", hint: "Read it with structural.steelWallOf, then change it with structural.steelWall" },
    });
  }
};
const dependencyIds = (model: ModelState, el: BimElement): readonly string[] => cfsWallOf(model.elements, el)?.dependsOn ?? [];
const reads = ["wall", "opening", "component", "determination"] as const;

export const cfsWallInputsRule = (pack: string): RuleDef => ({
  id: CFS_WALL_INPUTS_RULE_ID, version: 2, pack, severity: "error",
  title: "Steel wall framing that can't be framed, or a member over its strength",
  scope: "element", kinds: ["component"], reads, dependencyIds,
  limits: "Only the walls, sizes and loads an engineer states. Strength covers what struct.cfs_member and the systems stated for the wall check, to AISI S100-16 and the recorded edition of S240 and S400, 2015 or 2020.",
  run: run("error", CFS_WALL_INPUTS_RULE_ID),
});
export const cfsWallReviewRule = (pack: string): RuleDef => ({
  id: CFS_WALL_REVIEW_RULE_ID, version: 2, pack, severity: "warning",
  title: "Steel wall framing to review: an unframed opening or corner, a member not checked, a size accepted for other loads, or a section the roll former can't make",
  scope: "element", kinds: ["component"], reads, dependencyIds,
  limits: "Track, headers as assembled, uplift, anchors and bracing panels are worked out from the wall once the engineer states their loads and connection strengths (struct.cfs_systems). Each stays open until its own checks are made or the engineer says where it is settled. Connections other than those are always the engineer's to state.",
  run: run("warning", CFS_WALL_REVIEW_RULE_ID),
});

const CROSSING = ["run_segment", "part", "beam", "column"] as const;

function convexOf(outline: readonly Vec2[], z0: number, z1: number): Convex {
  const points: P3[] = [z0, z1].flatMap((z) => outline.map((p) => ({ x: p.x, y: p.y, z })));
  const side = (i: number): P3 => { const a = outline[0]; const b = outline[i]; if (!a || !b) return { x: 1, y: 0, z: 0 }; const l = Math.hypot(b.x - a.x, b.y - a.y) || 1; return { x: (b.x - a.x) / l, y: (b.y - a.y) / l, z: 0 }; };
  const axes = [side(1), side(3), { x: 0, y: 0, z: 1 }];
  return { points, normals: axes, edges: axes };
}

/**
 * Something through the steel. The shared clash rules measure how thick the
 * overlap is, and a stud's web is about 1/16 in, under their tolerance. This
 * one measures how far the other thing would have to move to clear the steel,
 * so a pipe through a punchout is clear and one through a web is not.
 */
function runClash(ctx: RuleContext, el: BimElement): void {
  if (!isCfsWall(el)) return;
  const units = unitSystemOf(ctx.model);
  const read = cfsWallOf(ctx.model.elements, el, units);
  if (!read?.members.length) return;
  const floorMm = levelOf(ctx.model.elements, el)?.elevationMm ?? 0;
  const tol = ctx.config.tolerance_in * 25.4;
  const worst = new Map<string, { depth: number; key: string; at: P3 }>();
  for (const s of cfsSolids(read)) {
    const [z0, z1] = [floorMm + s.z0, floorMm + s.z1];
    const [xs, ys] = [s.outline.map((p) => p.x), s.outline.map((p) => p.y)];
    const box = { min: { x: Math.min(...xs), y: Math.min(...ys), z: z0 }, max: { x: Math.max(...xs), y: Math.max(...ys), z: z1 } };
    const piece = convexOf(s.outline, z0, z1);
    for (const near of ctx.obstaclesNear(box)) {
      const other = near.elementId ? ctx.model.elements[near.elementId] : undefined;
      if (!other || !(CROSSING as readonly string[]).includes(other.kind) || !ctx.coexists(el.id, other.id)) continue;
      // Anchor bolts and hardware are meant to pass the track.
      if (other.kind === "part" && near.kind === "structure") continue;
      for (const p of near.pieces()) {
        const depth = penetration(piece, p, "separation");
        if (!(depth > tol) || depth <= (worst.get(other.id)?.depth ?? 0)) continue;
        worst.set(other.id, { depth, key: s.key, at: { x: (box.min.x + box.max.x) / 2, y: (box.min.y + box.max.y) / 2, z: (z0 + z1) / 2 } });
      }
    }
  }
  for (const [id, w] of worst) ctx.emit({
    rule: CFS_WALL_CLASH_RULE_ID, severity: "error", elementIds: [el.id, id],
    at: { level: el.kind === "component" && el.placement?.kind === "point" ? el.placement.levelId : "", x_ft: w.at.x / 304.8, y_ft: w.at.y / 304.8, z_ft: w.at.z / 304.8 },
    message: `${ctx.name(id)} runs through steel framing member ${w.key}: it clears by moving ${lengthText(w.depth, units)}`.slice(0, 160),
    fix: { tool: "bim_run_script", hint: "Move it to a clear punchout (structural.steelWallOf lists them) or between studs. Nothing is cut" },
  });
}

export const cfsWallClashRule = (pack: string): RuleDef => ({
  id: CFS_WALL_CLASH_RULE_ID, version: 1, pack, severity: "error",
  coordinationGroup: "structure", hardClash: true, pairsOnly: true, pairObstacles: { kinds: CROSSING, paddingMm: 0 },
  title: "A pipe, duct, conduit, part, beam or column through a steel wall's studs, track or bridging",
  scope: "element", kinds: ["component"], dependencyIds,
  limits: "One finding for each thing met. A punchout counts as open only as the engineer states it, and insulation, grommets and separation of metals are not checked. Nothing is cut or moved.",
  run: runClash,
});
