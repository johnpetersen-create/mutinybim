import { elementSolid } from "../drawing/solids";
import { counterClockwise, SECTION_OUTLINE_MAX_POINTS, sectionOutlineBox, sectionOutlineProblem, sectionProperties } from "../elements/member-section";
import { measureElement } from "../qto/measure";
import { asRevision, DEFAULT_SETTINGS, type Beam, type Column, type Level, type SectionPoint, type Vec2 } from "../types";
import { roundPlan } from "./shape";
import type { ImportExtrusion, ImportPoint, ImportProduct } from "./types";

/**
 * A beam or column whose section is one closed outline (an I, H, L, angle or lintel read exactly from the file)
 * comes in with that outline (`sectionOutline`), placed around the file's own line or point (where its solid is
 * placed), so a section drawn off-centre or top-aligned stays where it was. It converts only when the stored member,
 * drawn back, puts every corner of the file's shape within `MATCH_MM` of where the file has it; otherwise it stays
 * linked and the reason says why.
 */

/** How far a drawn-back corner may be from the file's, mm. */
const MATCH_MM = 1;
/** Level, or plumb: the sweep's run across (or rise along) under this part of its length. */
const STRAIGHT = 1e-6;

/** Why an outline can't come in, in words. */
export type OutlineReason = { readonly reason: string };

/** A beam's own section, as the importer stores it. `start` / `end`: its line in plan; `topZ`: the line's height (the section's top). */
export interface BeamOutline {
  readonly outline: readonly SectionPoint[];
  readonly widthMm: number;
  readonly depthMm: number;
  readonly start: Vec2;
  readonly end: Vec2;
  readonly topZ: number;
}

/** A column's own section, as the importer stores it, in its turned axes around `position`. */
export interface ColumnOutline {
  readonly outline: readonly SectionPoint[];
  readonly size: Vec2;
  readonly position: Vec2;
  readonly rotationDeg: number;
}

const r2 = (n: number): number => Math.round(n * 100) / 100 + 0;
const add = (a: ImportPoint, b: ImportPoint): ImportPoint => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z });

/** The outline's corners without a repeated one (a polyline closed by repeating its first point). */
function corners(base: readonly ImportPoint[]): readonly ImportPoint[] {
  const out: ImportPoint[] = [];
  for (const q of base) {
    const last = out[out.length - 1];
    if (!last || Math.hypot(q.x - last.x, q.y - last.y, q.z - last.z) > 1e-3) out.push(q);
  }
  const first = out[0];
  const last = out[out.length - 1];
  if (out.length > 1 && first && last && Math.hypot(first.x - last.x, first.y - last.y, first.z - last.z) <= 1e-3) out.pop();
  return out;
}

/** The one extrusion a member's outline can come from (its corners once each), or why not; null when it isn't that kind of shape at all. */
function onlyOutline(p: ImportProduct): ImportExtrusion | OutlineReason | null {
  const [only, ...rest] = p.geometry.extrusions;
  if (!only || rest.length > 0 || p.geometry.unread) return null;
  if (only.outerBound || only.holes?.length || only.topCuts?.length || only.footCuts?.length || only.rectangle || only.circle || !only.origin) return null;
  const base = corners(only.base);
  if (base.length > SECTION_OUTLINE_MAX_POINTS) return { reason: `its section has ${base.length} corners, and a section here has at most ${SECTION_OUTLINE_MAX_POINTS}` };
  return { ...only, base };
}

/** The outline in its own frame, counterclockwise, with any problem in words. */
function checked(points: readonly SectionPoint[]): readonly SectionPoint[] | OutlineReason {
  const outline = counterClockwise(points.map((q) => ({ x: r2(q.x), y: r2(q.y) })));
  const problem = sectionOutlineProblem(outline);
  return problem ? { reason: `its section can't be kept: ${problem.replace(/^a section outline /, "it ")}` } : outline;
}

