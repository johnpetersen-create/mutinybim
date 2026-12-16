import { IFC_IMPORT_RULE_POINT, rectangleAxis, roundPlan, type BimElement, type ImportExtrusion, type ImportProduct, type ImportRuleContext, type ImportRuleDef, type ImportRuleResult, type Level, type Vec2 } from "@permitzip/bim-kernel";
import { ROOF_KIND, roofFacets, STAIR_KIND, type RoofFacet, type RoofRecord, type StairRecord } from "./kinds";

/**
 * Roofs and stairs from a linked model (`kernel.ifc_import_rule`): an
 * `IfcRoof` becomes a roof from its body's footprint, thickness and height
 * (its `ROOF` slab part is how it is made, not a second record). A roof with
 * no body of its own is read from the slabs it is made of: sloped plates with
 * plumb edges become one shed, gable or hip roof when together they are
 * exactly one, else a roof per plate; its slabs come in with it. An
 * `IfcStair` becomes one straight run from its steps (its flight's risers
 * and treads), rising to the level above. Anything else stays linked with
 * its reason.
 */

const round = (n: number): number => Math.round(n * 10) / 10;
const fail = (reason: string): ImportRuleResult => ({ ok: false, reason });
const FLAT_MM = 1;

function needLevel(ctx: ImportRuleContext, p: ImportProduct): Level | string {
  return ctx.level(p) ?? "it isn't on a storey this model has a level for";
}

function base(ctx: ImportRuleContext, p: ImportProduct, level: Level) {
  const values = ctx.values(p);
  return {
    id: ctx.idFor(p.sourceId),
    version: 0,
    authoredRev: {},
    partition: ctx.partition(level),
    provenance: ctx.provenance(p),
    ...(ctx.cls.source === "builtin" ? {} : { classId: ctx.cls.id }),
    ...(Object.keys(values).length > 0 ? { values } : {}),
  };
}

/** A block of a body: a horizontal footprint pushed up (its sides may lean), bottom and top heights. */
interface Block {
  readonly outline: readonly Vec2[];
  readonly bottom: number;
  readonly top: number;
}

function blockOf(x: ImportExtrusion): Block | null {
  const zs = x.base.map((q) => q.z);
  if (zs.length < 3 || Math.max(...zs) - Math.min(...zs) > FLAT_MM || Math.abs(x.along.z) < FLAT_MM) return null;
  const z0 = zs[0] ?? 0;
  const outline = [...x.base.map((q) => ({ x: q.x, y: q.y })), ...x.base.map((q) => ({ x: q.x + x.along.x, y: q.y + x.along.y }))];
  return { outline, bottom: Math.min(z0, z0 + x.along.z), top: Math.max(z0, z0 + x.along.z) };
}

const SLOPED_ROOF = "its roof isn't made of flat pieces (a sloped or curved surface)";

/** Every block of the body, or why the body can't be read as flat blocks. */
function blocksOf(p: ImportProduct, what: string): Block[] | string {
  if (p.geometry.unread) return `its shape is ${p.geometry.unread}`;
  if (p.geometry.extrusions.length === 0) return `it has no ${what} body of its own to read`;
  const blocks: Block[] = [];
  for (const x of p.geometry.extrusions) {
    const b = blockOf(x);
    if (!b) return what === "roof" ? SLOPED_ROOF : `its ${what} isn't made of flat pieces (a sloped or curved surface)`;
    blocks.push(b);
  }
  return blocks;
}

function hull(points: readonly Vec2[]): Vec2[] {
  const q = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  if (q.length < 3) return q;
  const cross = (o: Vec2, a: Vec2, b: Vec2): number => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const half = (pts: readonly Vec2[]): Vec2[] => {
    const out: Vec2[] = [];
    for (const v of pts) {
      while (out.length >= 2 && cross(out[out.length - 2] as Vec2, out[out.length - 1] as Vec2, v) <= 0) out.pop();
      out.push(v);
    }
    return out;
  };
  const lower = half(q);
  const upper = half([...q].reverse());
  return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}

