import { areaConvexPieces, columnVerticalSpan, triangulateSimplePolygon, type BimElement, type ClassSolidPart, type ClassSolidsRow, type ConvexLoft, type Vec2 } from "@permitzip/bim-kernel";
import { elementTypeValue } from "@permitzip/bim-pack/runtime";
import { to } from "@permitzip/bim-units";
import { STRUCT_KEYS } from "./frame";
import { STRUCTURAL_MATERIAL } from "./materials";
import { sectionById } from "./sections";
import { precastSectionById, withFlangeWidth, type PrecastSection, type ProfilePoint } from "./sections-precast";

/**
 * Structural 3D & section solids (`kernel.class_solids`):
 * - Steel beams (`struct.beam_steel`): 3-part AISC wide-flange I-beam (top
 *   flange, web, bottom flange) using exact section dimensions from `sections.ts`.
 * - Steel columns (`struct.column_steel`): 3-part AISC wide-flange H-column
 *   spanning exact `columnVerticalSpan` (`topLevelId`/`topOffsetMm`/`height`)
 *   and rotated by `placement.rotationDeg`.
 * - Precast concrete beams (`struct.beam_precast`): the catalogue profile
 *   (`sections-precast.ts`: double tee, inverted tee, L-beam, rectangular
 *   beam, spandrel) extruded from the beam's start to its end as one closed
 *   triangle mesh, so 3D views shade it and sections cut its real outline.
 *   The mesh carries the same profile as convex pieces (`convex`), so clash
 *   checks test a double tee's flange and stems and leave its troughs open.
 * - Pad footings (`struct.footing_pad`): concrete pad footing prism extending
 *   below its top-of-footing elevation by `struct.footing_thickness_mm`
 *   (default 18" = 457.2 mm).
 * - Every other footing (`struct.footing`): the same prism, only from a stated
 *   `struct.footing_thickness_mm` (an imported footing states its file's depth).
 */

type Elements = Readonly<Record<string, BimElement>>;

/** A footing's thickness from its own or its type's value, mm; null when neither states a positive one. */
export function statedFootingThicknessMm(elements: Elements, el: BimElement): number | null {
  const raw = elementTypeValue(elements, el, "struct.footing_thickness_mm");
  return typeof raw === "number" && Number.isFinite(raw) && raw > 0 ? raw : null;
}

/** Shared by the pad footing solid, its field and its quantity: the stated thickness, else 18 in. */
export function footingThicknessMm(elements: Elements, el: BimElement): number {
  return statedFootingThicknessMm(elements, el) ?? 18 * 25.4;
}

function rotPoint(c: Vec2, dx: number, dy: number, cos: number, sin: number): Vec2 {
  return { x: c.x + dx * cos - dy * sin, y: c.y + dx * sin + dy * cos };
}

function rectPoly(c: Vec2, x0: number, x1: number, y0: number, y1: number, cos: number, sin: number): readonly Vec2[] {
  return [rotPoint(c, x0, y0, cos, sin), rotPoint(c, x1, y0, cos, sin), rotPoint(c, x1, y1, cos, sin), rotPoint(c, x0, y1, cos, sin)];
}

function sectionOf(elements: Elements, el: BimElement) {
  const v = elementTypeValue(elements, el, STRUCT_KEYS.section);
  if (typeof v === "string" && v.trim()) {
    const found = sectionById(v);
    if (found) return found;
  }
  if (el.kind === "beam" && el.sectionName.trim()) return sectionById(el.sectionName);
  return null;
}

