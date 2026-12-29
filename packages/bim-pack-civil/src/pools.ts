// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import {
  asElementId, draftElements, finish, guard, hostedIds, isLiveElement, lengthText, MATERIAL_ID_KEY, materialIn, packElementRecord, pointInPolygon, rebuiltElementBase, recordsOfKinds, refuse, tiltedZ, TrackedReader, unitSystemOf,
  type BimElement, type ClassPlanGraphicsRow, type ElementId, type ElementKindItem, type ExecuteResult, type KindSolidShape, type MeasureRuleDef, type ModelState, type PackCommand, type PlanGraphic, type SectionGraphic, type SectionGraphicsContext, type Vec2,
} from "@permitzip/bim-kernel";
import type { PackClass, PackCommandDef, RuleDef } from "@permitzip/bim-pack/runtime";
import { qty, to } from "@permitzip/bim-units";
import { CIVIL_PACK_ID } from "./ids";
import { CIVIL_MATERIAL } from "./materials";
import { solvePool, type PoolBlock, type PoolShape } from "./pool-shape";

/**
 * Pools, as an architect draws them. The pool element is the water and keeps everything stated about the pool. Its finishes,
 * steps, benches, ledges, coping and deck are elements hosted on it, each with its own material and quantity and each worked
 * out from the pool every time. The shell, its reinforcement, the ground and the pool's systems aren't here.
 */

export const POOL_KIND = "civil.pool";
export const POOL_PART_KIND = "civil.pool_part";
export const LAYOUT_POOL = "civil.layout_pool";
export const POOL_PARTS = ["floor_finish", "wall_finish", "feature", "coping", "deck"] as const;
export type PoolPartUse = (typeof POOL_PARTS)[number];
export const POOL_CLASS = { water: "civil.pool_water", finish: "civil.pool_finish", step: "civil.pool_step", coping: "civil.pool_coping", deck: "civil.pool_deck" } as const;
const PART_CLASS: Readonly<Record<PoolPartUse, string>> = { floor_finish: POOL_CLASS.finish, wall_finish: POOL_CLASS.finish, feature: POOL_CLASS.step, coping: POOL_CLASS.coping, deck: POOL_CLASS.deck };

const byClass = (kind: string, id: string) => ({ elementKinds: [kind], where: [{ path: "classId", op: "equals" as const, value: id }] });
export const POOL_CLASSES: readonly PackClass[] = [
  { id: POOL_CLASS.water, label: "Pool", discipline: "civil", ifc: { entity: "IfcGeographicElement", predefinedType: "USERDEFINED", objectType: "POOL_WATER", exportOnly: true }, recognize: byClass(POOL_KIND, POOL_CLASS.water), description: "The water of a pool, with the pool's outline and depths" },
  { id: POOL_CLASS.finish, label: "Pool interior finish", discipline: "civil", ifc: { entity: "IfcCovering", exportOnly: true }, recognize: byClass(POOL_PART_KIND, POOL_CLASS.finish), description: "The finish on a pool's floor or walls" },
  { id: POOL_CLASS.step, label: "Pool step, bench or ledge", discipline: "civil", ifc: { entity: "IfcBuildingElementProxy", predefinedType: "USERDEFINED", objectType: "POOL_STEP", exportOnly: true }, recognize: byClass(POOL_PART_KIND, POOL_CLASS.step), description: "A form that stands on a pool's floor, under the water" },
  { id: POOL_CLASS.coping, label: "Pool coping", discipline: "civil", ifc: { entity: "IfcCovering", predefinedType: "COPING", exportOnly: true }, recognize: byClass(POOL_PART_KIND, POOL_CLASS.coping), description: "The edge round a pool" },
  { id: POOL_CLASS.deck, label: "Pool deck", discipline: "civil", ifc: { entity: "IfcPavement", exportOnly: true }, recognize: byClass(POOL_PART_KIND, POOL_CLASS.deck), description: "The paving round a pool's coping" },
];

const id = z.string().trim().min(1).max(120);
const mm = z.number().finite();
const xy = z.object({ x: mm, y: mm });
const feature = z.object({
  kind: z.enum(["steps", "bench", "ledge"]),
  name: id,
  side: z.number().int().min(0).max(199),
  fromMm: mm.min(0).max(1_000_000),
  lengthMm: mm.min(100).max(1_000_000),
  treads: z.array(z.object({ runMm: mm.min(50).max(100_000), depthMm: mm.positive().max(20_000) })).min(1).max(40),
});
/** What a pool stores and the command takes. Heights are from the level, depths are below the water. */
const poolShape = {
  name: id,
  levelId: id,
  /** The top of the coping, above the level. */
  copingTopMm: mm.min(-100_000).max(100_000),
  waterBelowMm: mm.min(0).max(5000),
  outline: z.array(xy.extend({ radiusMm: mm.positive().max(1_000_000).optional() })).min(3).max(200),
  depthLine: z.object({ from: xy, to: xy }).optional(),
  depths: z.array(z.object({ alongMm: mm, depthMm: mm.min(50).max(20_000) })).min(1).max(50),
  features: z.array(feature).max(40),
  finishMm: mm.min(1).max(500).optional(),
  coping: z.object({ widthMm: mm.min(20).max(5000), thicknessMm: mm.min(1).max(1000), overhangMm: mm.min(0).max(1000) }).optional(),
  deck: z.object({ thicknessMm: mm.min(1).max(2000), widthMm: mm.min(100).max(100_000).optional(), outline: z.array(xy).min(3).max(500).optional() }).optional(),
};
const values = z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional();
const storedPool = z.looseObject({ kind: z.literal(POOL_KIND), id: z.string(), ...poolShape, values });
export type Pool = z.output<typeof storedPool>;
const partShape = { name: id, levelId: id, hostId: id, part: z.enum(POOL_PARTS), /** Which of the pool's steps, benches and ledges this is. */ feature: z.number().int().min(0).max(39).optional() };
const storedPart = z.looseObject({ kind: z.literal(POOL_PART_KIND), id: z.string(), ...partShape, values });
export type PoolPart = z.output<typeof storedPart>;