/** A plate's edges count as plumb when its far face moves this little across, mm. */
const PLUMB_MM = 0.5;
/** A roof's face matches a plate of the file to this, mm. */
const MATCH_MM = 2;
/** A plate rising less than this per unit run is flat. */
const FLAT_RISE = 1e-4;

/** A sloped plate: a plan outline pushed straight up (plumb edges) from an underside that is one plane. */
interface Plate {
  readonly outline: readonly Vec2[];
  /** The underside's corners, mm above project zero. */
  readonly corners: readonly { readonly at: Vec2; readonly z: number }[];
  /** How far the underside rises per unit run, along x and y. */
  readonly rise: Vec2;
  /** Measured straight up. */
  readonly thickness: number;
}

const SLOPED_OPENING = "a sloped roof here cannot preserve a separate opening cut through it";

const NOT_PLUMB = "a sloped plate of it has edges that aren't plumb (cut square to its slope), and a roof here has plumb edges";

/** A solid as a sloped plate, or why it isn't one. */
function plateOf(x: ImportExtrusion): Plate | string {
  if (x.outerBound) return "the outline of a plate of it isn't read exactly";
  if ((x.holes?.length ?? 0) > 0 || (x.topCuts?.length ?? 0) > 0) return "a plate of it has holes or cuts in it";
  if (Math.hypot(x.along.x, x.along.y) > PLUMB_MM || Math.abs(x.along.z) < FLAT_MM) return NOT_PLUMB;
  const under = x.along.z > 0 ? x.base : x.base.map((q) => ({ x: q.x + x.along.x, y: q.y + x.along.y, z: q.z + x.along.z }));
  // The underside's normal (Newell), and the plane it gives.
  let nx = 0, ny = 0, nz = 0;
  for (let i = 0; i < under.length; i++) {
    const a = under[i] as ImportExtrusion["base"][number];
    const b = under[(i + 1) % under.length] as ImportExtrusion["base"][number];
    nx += (a.y - b.y) * (a.z + b.z);
    ny += (a.z - b.z) * (a.x + b.x);
    nz += (a.x - b.x) * (a.y + b.y);
  }
  const o = under[0];
  if (!o || Math.abs(nz) < 1e-9 * Math.hypot(nx, ny, nz)) return "a plate of it stands upright";
  const rise = { x: -nx / nz, y: -ny / nz };
  const zAt = (p: Vec2): number => o.z + rise.x * (p.x - o.x) + rise.y * (p.y - o.y);
  if (under.some((q) => Math.abs(q.z - zAt(q)) > FLAT_MM)) return "the underside of a plate of it isn't one plane";
  const corners: { at: Vec2; z: number }[] = [];
  for (const q of under) {
    const last = corners[corners.length - 1];
    if (!last || Math.hypot(q.x - last.at.x, q.y - last.at.y) > 0.1) corners.push({ at: { x: q.x, y: q.y }, z: q.z });
  }
  const first = corners[0];
  const end = corners[corners.length - 1];
  if (first && end && corners.length > 1 && Math.hypot(first.at.x - end.at.x, first.at.y - end.at.y) <= 0.1) corners.pop();
  const outline = corners.map((c) => c.at);
  if (corners.length < 3 || planArea(outline) < 1) return "a plate of it has no area in plan";
  return { outline, corners, rise, thickness: Math.abs(x.along.z) };
}

/** An outline without the corners that lie on a straight edge (within a tenth of a millimetre). */
function straight(poly: readonly Vec2[]): Vec2[] {
  return poly.filter((p, i) => {
    const a = poly[(i + poly.length - 1) % poly.length] as Vec2;
    const b = poly[(i + 1) % poly.length] as Vec2;
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    return len === 0 || Math.abs((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x)) / len > 0.1;
  });
}