export const STEEL_BEAM_BODY: ClassSolidsRow = {
  classId: "struct.beam_steel",
  label: "Wide-flange steel beam",
  solids(el, ctx) {
    if (el.kind !== "beam") return null;
    const dx = el.end.x - el.start.x;
    const dy = el.end.y - el.start.y;
    const len = Math.hypot(dx, dy);
    if (len < 1e-3) return null;
    const sec = sectionOf(ctx.elements, el);
    const depth = sec ? to(sec.depth, "mm") : 400;
    const bf = sec ? to(sec.flangeWidth, "mm") : 150;
    const tf = sec ? Math.max(10, to(sec.flangeThickness, "mm")) : 14;
    const tw = sec ? Math.max(8, to(sec.webThickness, "mm")) : 10;
    const p = el.placement?.kind === "line" ? el.placement : null;
    const startOff = p?.startOffsetMm ?? 0;
    const endOff = p?.endOffsetMm ?? 0;
    const vAlign = p?.vertical ?? "top";
    const zShift = vAlign === "bottom" ? depth : vAlign === "center" ? depth / 2 : 0;
    const zTopStart = ctx.floorMm + startOff + zShift;
    const zBotStart = zTopStart - depth;
    const dz = endOff - startOff;
    const ux = dx / len;
    const uy = dy / len;
    const tilt = Math.abs(dz) > 1e-6 ? { at: el.start, rise: { x: (dz / len) * ux, y: (dz / len) * uy } } : undefined;
    const nx = -uy;
    const ny = ux;
    const strip = (halfW: number): readonly Vec2[] => [
      { x: el.start.x + nx * halfW, y: el.start.y + ny * halfW },
      { x: el.end.x + nx * halfW, y: el.end.y + ny * halfW },
      { x: el.end.x - nx * halfW, y: el.end.y - ny * halfW },
      { x: el.start.x - nx * halfW, y: el.start.y - ny * halfW },
    ];
    const flangeOutline = strip(bf / 2);
    const webOutline = strip(tw / 2);
    const t = tilt ? { tilt0: tilt, tilt1: tilt } : {};
    const parts: ClassSolidPart[] = [
      {
        shape: {
          form: "prisms",
          category: "structure",
          role: "architecture",
          blocks: [
            { outline: flangeOutline, z0: zTopStart - tf, z1: zTopStart, ...t },
            { outline: webOutline, z0: zBotStart + tf, z1: zTopStart - tf, ...t },
            { outline: flangeOutline, z0: zBotStart, z1: zBotStart + tf, ...t },
          ],
        },
      },
    ];
    return parts;
  },
};

export const STEEL_COLUMN_BODY: ClassSolidsRow = {
  classId: "struct.column_steel",
  label: "Wide-flange steel column",
  solids(el, ctx) {
    if (el.kind !== "column") return null;
    const span = columnVerticalSpan(ctx.elements, el, ctx.floorMm);
    if (span.heightMm <= 0) return null;
    const c = el.position;
    const rad = el.placement?.kind === "point" && el.placement.rotationDeg ? (el.placement.rotationDeg * Math.PI) / 180 : 0;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const sec = sectionOf(ctx.elements, el);
    const dMm = sec ? to(sec.depth, "mm") : el.size.y;
    const bfMm = sec ? to(sec.flangeWidth, "mm") : el.size.x;
    const tfMm = sec ? Math.max(12, to(sec.flangeThickness, "mm")) : Math.min(24, dMm * 0.15);
    const twMm = sec ? Math.max(10, to(sec.webThickness, "mm")) : Math.min(18, bfMm * 0.12);
    const hx = bfMm / 2;
    const hy = dMm / 2;
    return [
      {
        shape: {
          form: "prisms",
          category: "structure",
          role: "architecture",
          blocks: [
            { outline: rectPoly(c, -hx, hx, hy - tfMm, hy, cos, sin), z0: span.baseZMm, z1: span.topZMm },
            { outline: rectPoly(c, -twMm / 2, twMm / 2, -hy + tfMm, hy - tfMm, cos, sin), z0: span.baseZMm, z1: span.topZMm },
            { outline: rectPoly(c, -hx, hx, -hy, -hy + tfMm, cos, sin), z0: span.baseZMm, z1: span.topZMm },
          ],
        },
      },
    ];
  },
};

/** The thickness a footing is drawn and measured at: a pad footing's (stated, else 18 in.), any other's stated one, else null. */
export function drawnFootingThicknessMm(elements: Elements, el: BimElement): number | null {
  return "classId" in el && el.classId === PAD_CLASS ? footingThicknessMm(elements, el) : statedFootingThicknessMm(elements, el);
}

const PAD_CLASS = "struct.footing_pad";

