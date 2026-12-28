// SPDX-License-Identifier: Apache-2.0
import { distanceToOutline, pointInPolygon, type Vec2 } from "@permitzip/bim-kernel";
import type { LateralDiaphragmSpec, LateralLoads, LateralSettings } from "./lateral-settings";
import { LB_N, PSF_N_PER_MM2 } from "./lateral-demand";
import { perpRange, shapeArea, type DiaphragmShape, type LateralDirection } from "./lateral-geometry";

/**
 * Story forces worked out from the model's sizes and the pressures, weights and
 * coefficients the engineer states. No pressure, coefficient or weight is
 * looked up or defaulted: the loading standard's tables and maps are not here.
 *
 * - Wind: a stated net pressure (windward and leeward together) on the
 *   building's projected face. A diaphragm takes the wall from halfway down to
 *   the diaphragm or the wall base below it, to halfway up to the diaphragm
 *   above; a roof takes its own projected height as well. The face is measured
 *   in strips, so an uneven roof or a lower floor under part of it counts where
 *   it is. A diaphragm that stands behind another is not taken as sheltered.
 * - Seismic: the stated coefficient times the weight of the diaphragms (a
 *   stated weight per square foot of plan) and of the walls standing between
 *   them, half up and half down. The base shear is shared by weight times
 *   height to the stated exponent.
 */

const STRIPS = 480;
const DEPTH = 48;
/** A wall's top or base this far from a diaphragm belongs to it. */
const ZONE_MM = 600;

export interface StoryDiaphragm {
  readonly id: string;
  readonly kind: "floor" | "roof";
  /** Where it stands, mm above project zero. */
  readonly z: number;
  readonly shape: DiaphragmShape;
  /** A roof's top at a plan point, mm above project zero. */
  readonly topAt?: (p: { readonly x: number; readonly y: number }) => number | null;
}

export interface StoryWall {
  readonly id: string;
  readonly at: { readonly x: number; readonly y: number };
  readonly baseZ: number;
  readonly topZ: number;
  /** Its face less its openings. */
  readonly areaMm2: number;
}

export interface StoryForce {
  readonly diaphragm: string;
  readonly direction: LateralDirection;
  readonly kind: "wind" | "seismic";
  readonly lb: number;
  /** How it was worked out, in words. */
  readonly how: string;
}

const PSF_FT2 = 304.8 * 304.8;
const ft2 = (mm2: number): string => `${Math.round(mm2 / PSF_FT2)} sq ft`;

const covers = (d: StoryDiaphragm, dir: LateralDirection, c: number): boolean => { const [a, b] = perpRange(d.shape, dir); return c > a && c < b; };
// The edge allowance is a fallback. At the same elevation an actual carrier
// takes precedence over a neighbour whose edge is merely within reach.
function planGap({ shape }: StoryDiaphragm, p: Vec2): number {
  if (!pointInPolygon(p, shape.outline)) return distanceToOutline(p, shape.outline);
  for (const hole of shape.holes) if (pointInPolygon(p, hole)) return distanceToOutline(p, hole);
  return 0;
}

/** The projected face a diaphragm takes from wind along `dir`: wall and roof, mm². */
export function windFace(d: StoryDiaphragm, all: readonly StoryDiaphragm[], baseZ: number, dir: LateralDirection): { readonly wall: number; readonly roof: number } {
  const [c0, c1] = perpRange(d.shape, dir);
  const [a0, a1] = perpRange(d.shape, dir === "x" ? "y" : "x");
  const w = (c1 - c0) / STRIPS;
  let wall = 0;
  let roof = 0;
  for (let i = 0; i < STRIPS; i++) {
    const c = c0 + (i + 0.5) * w;
    const others = all.filter((o) => o.id !== d.id && covers(o, dir, c));
    const below = Math.max(baseZ, ...others.filter((o) => o.z < d.z - ZONE_MM).map((o) => o.z));
    const above = Math.min(Infinity, ...others.filter((o) => o.z > d.z + ZONE_MM).map((o) => o.z));
    wall += w * Math.max(0, d.z - below) / 2;
    if (d.kind === "floor") { if (above < Infinity) wall += w * (above - d.z) / 2; continue; }
    let top = d.z;
    for (let k = 0; k <= DEPTH; k++) {
      const a = a0 + ((a1 - a0) * k) / DEPTH;
      top = Math.max(top, d.topAt?.(dir === "x" ? { x: a, y: c } : { x: c, y: a }) ?? d.z);
    }
    roof += w * (top - d.z);
  }
  return { wall, roof };
}

/** The diaphragms a wall's top and base hang from: half its weight goes to each. None for a wall that stands elsewhere. */
export function wallCarriers(diaphragms: readonly StoryDiaphragm[], w: Pick<StoryWall, "at" | "baseZ" | "topZ">, onTie?: (ids: string[]) => void): readonly string[] {
  return [w.topZ, w.baseZ].flatMap((z) => {
    let height = Infinity, gap = Infinity;
    const best: string[] = [];
    for (const d of diaphragms) {
      const dz = Math.abs(d.z - z);
      if (!Number.isFinite(dz) || dz > ZONE_MM || dz > height) continue;
      const distance = planGap(d, w.at);
      if (!Number.isFinite(distance) || distance > ZONE_MM || (dz === height && distance > gap)) continue;
      if (dz < height || distance < gap) best.length = 0;
      height = dz;
      gap = distance;
      best.push(d.id);
    }
    if (best.length > 1) {
      best.sort((a, b) => a.localeCompare(b));
      onTie?.(best);
    }
    return best.slice(0, 1);
  });
}