type Elements = Readonly<Record<string, BimElement>>;
export const readPool = (record: object | undefined): Pool | null => storedPool.safeParse(record).data ?? null;
export const readPoolPart = (record: object | undefined): PoolPart | null => storedPart.safeParse(record).data ?? null;

// Keep the stored record readable for replacement and dependency tracking.
export const livePoolPart = (el: BimElement | undefined): PoolPart | null => isLiveElement(el) ? readPoolPart(el) : null;

type SolvedPool = { readonly pool: Pool; readonly shape: PoolShape };
const solved = new WeakMap<object, SolvedPool | null>();
/** A stored pool and its shape, worked out once for each change to it. */
function storedShape(el: BimElement | undefined): SolvedPool | null {
  if (!isLiveElement(el) || String(el.kind) !== POOL_KIND) return null;
  const known = solved.get(el);
  if (known !== undefined) return known;
  const pool = readPool(el), shape = pool && solvePool(pool);
  const out = pool && shape && !("refused" in shape) ? { pool, shape } : null;
  solved.set(el, out);
  return out;
}

// A child can be deleted or restored without changing the pool record. Keep the authored
// layout for replacement and missing-part warnings, and solve the occupied space separately.
const partialShapes = new WeakMap<Pool, { readonly missing: string; readonly result: SolvedPool | null }>();
export function poolOf(el: BimElement | undefined, elements?: Elements): SolvedPool | null {
  const stored = storedShape(el);
  if (!stored || !elements || !stored.pool.features.length) return stored;
  const { pool } = stored;
  const present = new Set<number>();
  for (const id of hostedIds(elements, pool.id)) {
    const part = livePoolPart(elements[id]);
    if (part?.part === "feature" && part.feature !== undefined) present.add(part.feature);
  }
  const missing = pool.features.flatMap((_, i) => present.has(i) ? [] : [i]).join(",");
  if (!missing) return stored;
  const previous = partialShapes.get(pool);
  if (previous?.missing === missing) return previous.result;
  // Keep index slots so a surviving bench can't take a deleted step's id or material.
  const features = pool.features.map((f, i) => present.has(i) ? f : { ...f, treads: [] });
  const shape = solvePool({ ...pool, features });
  const result = "refused" in shape ? null : { pool, shape: { ...shape, risers: shape.risers.filter((r) => present.has(r.featureIndex)) } };
  partialShapes.set(pool, { missing, result });
  return result;
}

/** The pool a part belongs to, when it still has that part. */
export function poolOfPart(elements: Elements, part: PoolPart): { readonly pool: Pool; readonly shape: PoolShape } | null {
  const found = poolOf(elements[part.hostId], elements);
  return found && partsOf(found.pool).some((p) => p.part === part.part && p.feature === part.feature) ? found : null;
}

/** The parts a pool has, in the order they are listed. */
export function partsOf(pool: Pick<Pool, "finishMm" | "features" | "coping" | "deck">): readonly { readonly key: string; readonly name: string; readonly part: PoolPartUse; readonly feature?: number }[] {
  return [
    ...(pool.finishMm !== undefined ? [{ key: "floor", name: "Floor finish", part: "floor_finish" as const }, { key: "walls", name: "Wall finish", part: "wall_finish" as const }] : []),
    ...pool.features.map((f, i) => ({ key: `f${i + 1}`, name: f.name, part: "feature" as const, feature: i })),
    ...(pool.coping ? [{ key: "coping", name: "Coping", part: "coping" as const }] : []),
    ...(pool.deck ? [{ key: "deck", name: "Deck", part: "deck" as const }] : []),
  ];
}

const blocksOf = (shape: PoolShape, part: PoolPart): readonly PoolBlock[] => {
  switch (part.part) {
    case "floor_finish": return shape.blocks.floorFinish;
    case "wall_finish": return shape.blocks.wallFinish;
    case "coping": return shape.blocks.coping;
    case "deck": return shape.blocks.deck;
    default: return shape.blocks.features[part.feature ?? -1] ?? [];
  }
};