/** Whether every point of `file` is within `MATCH_MM` of one of `drawn`, and the two have as many. */
function sameCorners(file: readonly ImportPoint[], drawn: readonly ImportPoint[]): boolean {
  return file.length === drawn.length && file.every((f) => drawn.some((d) => Math.hypot(f.x - d.x, f.y - d.y, f.z - d.z) <= MATCH_MM));
}

const NOT_KEPT = "its section, placed back along its line, wouldn't land where the file has it";

/**
 * A level beam's own outline across its line, or why it can't come in; null when the shape isn't one level sweep of
 * one closed outline (other rules give their own reasons).
 */
export function beamOutline(p: ImportProduct): BeamOutline | OutlineReason | null {
  const only = onlyOutline(p);
  if (!only || "reason" in only) return only;
  const { along, origin } = only;
  const run = Math.hypot(along.x, along.y);
  if (!origin || run < 1) return null;
  if (Math.abs(along.z) > STRAIGHT * run && Math.abs(along.z) > 0.01) return { reason: "it slopes" };
  const u = { x: along.x / run, y: along.y / run };
  const left = { x: -u.y, y: u.x };
  // Square ends: every corner of the section lies in the plane square to its length.
  if (only.base.some((q) => Math.abs((q.x - origin.x) * u.x + (q.y - origin.y) * u.y) > MATCH_MM / 2)) return { reason: "its ends aren't square to its length, and a beam here has square ends" };
  const across = only.base.map((q) => ({ x: (q.x - origin.x) * left.x + (q.y - origin.y) * left.y, y: q.z - origin.z }));
  const box = sectionOutlineBox(across);
  const outline = checked(across.map((q) => ({ x: q.x, y: q.y - box.maxY })));
  if ("reason" in outline) return outline;
  const own = sectionOutlineBox(outline);
  const start = roundPlan(origin);
  const end = roundPlan({ x: origin.x + along.x, y: origin.y + along.y });
  const topZ = origin.z + box.maxY;
  // Drawn back: the outline at each end of the stored line, at the stored top.
  const at = (q: SectionPoint, base: Vec2) => {
    const len = Math.hypot(end.x - start.x, end.y - start.y);
    const n = { x: -(end.y - start.y) / len, y: (end.x - start.x) / len };
    return { x: base.x + n.x * q.x, y: base.y + n.y * q.x, z: topZ + q.y };
  };
  const file = [...only.base, ...only.base.map((q) => add(q, along))];
  const drawn = [...outline.map((q) => at(q, start)), ...outline.map((q) => at(q, end))];
  if (!sameCorners(file, drawn)) return { reason: NOT_KEPT };
  return { outline, widthMm: r2(own.width), depthMm: r2(own.depth), start, end, topZ };
}

/**
 * An upright column's own plan outline in its turned axes around the file's point, or why it can't come in; null
 * when the shape isn't one plumb sweep of one closed outline (other rules give their own reasons). `rotationDeg`: the
 * column's turn from its own placement.
 */