function planArea(poly: readonly Vec2[]): number {
  let s = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i] as Vec2;
    const b = poly[(i + 1) % poly.length] as Vec2;
    s += a.x * b.y - b.x * a.y;
  }
  return Math.abs(s / 2);
}

function perimeter(poly: readonly Vec2[]): number {
  let s = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i] as Vec2;
    const b = poly[(i + 1) % poly.length] as Vec2;
    s += Math.hypot(b.x - a.x, b.y - a.y);
  }
  return s;
}

/** Whether `p` is inside the convex or simple polygon `poly`, or within `tol` of its edge. */
function within(poly: readonly Vec2[], p: Vec2, tol: number): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i] as Vec2;
    const b = poly[j] as Vec2;
    if ((a.y > p.y) !== (b.y > p.y) && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
    const dx = b.x - a.x, dy = b.y - a.y;
    const len2 = dx * dx + dy * dy;
    const t = len2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2)) : 0;
    if (Math.hypot(p.x - (a.x + dx * t), p.y - (a.y + dy * t)) <= tol) return true;
  }
  return inside;
}

/** Whether a face of a roof is exactly this plate: the same plan outline, and the same underside at every corner. */
function sameFace(face: RoofFacet, plate: Plate, baseMm: number): boolean {
  if (Math.abs(planArea(face.outline) - planArea(plate.outline)) > perimeter(plate.outline) * MATCH_MM) return false;
  return plate.corners.every((c) => within(face.outline, c.at, MATCH_MM)
    && Math.abs(baseMm + face.rise.x * (c.at.x - face.low.x) + face.rise.y * (c.at.y - face.low.y) - c.z) <= MATCH_MM);
}

/** Whether the roof's body is exactly these plates, one face each. */
function isExactly(roof: RoofRecord, plates: readonly Plate[], levelMm: number): boolean {
  if (plates.some((p) => Math.abs(p.thickness - roof.thicknessMm) > PLUMB_MM)) return false;
  const faces = roofFacets(roof);
  if (faces.length !== plates.length) return false;
  const used = new Set<number>();
  for (const plate of plates) {
    const i = faces.findIndex((f, k) => !used.has(k) && sameFace(f, plate, levelMm + roof.baseOffsetMm));
    if (i < 0) return false;
    used.add(i);
  }
  return true;
}

const directionOf = (rise: Vec2): number => {
  const deg = (Math.atan2(rise.y, rise.x) * 180) / Math.PI;
  return Math.round((((deg % 360) + 360) % 360) * 1e4) / 1e4;
};
const riseOf = (rise: Vec2): number => Math.round(Math.hypot(rise.x, rise.y) * 1e6) / 1e6;

/** One roof that is exactly these plates (a shed, a gable or a hip), or null when none is. */
function oneRoof(plates: readonly Plate[], level: Level, id: RoofRecord["id"]): RoofRecord | null {
  const first = plates[0];
  if (!first) return null;
  const thicknessMm = round(first.thickness);
  const corners = plates.flatMap((p) => p.corners);
  const eaves = Math.min(...corners.map((c) => c.z));
  const made = (outline: readonly Vec2[], baseMm: number, form: RoofRecord["form"], rise: Vec2): RoofRecord => ({
    id, kind: ROOF_KIND, levelId: level.id, outline: outline.map(roundPlan), thicknessMm, baseOffsetMm: round(baseMm - level.elevationMm), form,
    ...(form === "flat" ? {} : { slope: { directionDeg: directionOf(rise), rise: riseOf(rise) } }),
  });
  const tries: RoofRecord[] = [];
  if (plates.length === 1) {
    const flat = Math.hypot(first.rise.x, first.rise.y) < FLAT_RISE;
    tries.push(made(first.outline, eaves, flat ? "flat" : "shed", first.rise));
  } else if (plates.every((p) => Math.hypot(p.rise.x, p.rise.y) >= FLAT_RISE)) {
    const all = straight(hull(corners.map((c) => c.at)));
    if (plates.length === 2) for (const p of plates) tries.push(made(all, eaves, "gable", p.rise));
    if (plates.length === 4) tries.push(made(all, eaves, "hip", first.rise));
  }
  return tries.find((r) => isExactly(r, plates, level.elevationMm)) ?? null;
}