/** Height of a pool's water above project zero, or null when its level is gone. */
export function waterElevationMm(elements: Elements, pool: Pick<Pool, "levelId" | "copingTopMm" | "waterBelowMm">): number | null {
  const level = elements[pool.levelId];
  return isLiveElement(level) && level.kind === "level" ? level.elevationMm + pool.copingTopMm - pool.waterBelowMm : null;
}

function bodyOf(blocks: readonly PoolBlock[], shape: PoolShape, waterMm: number | null): KindSolidShape | null {
  if (waterMm === null || blocks.length === 0) return null;
  const site = (p: Vec2): Vec2 => ({ x: p.x + shape.origin.x, y: p.y + shape.origin.y });
  return {
    form: "prisms", divided: true, category: "structure", role: "architecture",
    blocks: blocks.map((b) => ({
      outline: b.outline.map(site), z0: waterMm + b.bottomMm, z1: waterMm + b.topMm,
      ...(b.bottomTilt ? { tilt0: { at: site(b.bottomTilt.at), rise: b.bottomTilt.rise } } : {}), ...(b.topTilt ? { tilt1: { at: site(b.topTilt.at), rise: b.topTilt.rise } } : {}),
    })),
  };
}

const LABEL_MM = 2;
/** Depths printed across the pool: at each end of the depth line and wherever the slope changes. */
function depthLabels(pool: Pool, shape: PoolShape, scale: number, words: (mm: number) => string): PlanGraphic[] {
  const site = (p: Vec2): Vec2 => ({ x: p.x + shape.origin.x, y: p.y + shape.origin.y });
  const text = (at: Vec2, depth: number): PlanGraphic => ({ form: "text", at: site(at), text: `${words(depth)} DEEP`, heightMm: LABEL_MM, rotationDeg: 0, anchor: "middle" });
  const box = shape.outline.reduce((b, p) => ({ x0: Math.min(b.x0, p.x), x1: Math.max(b.x1, p.x), y0: Math.min(b.y0, p.y), y1: Math.max(b.y1, p.y) }), { x0: Infinity, x1: -Infinity, y0: Infinity, y1: -Infinity });
  const first = pool.depths[0];
  if (!first) return [];
  if (pool.depths.length === 1 || !pool.depthLine) return [text({ x: (box.x0 + box.x1) / 2, y: (box.y0 + box.y1) / 2 }, first.depthMm)];
  const from = { x: pool.depthLine.from.x - shape.origin.x, y: pool.depthLine.from.y - shape.origin.y };
  const n = Math.hypot(pool.depthLine.to.x - pool.depthLine.from.x, pool.depthLine.to.y - pool.depthLine.from.y);
  const u = { x: (pool.depthLine.to.x - pool.depthLine.from.x) / n, y: (pool.depthLine.to.y - pool.depthLine.from.y) / n };
  const reach = shape.outline.map((p) => (p.x - from.x) * u.x + (p.y - from.y) * u.y), lo = Math.min(...reach), hi = Math.max(...reach);
  // One label in each stretch of floor that is level, and one at each end of a stretch that slopes.
  const out: PlanGraphic[] = [];
  const across = (s: number): Vec2 | null => {
    // The middle of the pool on a line across it at this distance.
    const hits = shape.outline.flatMap((p, i) => { const q = shape.outline[(i + 1) % shape.outline.length] ?? p, a = (p.x - from.x) * u.x + (p.y - from.y) * u.y - s, b = (q.x - from.x) * u.x + (q.y - from.y) * u.y - s; return a * b < 0 ? [{ x: p.x + ((q.x - p.x) * a) / (a - b), y: p.y + ((q.y - p.y) * a) / (a - b) }] : []; })
      .sort((a, b) => a.x * -u.y + a.y * u.x - (b.x * -u.y + b.y * u.x));
    const [a, b] = hits;
    return a && b ? { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } : null;
  };
  const taken: Vec2[] = [];
  const put = (s: number, depth: number): void => {
    const mid = across(s), high = LABEL_MM * scale, wide = `${words(depth)} DEEP`.length * high * 0.8;
    // Moved across the pool, where it is as deep, clear of other labels and the outlines of steps. Where nothing is clear, only clear of other labels.
    const apart = (q: Vec2): boolean => !taken.some((t) => Math.abs(t.x - q.x) < wide && Math.abs(t.y - q.y) < high * 1.7);
    const clear = (q: Vec2): boolean => [-0.5, 0.5].every((x) => [-0.4, 1.4].every((y) => pointInPolygon({ x: q.x + x * wide, y: q.y + y * high }, shape.outline))) && apart(q)
      && !shape.featureRects.flat().some(({ outline }) => outline.some((c) => c.x > q.x - wide / 2) && outline.some((c) => c.x < q.x + wide / 2) && outline.some((c) => c.y > q.y - high * 0.4) && outline.some((c) => c.y < q.y + high * 1.4));
    const spots = mid ? [0, 2, -2, 4, -4, 6, -6, 7, -7, 8, -8, 10, -10].map((n) => ({ x: mid.x - u.y * n * high, y: mid.y + u.x * n * high })) : [];
    const p = spots.find(clear) ?? spots.find(apart);
    if (!p) return;
    taken.push(p);
    out.push(text(p, depth));
  };
  for (const s of shape.slopes) {
    const a = Math.max(lo, s.fromMm), b = Math.min(hi, s.toMm);
    if (b - a >= 1 && Math.abs(s.toDepthMm - s.fromDepthMm) < 0.5) put((a + b) / 2, s.fromDepthMm);
  }
  for (const s of shape.slopes) {
    const a = Math.max(lo, s.fromMm), b = Math.min(hi, s.toMm), clear = LABEL_MM * scale;
    if (b - a < 1 || Math.abs(s.toDepthMm - s.fromDepthMm) < 0.5) continue;
    const at = (d: number): number => s.fromDepthMm + ((s.toDepthMm - s.fromDepthMm) * (d - s.fromMm)) / (s.toMm - s.fromMm);
    // Beside a level stretch the depth is already printed.
    const level = (d: number): boolean => shape.slopes.some((o) => Math.abs(o.toDepthMm - o.fromDepthMm) < 0.5 && (Math.abs(o.fromMm - d) < 1 || Math.abs(o.toMm - d) < 1) && Math.min(hi, o.toMm) - Math.max(lo, o.fromMm) >= 1);
    // Where two slopes meet, the first prints the depth they share.
    const shared = shape.slopes.some((o) => Math.abs(o.toMm - a) < 1 && Math.abs(o.toDepthMm - o.fromDepthMm) >= 0.5);
    if (!shared && !level(a)) put(Math.min(a + clear * 5, (a + b) / 2), at(a));
    if (!level(b)) put(Math.max(b - clear * 5, (a + b) / 2), at(b));
  }
  return out;
}