export function columnOutline(p: ImportProduct, rotationDeg: number): ColumnOutline | OutlineReason | null {
  const only = onlyOutline(p);
  if (!only || "reason" in only) return only;
  const { along, origin } = only;
  if (!origin || !(Math.abs(along.z) > 1) || Math.hypot(along.x, along.y) > STRAIGHT * Math.abs(along.z)) return null;
  const z0 = Math.min(...only.base.map((q) => q.z));
  const z1 = Math.max(...only.base.map((q) => q.z));
  if (z1 - z0 > MATCH_MM / 2) return { reason: "its ends aren't level, and a column here has level ends" };
  const rad = (rotationDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const position = roundPlan(origin);
  const local = only.base.map((q) => {
    const dx = q.x - position.x;
    const dy = q.y - position.y;
    return { x: dx * cos + dy * sin, y: -dx * sin + dy * cos };
  });
  const outline = checked(local);
  if ("reason" in outline) return outline;
  const own = sectionOutlineBox(outline);
  const world = (q: SectionPoint, z: number) => ({ x: position.x + q.x * cos - q.y * sin, y: position.y + q.x * sin + q.y * cos, z });
  const file = [...only.base, ...only.base.map((q) => add(q, along))];
  const base = only.base[0]!.z;
  const drawn = [...outline.map((q) => world(q, base)), ...outline.map((q) => world(q, base + along.z))];
  if (!sameCorners(file, drawn)) return { reason: NOT_KEPT };
  return { outline, size: { x: r2(own.width), y: r2(own.depth) }, position, rotationDeg };
}

/** How far a catalogue section's width or depth may be from a file outline's box for the name to stand, mm. */
const NAMED_SIZE_MM = 2;
/** How far a catalogue section's area may be from a file outline's, as a share of it (fillets drawn as chords differ a little). */
const NAMED_AREA_SHARE = 0.05;
/** How far the outline's centre of area may sit from the catalogue section's, as a share of its width or depth. */
const NAMED_CENTRE_SHARE = 0.05;

type Flat = { readonly a: number; readonly b: number };

/** The centre of volume of a body drawn as pieces (convex lofts) or a closed mesh, with its volume. */
function centreOfBody(solid: NonNullable<ReturnType<typeof elementSolid>>): { readonly v: number; readonly x: number; readonly y: number; readonly z: number } | null {
  let v = 0;
  let x = 0;
  let y = 0;
  let z = 0;
  const tet = (o: readonly number[], p: readonly number[], q: readonly number[], w: readonly number[], abs: boolean) => {
    const ax = p[0]! - o[0]!, ay = p[1]! - o[1]!, az = p[2]! - o[2]!;
    const bx = q[0]! - o[0]!, by = q[1]! - o[1]!, bz = q[2]! - o[2]!;
    const cx = w[0]! - o[0]!, cy = w[1]! - o[1]!, cz = w[2]! - o[2]!;
    let t = (ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)) / 6;
    if (abs) t = Math.abs(t);
    v += t;
    x += (t * (o[0]! + p[0]! + q[0]! + w[0]!)) / 4;
    y += (t * (o[1]! + p[1]! + q[1]! + w[1]!)) / 4;
    z += (t * (o[2]! + p[2]! + q[2]! + w[2]!)) / 4;
  };
  if (solid.mesh) {
    const pos = solid.mesh.positions;
    const at = (i: number) => [pos[3 * i]!, pos[3 * i + 1]!, pos[3 * i + 2]!];
    const o = at(0);
    for (let t = 0; t < solid.mesh.indices.length; t += 3) tet(o, at(solid.mesh.indices[t]!), at(solid.mesh.indices[t + 1]!), at(solid.mesh.indices[t + 2]!), false);
  } else {
    // Each piece is convex: tetrahedra from its middle to its faces don't overlap.
    for (const piece of solid.pieces) {
      const ring0 = piece.r0.map((q) => [q.x, q.y, q.z]);
      const ring1 = piece.r1.map((q) => [q.x, q.y, q.z]);
      const all = [...ring0, ...ring1];
      const mid = [0, 1, 2].map((k) => all.reduce((sum, q) => sum + q[k]!, 0) / all.length);
      const n = ring0.length;
      for (let i = 1; i + 1 < n; i++) {
        tet(mid, ring0[0]!, ring0[i]!, ring0[i + 1]!, true);
        tet(mid, ring1[0]!, ring1[i]!, ring1[i + 1]!, true);
      }
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        tet(mid, ring0[i]!, ring0[j]!, ring1[j]!, true);
        tet(mid, ring0[i]!, ring1[j]!, ring1[i]!, true);
      }
    }
  }
  if (Math.abs(v) < 1e-9) return null;
  return { v, x: x / v, y: y / v, z: z / v };
}

