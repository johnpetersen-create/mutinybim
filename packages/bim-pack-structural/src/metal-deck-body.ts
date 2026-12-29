// SPDX-License-Identifier: Apache-2.0
import { elementTypeValue, type ClassSolidsRow, type PlayValuesRow } from "@permitzip/bim-pack/runtime";
import { clipConvexHalfPlane, isConvexRing, signedPolygonArea, slabTop, type BimElement, type ModelState, type Vec2 } from "@permitzip/bim-kernel";
import { METAL_DECK_CLASS } from "./catalog";

/**
 * A metal deck's fluted section, so a section or a 3D view shows the sheet and not a plate. Ribs run along the span.
 * Only the 1 1/2 in wide-rib "B" shape is drawn; any other profile, a deck with a hole or a concave outline stays flat.
 * The dimensions are nominal values for that shape, not taken from a maker's drawing: compare them with the deck's
 * data sheet. They draw only; no load or check reads them.
 */
export const B_DECK = {
  pitchMm: 152.4,
  /** The flat that carries the roofing, the slope down, the flat that bears on the beams, the slope up. */
  topFlatMm: 88.9,
  webRunMm: 9.525,
  bottomFlatMm: 44.45,
} as const;

/** Design sheet thickness by gauge, mm (0.0295, 0.0358, 0.0474, 0.0598 in). */
const SHEET_MM: Readonly<Record<string, number>> = { "22": 0.749, "20": 0.909, "18": 1.204, "16": 1.519 };
/** Past this many folds a deck is drawn flat, so one enormous deck can't stall a view. */
const MOST_STRIPS = 6000;

/** Build closed strips in span coordinates (x along a rib, y across it). */
export function fluteMesh(outline: readonly Vec2[], spanDirectionDeg: number, topZ: (q: Vec2) => number, depthMm: number, sheetMm: number): { positionsMm: number[]; indices: number[] } | null {
  if (outline.length < 3 || !(depthMm > sheetMm && sheetMm > 0) || !Number.isFinite(depthMm) || !isConvexRing(outline)) return null;
  const area = signedPolygonArea(outline);
  if (!Number.isFinite(area) || Math.abs(area) < 1e-6) return null;
  const r = (spanDirectionDeg * Math.PI) / 180, c = Math.cos(r), sn = Math.sin(r);
  const ring = outline.map((v) => ({ x: v.x * c + v.y * sn, y: -v.x * sn + v.y * c }));
  if (area < 0) ring.reverse();
  const p0 = ring.reduce((min, q) => Math.min(min, q.y), Infinity);
  const p1 = ring.reduce((max, q) => Math.max(max, q.y), -Infinity);
  const { pitchMm, topFlatMm, webRunMm, bottomFlatMm } = B_DECK;
  const count = Math.ceil((p1 - p0 - 1e-6) / pitchMm);
  if (!Number.isFinite(count) || count * 4 > MOST_STRIPS) return null;
  const low = depthMm - sheetMm;
  // Offset across one rib, and how far its upper face sits under the deck's top there.
  const rib = [[0, 0], [topFlatMm, 0], [topFlatMm + webRunMm, low], [topFlatMm + webRunMm + bottomFlatMm, low], [pitchMm, 0]] as const;
  const positionsMm: number[] = [], indices: number[] = [];
  for (let iRib = 0; iRib < count; iRib++) {
    const start = p0 + iRib * pitchMm;
    for (let k = 1; k < rib.length; k++) {
      const [a, da] = rib[k - 1] ?? [0, 0], [b, db] = rib[k] ?? [0, 0];
      const lo = start + a, hi = Math.min(start + b, p1);
      if (hi - lo <= 1e-6) continue;
      const piece = clipConvexHalfPlane(clipConvexHalfPlane(ring, (q) => q.y - lo), (q) => hi - q.y);
      const n = piece.length;
      if (n < 3) continue;
      const base = positionsMm.length / 3;
      for (const under of [sheetMm, 0]) {
        for (const q of piece) {
          const xy = { x: q.x * c - q.y * sn, y: q.x * sn + q.y * c };
          const drop = da + ((db - da) * (q.y - (start + a))) / (b - a);
          positionsMm.push(xy.x, xy.y, topZ(xy) - drop - under);
        }
      }
      // The ring runs counterclockwise: the bottom faces down, the top up, the sides out.
      for (let i = 1; i + 1 < n; i++) indices.push(base, base + i + 1, base + i, base + n, base + n + i, base + n + i + 1);
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        indices.push(base + i, base + j, base + n + j, base + i, base + n + j, base + n + i);
      }
    }
  }
  return indices.length ? { positionsMm, indices } : null;
}

/** Only a supported flute is drawn. An unrecognised gauge uses the standard 22 gauge drawing. */
function fluteGauge(el: BimElement, elements: ModelState["elements"]): string | null {
  const profile = elementTypeValue(elements, el, "struct.deck_profile");
  if (typeof profile !== "string" || !/^1\.5\s*B$/i.test(profile.trim())) return null;
  const gauge = String(elementTypeValue(elements, el, "struct.deck_gauge") ?? "").trim();
  return Object.hasOwn(SHEET_MM, gauge) ? gauge : "22";
}

/** Regenerate the same profile in a walk without sending free text, loads or the capacity source. */
export const METAL_DECK_PLAY_VALUES: PlayValuesRow = {
  id: "structural.metal_deck",
  keys: [],
  forClass: {
    classId: METAL_DECK_CLASS,
    keys: ["struct.deck_profile", "struct.deck_gauge"],
    read(el, elements): Record<string, string> {
      if (el.kind !== "slab" || el.placement?.kind !== "area" || el.placement.holes?.length || el.placement.spanDirectionDeg === undefined) return {};
      const gauge = fluteGauge(el, elements);
      return gauge ? { "struct.deck_profile": "1.5B", "struct.deck_gauge": gauge } : {};
    },
  },
};

export const METAL_DECK_BODY: ClassSolidsRow = {
  classId: METAL_DECK_CLASS,
  label: "Metal deck profile",
  solids(el, ctx) {
    if (el.kind !== "slab" || el.placement?.kind !== "area" || el.placement.holes?.length) return null;
    const { spanDirectionDeg } = el.placement;
    const gauge = fluteGauge(el, ctx.elements);
    if (spanDirectionDeg === undefined || !gauge) return null;
    const top = slabTop(el);
    const { tilt } = top;
    const z = (q: Vec2): number => ctx.floorMm + top.topMm + (tilt ? tilt.rise.x * (q.x - tilt.at.x) + tilt.rise.y * (q.y - tilt.at.y) : 0);
    const mesh = fluteMesh(el.outline, spanDirectionDeg, z, el.thickness, SHEET_MM[gauge] ?? SHEET_MM["22"] ?? 0.749);
    return mesh && [{ shape: { form: "mesh", ...mesh, category: "structure", role: "architecture" } }];
  },
};