/** Where a section's line goes through one block: how far along it, and the block's bottom and top at each end. */
function cutThrough(b: PoolBlock, origin: Vec2, waterMm: number, cut: { readonly cutStart: Vec2; readonly axis: Vec2 }): { readonly u0: number; readonly u1: number; readonly low: readonly [number, number]; readonly top: readonly [number, number] } | null {
  const from = { x: cut.cutStart.x - origin.x, y: cut.cutStart.y - origin.y }, { axis } = cut;
  const n = b.outline.length, turn = Math.sign(b.outline.reduce((s, p, i) => { const q = b.outline[(i + 1) % n] ?? p; return s + p.x * q.y - p.y * q.x; }, 0));
  let u0 = -Infinity, u1 = Infinity;
  // The blocks are convex, so the line is inside every side at once.
  for (const [i, p] of b.outline.entries()) {
    const q = b.outline[(i + 1) % n] ?? p, ex = (q.x - p.x) * turn, ey = (q.y - p.y) * turn;
    const inside = ex * (from.y - p.y) - ey * (from.x - p.x), rate = ex * axis.y - ey * axis.x;
    if (Math.abs(rate) < 1e-9) { if (inside < 0) return null; continue; }
    if (rate > 0) u0 = Math.max(u0, -inside / rate); else u1 = Math.min(u1, -inside / rate);
  }
  if (!(u1 - u0 > 0.5)) return null;
  const at = (u: number): Vec2 => ({ x: from.x + axis.x * u, y: from.y + axis.y * u }), a = at(u0), c = at(u1);
  return { u0, u1, low: [waterMm + tiltedZ(b.bottomMm, b.bottomTilt, a), waterMm + tiltedZ(b.bottomMm, b.bottomTilt, c)], top: [waterMm + tiltedZ(b.topMm, b.topTilt, a), waterMm + tiltedZ(b.topMm, b.topTilt, c)] };
}
const cutsThrough = (blocks: readonly PoolBlock[], shape: PoolShape, waterMm: number, ctx: SectionGraphicsContext) =>
  blocks.flatMap((b) => { const c = cutThrough(b, shape.origin, waterMm, ctx); return c ? [c] : []; }).sort((a, b) => a.u0 - b.u0);
const WATER_FILL = "#eef4f8", STEP_FILL = "#b8b8b8";