/**
 * A member with its own outline keeps a catalogue section it names (`key`, its class's section field) only when that
 * section is the outline's: drawn without the outline, its body is as wide and as deep as the outline's box (within
 * `NAMED_SIZE_MM`), its catalogue area is the outline's (within `NAMED_AREA_SHARE`), and its centre of area sits where
 * the outline's does in that box (within `NAMED_CENTRE_SHARE`, so a channel or a tee isn't taken for an I), and it is
 * as stiff about both axes for its area (within `NAMED_STIFFNESS_SHARE`, so a cross or a Z isn't either). Otherwise,
 * or when any of that can't be read, the name goes and the outline stays: a name alone (`W12X26` on a 300 mm deep I,
 * or on a solid block of W12X26's size) is no evidence, and a wrong name would give the member a wrong weight. A
 * beam's own `sectionName` then reads its size (`200×300`), since readers fall back to it.
 * `classId` is the class that field belongs to, which draws the named section.
 */
export function withNamedSectionChecked<T extends Beam | Column>(record: T, key: string | undefined, classId: string, level: Level): T {
  const named = key ? record.values?.[key] : undefined;
  if (!key || named === undefined || !record.sectionOutline) return record;
  const { sectionOutline: _own, ...rest } = record;
  // Drawn as its class would draw it (the class is written on it only later, when the file says it is one).
  const plain = { ...rest, classId: record.classId ?? classId } as unknown as Beam | Column;
  const model = { modelId: "import", revision: asRevision(0), elements: { [level.id]: level, [plain.id]: plain }, connections: [], settings: DEFAULT_SETTINGS };
  const solid = elementSolid(model, plain, level.elevationMm);
  const points = (solid?.pieces ?? []).flatMap((q) => [...q.r0, ...q.r1]);
  let across: (q: { x: number; y: number; z: number }) => { a: number; b: number };
  if (plain.kind === "beam") {
    const len = Math.hypot(plain.end.x - plain.start.x, plain.end.y - plain.start.y) || 1;
    const n = { x: -(plain.end.y - plain.start.y) / len, y: (plain.end.x - plain.start.x) / len };
    across = (q) => ({ a: q.x * n.x + q.y * n.y, b: q.z });
  } else {
    const deg = plain.placement?.kind === "point" ? (plain.placement.rotationDeg ?? 0) : 0;
    const rad = (deg * Math.PI) / 180;
    across = (q) => ({ a: q.x * Math.cos(rad) + q.y * Math.sin(rad), b: -q.x * Math.sin(rad) + q.y * Math.cos(rad) });
  }
  const lo = (vs: readonly number[]) => (vs.length ? Math.min(...vs) : NaN);
  const span = (vs: readonly number[]) => (vs.length ? Math.max(...vs) - Math.min(...vs) : NaN);
  const flat: Flat[] = points.map(across);
  const [w, d] = plain.kind === "beam" ? [plain.widthMm, plain.depthMm] : [plain.size.x, plain.size.y];
  const bodyW = span(flat.map((q) => q.a));
  const bodyD = span(flat.map((q) => q.b));
  const sameBox = Math.abs(bodyW - (w ?? NaN)) <= NAMED_SIZE_MM && Math.abs(bodyD - (d ?? NaN)) <= NAMED_SIZE_MM;
  if (sameBox && sameArea(model.elements, plain, record.sectionOutline) && sameCentre(solid!, across, flat, record.sectionOutline, lo) && sameStiffness(solid!, across, record.sectionOutline)) return record;
  const { [key]: _name, ...values } = record.values ?? {};
  // A beam's own section name is read wherever its class's field is empty (weight, Properties, tags, the frame), so
  // it goes too: the beam is named by its size, which no catalogue row matches.
  if (record.kind === "beam") return { ...record, values, sectionName: `${Math.round(record.widthMm ?? 0)}×${Math.round(record.depthMm ?? 0)}` };
  return { ...record, values };
}