/** The sloped plates of a body, or why it isn't made of them. */
function platesOf(extrusions: readonly ImportExtrusion[]): Plate[] | string {
  const plates: Plate[] = [];
  for (const x of extrusions) {
    const plate = plateOf(x);
    if (typeof plate === "string") return plate;
    plates.push(plate);
  }
  return plates;
}

/** A roof with no body of its own, from the slabs it is made of. */
function fromParts(p: ImportProduct, parts: readonly string[], ctx: ImportRuleContext, level: Level): ImportRuleResult {
  const slabs: ImportProduct[] = [];
  for (const id of parts) {
    const part = ctx.product?.(id) ?? null;
    if (!part) return fail("a part it is made of wasn't read from the file");
    if (part.entity !== "IfcSlab" && !part.generalEntities?.includes("IfcSlab")) return fail("a part it is made of isn't a slab");
    if (ctx.converted(id)) return fail("a part it is made of came in on its own");
    if (part.geometry.unread) return fail(`the shape of a part it is made of is ${part.geometry.unread}`);
    if (part.geometry.extrusions.length !== 1) return fail(part.geometry.extrusions.length === 0 ? "a part it is made of has no body to read" : "a part it is made of is several solids (layers or pieces)");
    slabs.push(part);
  }
  const plates = platesOf(slabs.flatMap((s) => s.geometry.extrusions));
  if (typeof plates === "string") return fail(plates);
  if (plates.every((q) => Math.hypot(q.rise.x, q.rise.y) < FLAT_RISE)) return fail("its parts are flat, and come in on their own as slabs");
  // Separate openings are counted on the host, even when the plate profile is unbroken.
  if ((p.openings ?? 0) > 0 || slabs.some((s) => (s.openings ?? 0) > 0)) return fail(SLOPED_OPENING);
  const madeOf = slabs.map((s) => s.sourceId);
  const roof = oneRoof(plates, level, ctx.idFor(p.sourceId));
  if (roof) return { ok: true, records: [{ ...base(ctx, p, level), ...roof } as unknown as BimElement], madeOf };
  // Not one roof: each plate is a roof of its own, as its slab.
  const records: BimElement[] = [];
  for (const [i, slab] of slabs.entries()) {
    const plate = oneRoof([plates[i] as Plate], level, ctx.idFor(slab.sourceId));
    if (!plate) return fail("a plate of it isn't one a roof here can be");
    records.push({ ...base(ctx, slab, level), ...plate } as unknown as BimElement);
  }
  ctx.note(`${p.name?.trim() || p.sourceId}: its ${slabs.length} sloped parts aren't one shed, gable or hip roof here, so each came in as a roof of its own`);
  return { ok: true, records, madeOf };
}

export const ROOF_IMPORT_RULE: ImportRuleDef = {
  id: "architecture.roof",
  label: "Flat roofs",
  forKinds: [ROOF_KIND],
  convert(p, ctx) {
    const level = needLevel(ctx, p);
    if (typeof level === "string") return fail(level);
    if (p.geometry.extrusions.length === 0 && !p.geometry.unread && p.parts && p.parts.length > 0) return fromParts(p, p.parts, ctx, level);
    const blocks = blocksOf(p, "roof");
    if (blocks === SLOPED_ROOF) {
      if ((p.openings ?? 0) > 0) return fail(SLOPED_OPENING);
      // A body of sloped plates: one roof when they are exactly one.
      const plates = platesOf(p.geometry.extrusions);
      if (typeof plates === "string") return fail(plates);
      const roof = oneRoof(plates, level, ctx.idFor(p.sourceId));
      if (!roof) return fail("its sloped plates aren't one shed, gable or hip roof here");
      return { ok: true, records: [{ ...base(ctx, p, level), ...roof } as unknown as BimElement] };
    }
    if (typeof blocks === "string") return fail(blocks);
    const outline = hull(blocks.flatMap((b) => b.outline)).map(roundPlan);
    if (outline.length < 3) return fail("its footprint has no area");
    const bottom = Math.min(...blocks.map((b) => b.bottom));
    const top = Math.max(...blocks.map((b) => b.top));
    if (blocks.length > 1) ctx.note(`${p.name?.trim() || p.sourceId}: its openings come in on their own; the roof is drawn round them`);
    const roof: RoofRecord = { id: ctx.idFor(p.sourceId), kind: ROOF_KIND, levelId: level.id, outline, thicknessMm: round(top - bottom), baseOffsetMm: round(bottom - level.elevationMm) };
    return { ok: true, records: [{ ...base(ctx, p, level), ...roof } as unknown as BimElement] };
  },
};