/** A section cuts the pool: pale water under a marked water line with its depths, and each step, bench and ledge apart from it. */
export const POOL_CUT_GRAPHICS: readonly ClassPlanGraphicsRow[] = [
  {
    classId: POOL_CLASS.water, label: "Pool water", planGraphics: () => null,
    cutGraphics: (el, ctx) => {
      const found = poolOf(el, ctx.elements), waterMm = found && waterElevationMm(ctx.elements, found.pool);
      if (!found || waterMm === null) return null;
      const cuts = cutsThrough(found.shape.blocks.water, found.shape, waterMm, ctx), first = cuts[0], last = cuts.at(-1);
      if (!first || !last) return null;
      const out: SectionGraphic[] = cuts.map((c) => ({ graphic: { form: "polyline", closed: true, pen: "none", fill: WATER_FILL, points: [{ x: c.u0, y: c.low[0] }, { x: c.u1, y: c.low[1] }, { x: c.u1, y: c.top[1] }, { x: c.u0, y: c.top[0] }] } }));
      for (const c of cuts) out.push({ graphic: { form: "line", a: { x: c.u0, y: c.low[0] }, b: { x: c.u1, y: c.low[1] }, pen: "wide" } }, { graphic: { form: "line", a: { x: c.u0, y: c.top[0] }, b: { x: c.u1, y: c.top[1] }, pen: "medium" } });
      // Runs of one depth or one slope, joined where the drawing divides them.
      const runs: { u0: number; u1: number; z0: number; z1: number }[] = [];
      const fall = (c: { readonly u0: number; readonly u1: number }, z0: number, z1: number): number => (z1 - z0) / (c.u1 - c.u0);
      for (const c of cuts) {
        const prev = runs.at(-1);
        if (prev && Math.abs(prev.u1 - c.u0) < 1 && Math.abs(prev.z1 - c.low[0]) < 1 && Math.abs(fall(prev, prev.z0, prev.z1) - fall(c, c.low[0], c.low[1])) < 1e-4) { prev.u1 = c.u1; prev.z1 = c.low[1]; }
        else runs.push({ u0: c.u0, u1: c.u1, z0: c.low[0], z1: c.low[1] });
      }
      const tall = LABEL_MM * ctx.scale, words = (z: number): string => `${lengthText(waterMm - z, ctx.unitSystem ?? "imperial")} DEEP`;
      const level = (r: { readonly z0: number; readonly z1: number }): boolean => Math.abs(r.z0 - r.z1) < 1;
      const wide = (z: number): number => words(z).length * tall * 0.75;
      const put = (u: number, z: number): void => { out.push({ graphic: { form: "text", at: { x: u, y: (waterMm + z) / 2 }, text: words(z), heightMm: LABEL_MM, rotationDeg: 0, anchor: "middle" } }); };
      const fits = (r: { readonly u0: number; readonly u1: number }, z: number): boolean => r.u1 - r.u0 > wide(z) && waterMm - z > tall * 2;
      for (const [i, r] of runs.entries()) {
        if (level(r)) { if (fits(r, r.z0)) put((r.u0 + r.u1) / 2, r.z0); continue; }
        // A slope's depths are printed beside it where the floor is level.
        const beside = (o: typeof r | undefined): boolean => o !== undefined && level(o) && fits(o, o.z0), half = wide(Math.min(r.z0, r.z1)) / 2;
        if (r.u1 - r.u0 < half * 4) continue;
        if (!beside(runs[i - 1])) put(r.u0 + half, r.z0);
        if (!beside(runs[i + 1])) put(r.u1 - half, r.z1);
      }
      // The water line's mark stands clear of the depth in the middle of its run.
      const longest = runs.reduce((a, r) => (r.u1 - r.u0 > a.u1 - a.u0 ? r : a)), u = longest.u0 + (longest.u1 - longest.u0) * 0.5, s = 1.2 * ctx.scale;
      out.push({ graphic: { form: "polyline", closed: true, pen: "thin", points: [{ x: u - s, y: waterMm + s * 1.6 }, { x: u + s, y: waterMm + s * 1.6 }, { x: u, y: waterMm }] } });
      return out;
    },
  },
  {
    classId: POOL_CLASS.step, label: "Pool steps", planGraphics: () => null,
    cutGraphics: (el, ctx) => {
      const part = livePoolPart(el), found = part && poolOfPart(ctx.elements, part), waterMm = found && waterElevationMm(ctx.elements, found.pool);
      if (!part || !found || waterMm === null) return null;
      return cutsThrough(blocksOf(found.shape, part), found.shape, waterMm, ctx).map((c) => ({ graphic: { form: "polyline", closed: true, pen: "medium", fill: STEP_FILL, points: [{ x: c.u0, y: c.low[0] }, { x: c.u1, y: c.low[1] }, { x: c.u1, y: c.top[1] }, { x: c.u0, y: c.top[0] }] } }));
    },
  },
];

const guestFields = (pool: Pool): Readonly<Record<string, unknown>> => {
  const { levelId, copingTopMm, waterBelowMm, outline, depthLine, depths, features, finishMm, coping, deck } = pool;
  // A guest sees the shape. What the project calls each thing stays behind.
  return { levelId, copingTopMm, waterBelowMm, outline, depthLine, depths, features: features.map(({ kind, side, fromMm, lengthMm, treads }) => ({ kind, name: kind, side, fromMm, lengthMm, treads })), finishMm, coping, deck };
};