/** The weight at each diaphragm and what of it the walls are, N. */
export function seismicWeights(diaphragms: readonly StoryDiaphragm[], walls: readonly StoryWall[], s: NonNullable<LateralLoads["seismic"]>, onTie?: (wall: string, ids: string[]) => void): ReadonlyMap<string, { readonly total: number; readonly walls: number }> {
  const wallN = new Map<string, number>();
  for (const w of s.wallPsf === undefined ? [] : walls) {
    const half = (w.areaMm2 * (s.wallPsf ?? 0) * PSF_N_PER_MM2) / 2;
    for (const id of wallCarriers(diaphragms, w, (ids) => onTie?.(w.id, ids))) wallN.set(id, (wallN.get(id) ?? 0) + half);
  }
  return new Map(diaphragms.map((d) => {
    const own = shapeArea(d.shape).area * (d.kind === "roof" ? s.roofPsf : s.floorPsf) * PSF_N_PER_MM2;
    const by = wallN.get(d.id) ?? 0;
    return [d.id, { total: own + by, walls: by }];
  }));
}

export function storyForces(input: { readonly loads: LateralLoads; readonly diaphragms: readonly StoryDiaphragm[]; readonly walls: readonly StoryWall[]; readonly baseZ: number }): { readonly forces: readonly StoryForce[]; readonly findings: readonly { readonly code: string; readonly severity: "error" | "warning"; readonly ids: readonly string[]; readonly message: string }[] } {
  const { loads, diaphragms, walls, baseZ } = input;
  const forces: StoryForce[] = [];
  const findings: { code: string; severity: "error" | "warning"; ids: string[]; message: string }[] = [];
  const top = [...diaphragms].sort((a, b) => b.z - a.z)[0];
  if (top && !diaphragms.some((d) => d.kind === "roof")) findings.push({ code: "loads-no-roof", severity: "warning", ids: [top.id], message: `No roof is listed as a diaphragm: the wind and weight above ${top.id} are in no story force. List the roof.` });
  for (const dir of ["x", "y"] as const) {
    const p = loads.wind?.[dir];
    if (!loads.wind || !p) continue;
    for (const d of diaphragms) {
      const face = windFace(d, diaphragms, baseZ, dir);
      const lb = ((face.wall * p.wallPsf + face.roof * p.roofPsf) * PSF_N_PER_MM2) / LB_N;
      forces.push({ diaphragm: d.id, direction: dir, kind: "wind", lb, how: `Worked out: ${p.wallPsf} psf on ${ft2(face.wall)} of wall${d.kind === "roof" ? `, ${p.roofPsf} psf on ${ft2(face.roof)} of roof` : ""}. ${loads.wind.source}` });
    }
  }
  const s = loads.seismic;
  if (s && diaphragms.length) {
    const weights = seismicWeights(diaphragms, walls, s, (wall, ids) => {
      findings.push({ code: "loads-ambiguous-carrier", severity: "warning", ids: [wall, ...ids], message: `Wall ${wall} has equally close diaphragms. Its end weight was counted once on ${ids[0]}. Verify which diaphragm carries it.` });
    });
    const total = [...weights.values()].reduce((a, w) => a + w.total, 0);
    const share = (d: StoryDiaphragm) => (weights.get(d.id)?.total ?? 0) * Math.max(0, d.z - baseZ) ** s.k;
    const sum = diaphragms.reduce((a, d) => a + share(d), 0);
    if (!(sum > 0)) findings.push({ code: "loads-no-height", severity: "error", ids: diaphragms.map((d) => d.id), message: "No listed diaphragm stands above the walls' base with any weight: the seismic force can't be shared." });
    else for (const d of diaphragms) {
      const lb = (s.cs * total * share(d)) / sum / LB_N;
      const w = weights.get(d.id);
      for (const dir of ["x", "y"] as const) forces.push({ diaphragm: d.id, direction: dir, kind: "seismic", lb, how: `Worked out: ${Math.round((100 * share(d)) / sum)}% of ${s.cs} x ${Math.round(total / LB_N)} lb, by weight (${Math.round((w?.total ?? 0) / LB_N)} lb here) and height, k ${s.k}. ${s.source}` });
    }
  }
  return { forces, findings };
}

/** The settings with each worked-out force where the engineer stated none. */
export function withStoryForces(settings: LateralSettings, forces: readonly StoryForce[]): LateralSettings {
  if (!forces.length) return settings;
  const at = (id: string, dir: LateralDirection, kind: "wind" | "seismic") => forces.find((f) => f.diaphragm === id && f.direction === dir && f.kind === kind);
  const diaphragms = settings.diaphragms.map((d): LateralDiaphragmSpec => {
    const way = (dir: LateralDirection) => {
      const stated = d.forces[dir];
      const wind = stated?.wind ?? toStated(at(d.id, dir, "wind"));
      const seismic = stated?.seismic ?? toStated(at(d.id, dir, "seismic"));
      return wind || seismic ? { ...(wind ? { wind } : {}), ...(seismic ? { seismic } : {}) } : undefined;
    };
    const x = way("x");
    const y = way("y");
    return { ...d, forces: { ...(x ? { x } : {}), ...(y ? { y } : {}) } };
  });
  return { ...settings, diaphragms };
}
// Keep fractional demand through distribution. Normalize only conversion noise here.
const toStated = (f: StoryForce | undefined) => (f ? { lb: Math.round(f.lb * 1e6) / 1e6, source: f.how } : undefined);