/** The named section's catalogue area (its measured volume over its length) is the outline's, within `NAMED_AREA_SHARE`. */
function sameArea(elements: Parameters<typeof measureElement>[0], plain: Beam | Column, outline: readonly SectionPoint[]): boolean {
  const m = measureElement(elements, plain)?.values;
  const volume = m?.["qto.volume"];
  const length = m?.["qto.length"];
  if (volume === undefined || length === undefined || !(length > 0)) return false;
  const catalogueMm2 = (volume / length) * 1e6;
  const ownMm2 = sectionProperties(counterClockwise(outline)).areaMm2;
  return Math.abs(catalogueMm2 - ownMm2) <= NAMED_AREA_SHARE * ownMm2;
}

function centreOfArea(points: readonly SectionPoint[]): { readonly x: number; readonly y: number } {
  const o = points[0]!;
  let a2 = 0;
  let x6 = 0;
  let y6 = 0;
  for (let i = 0; i < points.length; i++) {
    const p = { x: points[i]!.x - o.x, y: points[i]!.y - o.y };
    const q = { x: points[(i + 1) % points.length]!.x - o.x, y: points[(i + 1) % points.length]!.y - o.y };
    const c = p.x * q.y - q.x * p.y;
    a2 += c;
    x6 += (p.x + q.x) * c;
    y6 += (p.y + q.y) * c;
  }
  return { x: o.x + x6 / (3 * a2), y: o.y + y6 / (3 * a2) };
}

/** How far the named section's second moment of area over its area, about either axis through its centre, may be from the outline's, as a share of it. */
const NAMED_STIFFNESS_SHARE = 0.1;

/**
 * A straight body's second moments about its section's two axes through its centre, over its area (mm², the square
 * of its radius of gyration): the volume's second moments over its volume, which a sweep leaves the same. `across`
 * must be linear (it is: a turn, no shift). Each piece is convex, so tetrahedra from its middle cover it once; a mesh
 * uses signed volumes.
 */
function gyrationOfBody(solid: NonNullable<ReturnType<typeof elementSolid>>, across: (q: { x: number; y: number; z: number }) => Flat): { readonly ia: number; readonly ib: number } | null {
  // Relative to one corner of the body, so large site coordinates don't swamp the sums.
  const first = solid.mesh ? [solid.mesh.positions[0]!, solid.mesh.positions[1]!, solid.mesh.positions[2]!] : solid.pieces[0] ? [solid.pieces[0].r0[0]!.x, solid.pieces[0].r0[0]!.y, solid.pieces[0].r0[0]!.z] : null;
  if (!first) return null;
  const flat = (q: readonly number[]) => across({ x: q[0]! - first[0]!, y: q[1]! - first[1]!, z: q[2]! - first[2]! });
  let v = 0;
  let sa = 0;
  let sb = 0;
  let saa = 0;
  let sbb = 0;
  const tet = (o: readonly number[], p: readonly number[], q: readonly number[], w: readonly number[], abs: boolean) => {
    const ax = p[0]! - o[0]!, ay = p[1]! - o[1]!, az = p[2]! - o[2]!;
    const bx = q[0]! - o[0]!, by = q[1]! - o[1]!, bz = q[2]! - o[2]!;
    const cx = w[0]! - o[0]!, cy = w[1]! - o[1]!, cz = w[2]! - o[2]!;
    let t = (ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)) / 6;
    if (abs) t = Math.abs(t);
    const f = [o, p, q, w].map(flat);
    const suma = f.reduce((s, k) => s + k.a, 0);
    const sumb = f.reduce((s, k) => s + k.b, 0);
    v += t;
    sa += (t * suma) / 4;
    sb += (t * sumb) / 4;
    // Over a tetrahedron, the integral of a² is V/20 × (Σ aᵢ² + (Σ aᵢ)²).
    saa += (t / 20) * (f.reduce((s, k) => s + k.a * k.a, 0) + suma * suma);
    sbb += (t / 20) * (f.reduce((s, k) => s + k.b * k.b, 0) + sumb * sumb);
  };
  if (solid.mesh) {
    const pos = solid.mesh.positions;
    const at = (i: number) => [pos[3 * i]!, pos[3 * i + 1]!, pos[3 * i + 2]!];
    const o = at(0);
    for (let t = 0; t < solid.mesh.indices.length; t += 3) tet(o, at(solid.mesh.indices[t]!), at(solid.mesh.indices[t + 1]!), at(solid.mesh.indices[t + 2]!), false);
  } else {
    for (const piece of solid.pieces) {
      const ring0 = piece.r0.map((q) => [q.x, q.y, q.z]);
      const ring1 = piece.r1.map((q) => [q.x, q.y, q.z]);
      const all = [...ring0, ...ring1];
      const mid = [0, 1, 2].map((k) => all.reduce((sum, q) => sum + q[k]!, 0) / all.length);
      const n = ring0.length;
      for (let i = 1; i + 1 < n; i++) {
        tet(mid, ring0[0]!, ring0[i]!, ring0[i + 1]!, true);
        tet(mid, ring1[0]!, ring1[i]!, ring1[i + 1]!, true);
      }
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        tet(mid, ring0[i]!, ring0[j]!, ring1[j]!, true);
        tet(mid, ring0[i]!, ring1[j]!, ring1[i]!, true);
      }
    }
  }
  if (!(Math.abs(v) > 1e-9)) return null;
  return { ia: (saa - (sa * sa) / v) / v, ib: (sbb - (sb * sb) / v) / v };
}