export const POOL_KIND_ROW: ElementKindItem = {
  kind: POOL_KIND,
  label: "Pool",
  nature: "physical",
  viewCategory: "structure",
  scheduleListing: "stored_order",
  upgrade: { newForOlderPeers: true },
  play: { fields: [], shape: (el) => { const found = poolOf(el); return found && guestFields(found.pool); }, blank: { name: "Pool" } },
  shape: {
    fields: [
      { name: "levelId", form: "text" }, { name: "name", form: "text", authored: true }, { name: "copingTopMm", form: "number", authored: true }, { name: "waterBelowMm", form: "number", authored: true },
      { name: "outline", form: "points", authored: true }, { name: "depthLine", form: "civil.line", optional: true, authored: true }, { name: "depths", form: "civil.depths", authored: true }, { name: "features", form: "civil.features", authored: true },
      { name: "finishMm", form: "number", optional: true, authored: true }, { name: "coping", form: "civil.coping", optional: true, authored: true }, { name: "deck", form: "civil.deck", optional: true, authored: true },
    ],
    points: (el) => readPool(el)?.outline ?? [],
    accepts: (record) => readPool(record) !== null,
  },
  read: (record) => (readPool(record) ? { ok: true } : { ok: false, reason: "This pool can't be read." }),
  anchor: (el) => { const s = poolOf(el)?.shape; return s ? { x: s.origin.x + s.outline.reduce((t, p) => t + p.x, 0) / s.outline.length, y: s.origin.y + s.outline.reduce((t, p) => t + p.y, 0) / s.outline.length } : null; },
  tagText: (el) => readPool(el)?.name ?? null,
  solid: (el, ctx) => { const found = poolOf(el, ctx.elements); return found && bodyOf(found.shape.blocks.water, found.shape, waterElevationMm(ctx.elements, found.pool)); },
  planGraphics: (el, ctx) => {
    if (ctx.lookingUp) return [];
    const found = poolOf(el, ctx.elements);
    if (!found) return null;
    const { pool, shape } = found, site = (p: Vec2): Vec2 => ({ x: p.x + shape.origin.x, y: p.y + shape.origin.y });
    // Deleting or phasing the coping leaves the pool's authored dimensions unchanged.
    // Only a live overhang in this phase draws the inner ring in place of the water edge.
    const covered = pool.coping && pool.coping.overhangMm > 0 && hostedIds(ctx.elements, pool.id).some((id) => {
      const child = ctx.elements[id], part = livePoolPart(child);
      return child && part?.part === "coping" && part.feature === undefined && (ctx.standing?.cuts(el, child) ?? true);
    });
    return [
      ...(covered ? [] : [{ form: "polyline" as const, points: shape.outline.map(site), closed: true, pen: "medium" as const }]),
      ...shape.breaks.map((b): PlanGraphic => ({ form: "line", a: site(b.a), b: site(b.b), pen: "thin", dash: "dashed" })),
      ...depthLabels(pool, shape, ctx.scale, (v) => lengthText(v, ctx.unitSystem ?? "imperial")),
    ];
  },
};

export const POOL_PART_KIND_ROW: ElementKindItem = {
  kind: POOL_PART_KIND,
  label: "Pool part",
  nature: "physical",
  viewCategory: "structure",
  scheduleListing: "stored_order",
  upgrade: { newForOlderPeers: true },
  play: {
    fields: [],
    shape: (el, ctx) => { const part = livePoolPart(el); return part && poolOfPart(ctx.elements, part) ? { levelId: part.levelId, hostId: part.hostId, part: part.part, feature: part.feature } : null; },
    blank: { name: "Pool part" },
  },
  shape: {
    fields: [{ name: "levelId", form: "text" }, { name: "name", form: "text", authored: true }, { name: "hostId", form: "id", authored: true }, { name: "part", form: "text", authored: true }, { name: "feature", form: "number", optional: true, authored: true }],
    accepts: (record) => readPoolPart(record) !== null,
  },
  read: (record) => (readPoolPart(record) ? { ok: true } : { ok: false, reason: "This part of a pool can't be read." }),
  tagText: (el) => readPoolPart(el)?.name ?? null,
  ifcPredefinedType: (el) => { const part = readPoolPart(el)?.part; return part === "floor_finish" || part === "wall_finish" ? { entity: "IfcCovering", predefinedType: part === "floor_finish" ? "FLOORING" : "CLADDING" } : null; },
  solid: (el, ctx) => {
    const part = livePoolPart(el), found = part && poolOfPart(ctx.elements, part);
    return found && part ? bodyOf(blocksOf(found.shape, part), found.shape, waterElevationMm(ctx.elements, found.pool)) : null;
  },
  planGraphics: (el, ctx) => {
    if (ctx.lookingUp) return [];
    const part = livePoolPart(el), found = part && poolOfPart(ctx.elements, part);
    if (!part || !found) return null;
    const { shape } = found, ring = (points: readonly Vec2[], pen: "thin" | "medium"): PlanGraphic => ({ form: "polyline", points: points.map((p) => ({ x: p.x + shape.origin.x, y: p.y + shape.origin.y })), closed: true, pen });
    if (part.part === "feature") return (shape.featureRects[part.feature ?? -1] ?? []).map((t) => ring(t.outline, "thin"));
    if (part.part === "coping" && shape.copingRings) return [ring(shape.copingRings.inner, "medium"), ring(shape.copingRings.outer, "thin")];
    if (part.part === "deck" && shape.deckRings) return [ring(shape.deckRings.outer, "thin")];
    return [];
  },
};