/** A footing's block: its plan size and turn, from its top of footing down by `thickMm`. */
function footingBlock(el: BimElement, floorMm: number, thickMm: number | null): readonly ClassSolidPart[] | null {
  if (el.kind !== "component" || thickMm === null) return null;
  const c = el.position;
  const rad = (el.rotationDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const hx = el.size.x / 2;
  const hy = el.size.y / 2;
  if (!(hx > 0) || !(hy > 0)) return null;
  const offMm = el.placement?.kind === "point" ? el.placement.offsetMm : 0;
  const topZ = floorMm + offMm;
  return [
    {
      shape: {
        form: "prism",
        category: "structure",
        role: "architecture",
        outline: rectPoly(c, -hx, hx, -hy, hy, cos, sin),
        z0: topZ - thickMm,
        z1: topZ,
      },
    },
  ];
}

export const PAD_FOOTING_BODY: ClassSolidsRow = {
  classId: "struct.footing_pad",
  label: "Concrete pad footing",
  solids: (el, ctx) => footingBlock(el, ctx.floorMm, footingThicknessMm(ctx.elements, el)),
};

/**
 * Every other footing (strip, combined, imported of any predefined type): the
 * same block, from a stated thickness only. One that states none keeps no body,
 * as before: the pad's 18 in. default is a pad's, not every footing's.
 */
export const FOOTING_BODY: ClassSolidsRow = {
  classId: "struct.footing",
  label: "Concrete footing",
  solids: (el, ctx) => footingBlock(el, ctx.floorMm, statedFootingThicknessMm(ctx.elements, el)),
};

/**
 * The precast section a member is (its own or its type's `struct.section`,
 * else a beam's section name), or null. A double tee with a `struct.flange_width`
 * is that tee at that width; a width the tee can't have reads as the catalogue
 * row (the kit refuses one before it is stored).
 */
export function precastSectionOf(elements: Elements, el: BimElement): PrecastSection | null {
  const v = elementTypeValue(elements, el, STRUCT_KEYS.section);
  const sec = typeof v === "string" && v.trim() ? precastSectionById(v) : el.kind === "beam" && el.sectionName.trim() ? precastSectionById(el.sectionName) : null;
  return sec ? withFlangeWidth(sec, elementTypeValue(elements, el, STRUCT_KEYS.flangeWidth)) : null;
}

/** World mm of a beam's top at each end: its level floor, its placement offsets and its vertical justification. */
export function beamTopZ(el: Extract<BimElement, { kind: "beam" }>, floorMm: number, depthMm: number): { readonly start: number; readonly end: number } {
  const p = el.placement?.kind === "line" ? el.placement : null;
  const vAlign = p?.vertical ?? "top";
  const zShift = vAlign === "bottom" ? depthMm : vAlign === "center" ? depthMm / 2 : 0;
  return { start: floorMm + (p?.startOffsetMm ?? 0) + zShift, end: floorMm + (p?.endOffsetMm ?? 0) + zShift };
}

/**
 * A cross-section (`profile`, counterclockwise, x across to the left of the
 * member, y up from its top) swept straight from `start` (top at `zStart`) to
 * `end` (top at `zEnd`), as a closed mesh. Each face has its own corners, so
 * 3D shading stays flat; the two end caps are the profile triangulated.
 */
export function extrudeProfile(profile: readonly ProfilePoint[], start: Vec2, end: Vec2, zStart: number, zEnd: number): { readonly positionsMm: number[]; readonly indices: number[] } | null {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const len = Math.hypot(dx, dy);
  if (len < 1e-3 || profile.length < 3) return null;
  const nx = -dy / len;
  const ny = dx / len;
  const at = (q: ProfilePoint, base: Vec2, z: number): readonly [number, number, number] => [base.x + nx * q.x, base.y + ny * q.x, z + q.y];
  const positionsMm: number[] = [];
  const indices: number[] = [];
  const vertex = (p: readonly [number, number, number]): number => {
    positionsMm.push(p[0], p[1], p[2]);
    return positionsMm.length / 3 - 1;
  };
  const n = profile.length;
  for (let i = 0; i < n; i++) {
    const a = profile[i]!;
    const b = profile[(i + 1) % n]!;
    const s0 = vertex(at(a, start, zStart));
    const s1 = vertex(at(b, start, zStart));
    const e1 = vertex(at(b, end, zEnd));
    const e0 = vertex(at(a, end, zEnd));
    indices.push(s0, s1, e1, s0, e1, e0);
  }
  // Triangulation returns original coordinates. Keep close profile corners
  // distinct even when a cut flange barely projects beyond its stem.
  const key = (q: { readonly x: number; readonly y: number }) => `${q.x},${q.y}`;
  const slot = new Map(profile.map((q, i) => [key(q), i] as const));
  const tris = triangulateSimplePolygon(profile.map((q) => ({ x: q.x, y: q.y })));
  const startCap = profile.map((q) => vertex(at(q, start, zStart)));
  const endCap = profile.map((q) => vertex(at(q, end, zEnd)));
  for (const [a, b, c] of tris) {
    const ia = slot.get(key(a));
    const ib = slot.get(key(b));
    const ic = slot.get(key(c));
    if (ia === undefined || ib === undefined || ic === undefined) continue;
    // Counterclockwise in (across, up) faces along the member: the end cap as is, the start cap reversed.
    indices.push(endCap[ia]!, endCap[ib]!, endCap[ic]!, startCap[ia]!, startCap[ic]!, startCap[ib]!);
  }
  return { positionsMm, indices };
}

/** Each profile's convex sections, worked out once per outline (a catalogue row, or a sized tee from its bounded cache). */
const CONVEX_SECTIONS = new WeakMap<readonly ProfilePoint[], readonly (readonly ProfilePoint[])[]>();

/** A profile split into convex sections that fill it once: a double tee's flange and each stem, an inverted tee's web and ledge band. */
export function convexSections(profile: readonly ProfilePoint[]): readonly (readonly ProfilePoint[])[] {
  const hit = CONVEX_SECTIONS.get(profile);
  if (hit) return hit;
  const out = areaConvexPieces(profile)
    .map((piece) => piece.filter((q, i) => {
      const prev = piece[(i + piece.length - 1) % piece.length]!;
      return Math.hypot(q.x - prev.x, q.y - prev.y) > 1e-6;
    }))
    .filter((piece) => piece.length >= 3);
  CONVEX_SECTIONS.set(profile, out);
  return out;
}

/**
 * The convex pieces of `extrudeProfile`'s body, for clash and clearance checks: each convex section of the profile,
 * swept the same way. Together they are the member exactly, so what hangs in a double tee's trough, between its stems,
 * is clear of it, and what crosses a stem is not.
 */
export function sweptConvexPieces(profile: readonly ProfilePoint[], start: Vec2, end: Vec2, zStart: number, zEnd: number): readonly ConvexLoft[] {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const len = Math.hypot(dx, dy);
  if (len < 1e-3 || profile.length < 3) return [];
  const nx = -dy / len;
  const ny = dx / len;
  const ring = (section: readonly ProfilePoint[], base: Vec2, z: number) => section.map((q) => ({ x: base.x + nx * q.x, y: base.y + ny * q.x, z: z + q.y }));
  return convexSections(profile).map((section) => ({ r0: ring(section, start, zStart), r1: ring(section, end, zEnd) }));
}

export const PRECAST_BEAM_BODY: ClassSolidsRow = {
  classId: "struct.beam_precast",
  label: "Precast concrete beam",
  solids(el, ctx) {
    if (el.kind !== "beam") return null;
    const sec = precastSectionOf(ctx.elements, el);
    if (!sec || sec.member !== "beam") return null;
    const z = beamTopZ(el, ctx.floorMm, to(sec.depth, "mm"));
    const mesh = extrudeProfile(sec.profile, el.start, el.end, z.start, z.end);
    if (!mesh) return null;
    // The convex pieces are the same section: clash checks test the flange and the stems, never a box over the troughs.
    const convex = sweptConvexPieces(sec.profile, el.start, el.end, z.start, z.end);
    return [{ shape: { form: "mesh", positionsMm: mesh.positionsMm, indices: mesh.indices, materialId: STRUCTURAL_MATERIAL.precastConcrete, convex, category: "structure", role: "architecture" } }];
  },
};

export const STRUCTURAL_BODIES: readonly ClassSolidsRow[] = [STEEL_BEAM_BODY, STEEL_COLUMN_BODY, PRECAST_BEAM_BODY, PAD_FOOTING_BODY, FOOTING_BODY];