/** The same for an outline: its second moments about its two axes through its centre, over its area, mm². */
function gyrationOfOutline(points: readonly SectionPoint[]): { readonly ia: number; readonly ib: number } {
  const across = sectionProperties(points.map((q) => ({ x: q.y, y: q.x })));
  const up = sectionProperties(points);
  return { ia: across.ixMm4 / across.areaMm2, ib: up.ixMm4 / up.areaMm2 };
}

/**
 * The named section is as stiff as the outline about both its axes (within `NAMED_STIFFNESS_SHARE`), so a cross or a
 * Z of an I's size, area and centre isn't taken for the I (the frame would give it the I's stiffness).
 */
function sameStiffness(solid: NonNullable<ReturnType<typeof elementSolid>>, across: (q: { x: number; y: number; z: number }) => Flat, outline: readonly SectionPoint[]): boolean {
  // Over the area, as the areas already agree (`sameArea`): the body's length then doesn't matter.
  const body = gyrationOfBody(solid, across);
  if (!body) return false;
  const own = gyrationOfOutline(outline);
  return [[body.ia, own.ia], [body.ib, own.ib]].every(([b, o]) => o! > 0 && Math.abs(b! - o!) <= NAMED_STIFFNESS_SHARE * o!);
}

/** The outline's centre of area sits where the named section's drawn body's does, each within its own box. */
function sameCentre(solid: NonNullable<ReturnType<typeof elementSolid>>, across: (q: { x: number; y: number; z: number }) => Flat, flat: readonly Flat[], outline: readonly SectionPoint[], lo: (vs: readonly number[]) => number): boolean {
  const c = centreOfBody(solid);
  if (!c) return false;
  const body = across(c);
  const bodyBox = { a: lo(flat.map((q) => q.a)), b: lo(flat.map((q) => q.b)), w: Math.max(...flat.map((q) => q.a)) - lo(flat.map((q) => q.a)), d: Math.max(...flat.map((q) => q.b)) - lo(flat.map((q) => q.b)) };
  const own = centreOfArea(outline);
  const box = sectionOutlineBox(outline);
  const share = (at: number, from: number, size: number) => (size > 0 ? (at - from) / size : NaN);
  const da = Math.abs(share(body.a, bodyBox.a, bodyBox.w) - share(own.x, box.minX, box.width));
  const db = Math.abs(share(body.b, bodyBox.b, bodyBox.d) - share(own.y, box.minY, box.depth));
  return da <= NAMED_CENTRE_SHARE && db <= NAMED_CENTRE_SHARE;
}