/** What a part measures, in m, m² and m³. The volume of a finish is its area times its thickness. */
export function poolPartMeasures(found: { readonly pool: Pool; readonly shape: PoolShape }, part: Pick<PoolPart, "part" | "feature">): { readonly areaM2: number; readonly volumeM3: number; readonly lengthM?: number } | null {
  const { pool, shape: { quantities: q, featureRects } } = found;
  const flat = (area: number, thick: number) => ({ areaM2: area / 1e6, volumeM3: (area * thick) / 1e9 });
  switch (part.part) {
    case "floor_finish": return flat(q.floorFinishMm2, pool.finishMm ?? 0);
    case "wall_finish": return flat(q.wallFinishMm2, pool.finishMm ?? 0);
    case "coping": return q.copingAreaMm2 === null || !pool.coping ? null : { ...flat(q.copingAreaMm2, pool.coping.thicknessMm), lengthM: (q.copingLengthMm ?? 0) / 1000 };
    case "deck": return q.deckAreaMm2 === null || !pool.deck ? null : flat(q.deckAreaMm2, pool.deck.thicknessMm);
    default: {
      const i = part.feature ?? -1, volume = q.featureVolumesMm3[i], treads = featureRects[i], f = pool.features[i];
      return volume === undefined || !treads || !f ? null : { areaM2: f.treads.reduce((s, t) => s + t.runMm * f.lengthMm, 0) / 1e6, volumeM3: volume / 1e9 };
    }
  }
}

// Include soft-deleted features so restoring one invalidates the water and finish takeoffs.
const featureIds = (elements: Elements, poolId: string) =>
  hostedIds(elements, poolId).filter((id) => readPoolPart(elements[id])?.part === "feature");

export const POOL_MEASURE_RULES: readonly MeasureRuleDef[] = [
  {
    id: POOL_KIND,
    label: "Pools",
    kinds: [POOL_KIND],
    measures: [
      { key: "qto.volume", kind: "volume", unit: "m3", from: "the water, less its steps, benches and ledges", label: "Volume", primary: true },
      { key: "qto.area", kind: "area", unit: "m2", from: "the water's surface", label: "Area" },
      { key: "qto.count", kind: "count", unit: "ea", from: "one per pool", label: "Count" },
    ],
    measure(el, elements): Readonly<Record<string, number>> {
      if (!isLiveElement(el)) return {};
      const q = poolOf(el, elements)?.shape.quantities;
      return { ...(q ? { "qto.volume": q.waterVolumeMm3 / 1e9, "qto.area": q.waterAreaMm2 / 1e6 } : {}), "qto.count": 1 };
    },
    reads: (el, elements) => featureIds(elements, el.id),
  },
  {
    id: POOL_PART_KIND,
    label: "Pool parts",
    kinds: [POOL_PART_KIND],
    measures: [
      { key: "qto.area", kind: "area", unit: "m2", from: "the finished face, or the plan area of treads, coping and deck", label: "Area", primary: true },
      { key: "qto.length", kind: "length", unit: "m", from: "the pool's edge, for a coping", label: "Length" },
      { key: "qto.volume", kind: "volume", unit: "m3", from: "area times thickness, or a step down to the floor", label: "Volume" },
      { key: "qto.count", kind: "count", unit: "ea", from: "one per part", label: "Count" },
    ],
    measure(el, elements): Readonly<Record<string, number>> {
      if (!isLiveElement(el)) return {};
      const part = readPoolPart(el), found = part && poolOfPart(elements, part), m = found && part && poolPartMeasures(found, part);
      return { ...(m ? { "qto.area": m.areaM2, "qto.volume": m.volumeM3, ...(m.lengthM !== undefined ? { "qto.length": m.lengthM } : {}) } : {}), "qto.count": 1 };
    },
    reads(el, elements): readonly string[] {
      const part = readPoolPart(el);
      if (!part) return [];
      return part.part === "floor_finish" || part.part === "wall_finish"
        ? [part.hostId, ...featureIds(elements, part.hostId)] : [part.hostId];
    },
  },
];

const material = id.optional();
export const layoutPoolSchema = z.strictObject({
  type: z.literal(LAYOUT_POOL),
  poolId: id,
  ...poolShape,
  features: z.array(feature.extend({ materialId: material }).strict()).max(40),
  coping: poolShape.coping.unwrap().extend({ materialId: material }).strict().optional(),
  deck: poolShape.deck.unwrap().extend({ materialId: material }).strict().optional(),
  floorMaterialId: material,
  wallMaterialId: material,
  replace: z.boolean().optional(),
});
export type LayoutPoolCommand = z.output<typeof layoutPoolSchema>;