function numberIn(p: ImportProduct, set: string, key: string): number | null {
  const v = p.properties[set]?.[key];
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

export const STAIR_IMPORT_RULE: ImportRuleDef = {
  id: "architecture.stair",
  label: "Straight stairs",
  forKinds: [STAIR_KIND],
  convert(p, ctx) {
    const level = needLevel(ctx, p);
    if (typeof level === "string") return fail(level);
    const blocks = blocksOf(p, "stair");
    if (typeof blocks === "string") return fail(blocks);
    const name = p.name?.trim() || p.sourceId;
    const all = blocks.flatMap((b) => b.outline);
    let u: Vec2;
    let risers: number | null = numberIn(p, "Pset_StairCommon", "NumberOfRiser");
    if (blocks.length > 1) {
      // Steps climb from the foot: the run goes from the lowest step's middle towards the highest's.
      const mid = (b: Block): Vec2 => ({ x: b.outline.reduce((s, q) => s + q.x, 0) / b.outline.length, y: b.outline.reduce((s, q) => s + q.y, 0) / b.outline.length });
      const sorted = [...blocks].sort((a, b) => a.top - b.top);
      const lo = mid(sorted[0] as Block);
      const hi = mid(sorted[sorted.length - 1] as Block);
      const d = Math.hypot(hi.x - lo.x, hi.y - lo.y);
      if (d < FLAT_MM) return fail("its steps don't climb in one straight line");
      u = { x: (hi.x - lo.x) / d, y: (hi.y - lo.y) / d };
      risers ??= blocks.length + 1;
    } else {
      const axis = rectangleAxis(hull(all));
      if (!axis) return fail("its footprint isn't a rectangle (a turning or curved stair)");
      const d = Math.hypot(axis.end.x - axis.start.x, axis.end.y - axis.start.y);
      u = { x: (axis.end.x - axis.start.x) / d, y: (axis.end.y - axis.start.y) / d };
      ctx.note(`${name}: the file doesn't say which end is its foot; check its UP arrow`);
    }
    const along = all.map((q) => q.x * u.x + q.y * u.y);
    const across = all.map((q) => -q.x * u.y + q.y * u.x);
    const [a0, a1, c0, c1] = [Math.min(...along), Math.max(...along), Math.min(...across), Math.max(...across)];
    const c = (c0 + c1) / 2;
    const at = (a: number): Vec2 => roundPlan({ x: a * u.x - c * u.y, y: a * u.y + c * u.x });
    const stair: StairRecord = { id: ctx.idFor(p.sourceId), kind: STAIR_KIND, levelId: level.id, start: at(a0), end: at(a1), widthMm: round(c1 - c0), ...(risers !== null && risers >= 2 ? { risers: Math.round(risers) } : {}) };
    return { ok: true, records: [{ ...base(ctx, p, level), ...stair } as unknown as BimElement] };
  },
};

export const ARCHITECTURE_IMPORT_RULES: readonly ImportRuleDef[] = [ROOF_IMPORT_RULE, STAIR_IMPORT_RULE];
export { IFC_IMPORT_RULE_POINT };