function layoutPool(model: ModelState, command: PackCommand): ExecuteResult {
  const parsed = layoutPoolSchema.safeParse(command);
  if (!parsed.success) refuse("invalid_value", `This pool isn't valid: ${parsed.error.issues[0]?.path.join(".") ?? ""} ${parsed.error.issues[0]?.message ?? ""}`.trim());
  const { type: _type, poolId, floorMaterialId, wallMaterialId, replace, ...given } = parsed.data;
  if (given.deck && (given.deck.widthMm === undefined) === (given.deck.outline === undefined)) refuse("invalid_value", "Give the deck a width or an outline, not both.");
  if ((floorMaterialId !== undefined || wallMaterialId !== undefined) && given.finishMm === undefined) refuse("invalid_value", "A finish needs a thickness before it can have a material.");
  const reader = new TrackedReader(model);
  const working = draftElements(model.elements);
  const at = asElementId(poolId), before = reader.find(at);
  if (before && !(readPool(before) && replace)) refuse("already_exists", readPool(before) ? `${given.name} is already in the model. Pass replace: true to change it.` : `${poolId} is already used by something else. Give the pool another id.`, [at]);
  const level = reader.get(asElementId(given.levelId));
  if (level.kind !== "level") refuse("invalid_value", `${given.levelId} isn't a level.`, [level.id]);

  const { coping, deck, features, ...rest } = given;
  const bare = <T extends { readonly materialId?: string | undefined }>({ materialId: _material, ...o }: T): Omit<T, "materialId"> => o;
  const fields = { ...rest, features: features.map(bare), ...(coping ? { coping: bare(coping) } : {}), ...(deck ? { deck: bare(deck) } : {}) };
  const shape = solvePool(fields, (length) => lengthText(length, unitSystemOf(model)));
  if ("refused" in shape) refuse("invalid_value", `${given.name} can't be drawn because ${shape.refused}.`);
  const materials = { floor_finish: floorMaterialId, wall_finish: wallMaterialId, coping: coping?.materialId, deck: deck?.materialId };
  for (const m of [...Object.values(materials), ...features.map((f) => f.materialId)]) if (m !== undefined && !materialIn(working, m)) refuse("invalid_value", `There's no material ${m} in this model or its add-ons.`);

  const touched: ElementId[] = [];
  const partition = { level: level.name, zone: before?.partition?.zone ?? "Z1", discipline: "civil" } as const;
  // What this layout doesn't state goes; anything else someone put on an element stays.
  const write = (row: ElementKindItem, elementId: ElementId, was: BimElement | undefined, content: object, classId: string, materialId: string | undefined): void => {
    const kept = (row.kind === POOL_KIND ? readPool(was) : readPoolPart(was))?.values ?? {};
    const { [MATERIAL_ID_KEY]: _old, ...others } = kept, now = { ...others, ...(materialId !== undefined ? { [MATERIAL_ID_KEY]: materialId } : {}) };
    working[elementId] = packElementRecord([row], {
      ...rebuiltElementBase(elementId, was, partition), kind: row.kind, classId, ...content,
      ...(Object.keys(now).length > 0 ? { values: now } : {}),
    });
    touched.push(elementId);
  };
  write(POOL_KIND_ROW, at, before, fields, POOL_CLASS.water, CIVIL_MATERIAL.waterPool);
  const old = new Set(hostedIds(model.elements, poolId).filter((h) => readPoolPart(model.elements[h])));
  for (const p of partsOf(fields)) {
    const partId = asElementId(`${poolId}-${p.key}`), was = reader.find(partId);
    if (was && readPoolPart(was)?.hostId !== poolId) refuse("already_exists", `${partId} is already used by something else. Give the pool another id.`, [partId]);
    const materialId = p.part === "feature" ? features[p.feature ?? -1]?.materialId : materials[p.part];
    write(POOL_PART_KIND_ROW, partId, was, { name: p.name, levelId: given.levelId, hostId: poolId, part: p.part, ...(p.feature !== undefined ? { feature: p.feature } : {}) }, PART_CLASS[p.part], materialId);
    old.delete(partId);
  }
  const removedIds = [...old].map(asElementId);
  for (const gone of removedIds) {
    reader.get(gone);
    delete working[gone];
  }
  return finish(reader, working, touched, [], () => [], { ...(removedIds.length > 0 ? { removedIds } : {}), summary: [`${before ? "Changed" : "Laid out"} ${given.name} and its ${touched.length - 1} ${touched.length === 2 ? "part" : "parts"}.`] });
}

export const LAYOUT_POOL_COMMAND: PackCommandDef = { type: LAYOUT_POOL, schema: layoutPoolSchema, execute: (model, command) => guard(() => layoutPool(model, command)) };

/** Every live pool, by id. */
export const poolsIn = (elements: Elements): readonly { readonly pool: Pool; readonly shape: PoolShape }[] =>
  recordsOfKinds(elements, [POOL_KIND]).flatMap((el) => { const found = poolOf(el, elements); return found ? [found] : []; }).sort((a, b) => a.pool.id.localeCompare(b.pool.id));

export const POOL_PART_LEFT_RULE = "civil.pool_part_left_over";
/** A part whose pool was deleted has no body, so nothing else would show it is still counted. */
export const POOL_LINT_RULES: readonly RuleDef[] = [{
  id: POOL_PART_LEFT_RULE,
  version: 1,
  pack: CIVIL_PACK_ID,
  severity: "error",
  title: "Part of a pool that is no longer there",
  scope: "element",
  kinds: [POOL_PART_KIND],
  reads: [POOL_PART_KIND, POOL_KIND, "level"],
  run(ctx, el) {
    const part = livePoolPart(el);
    if (!part || poolOfPart(ctx.model.elements, part)) return;
    const level = ctx.model.elements[part.levelId], z = level?.kind === "level" ? to(qty("length", level.elevationMm, "mm"), "ft") : 0;
    ctx.emit({ rule: POOL_PART_LEFT_RULE, severity: "error", elementIds: [el.id], at: { level: ctx.levelNameOf(el), x_ft: 0, y_ft: 0, z_ft: z }, message: `${part.name} belongs to a pool that isn't in the model, so it isn't drawn. Delete it.` });
  },
}];
