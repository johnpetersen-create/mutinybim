// SPDX-License-Identifier: Apache-2.0
import {
  EPS_MM,
  levelKeyOf,
  mergeIntervals,
  pushTo,
  readBooleanValue,
  readNumberValue,
  readStringValue,
  retained,
  wallUnitAxes,
  type Elements,
  type Interval,
} from "../geometry";
import {
  componentPlanOutline,
  convexIntersectionArea,
  elementsOfKind,
  signedPolygonArea,
  type Component,
  type PartInstance,
  type Room,
  type Vec2,
  type Wall,
} from "@permitzip/bim-kernel";
import { elementShape } from "@permitzip/bim-pack/runtime";
import {
  CABINET_KINDS,
  CEILING_FINISHES,
  FIXTURE_KINDS,
  FLOORING_KINDS,
  INTERIOR_PARAM,
  type CabinetKind,
  type CeilingFinish,
  type FixtureKind,
  type FlooringKind,
} from "./parameters";

const WALL_ALIGN_COS = Math.cos((5 * Math.PI) / 180);
const WALL_PROXIMITY_TOL_MM = 150;
const CORNER_MATCH_TOL_MM = 250;

const DEDUCT_CABINET_KINDS: ReadonlySet<CabinetKind> = new Set([
  "base", "sink_base", "drawer_base", "corner_base", "tall_pantry", "island_base", "bath_vanity", "tub_shower",
]);
const DEDUCT_FIXTURE_KINDS: ReadonlySet<FixtureKind> = new Set(["tub", "shower"]);

export interface FootprintRecord {
  readonly element: Component | PartInstance;
  readonly levelKey: string;
  readonly outline: readonly Vec2[];
  readonly center: Vec2;
  readonly lengthMm: number;
  readonly depthMm: number;
  readonly rotationDeg: number;
  readonly cabinetKind: CabinetKind | undefined;
  readonly fixtureKind: FixtureKind | undefined;
  readonly deductExplicit: boolean | undefined;
  readonly doorCount: number;
  readonly drawerCount: number;
}

export interface WallFaceSpan {
  readonly wall: Wall;
  readonly start: number;
  readonly end: number;
}

export interface InteriorIndex {
  readonly levelElevByName: (name: string) => number | null;
  readonly rooms: readonly Room[];
  readonly wallsByLevel: ReadonlyMap<string, readonly Wall[]>;
  readonly footprintById: ReadonlyMap<string, FootprintRecord>;
  readonly footprintsByLevel: ReadonlyMap<string, readonly FootprintRecord[]>;
  readonly allFootprints: readonly FootprintRecord[];
}

const interiorIndexCache = new WeakMap<Elements, InteriorIndex>();

export const isCabinetKind = (v: string | undefined): v is CabinetKind =>
  v !== undefined && (CABINET_KINDS as readonly string[]).includes(v);
export const isFixtureKind = (v: string | undefined): v is FixtureKind =>
  v !== undefined && (FIXTURE_KINDS as readonly string[]).includes(v);
export const isFlooringKind = (v: string | undefined): v is FlooringKind =>
  v !== undefined && (FLOORING_KINDS as readonly string[]).includes(v);
export const isCeilingFinish = (v: string | undefined): v is CeilingFinish =>
  v !== undefined && (CEILING_FINISHES as readonly string[]).includes(v);

function buildFootprint(
  elements: Elements,
  el: Component | PartInstance,
  levelElevByName: (name: string) => number | null,
): FootprintRecord | null {
  if (!retained(el)) return null;
  if (el.kind === "part" && el.planned !== undefined) return null;
  const cabRaw = readStringValue(elements, el, INTERIOR_PARAM.cabinetKind);
  const fixRaw = readStringValue(elements, el, INTERIOR_PARAM.fixtureKind);
  const cabinetKind = isCabinetKind(cabRaw) ? cabRaw : undefined;
  const fixtureKind = isFixtureKind(fixRaw) ? fixRaw : undefined;
  const deductExplicit = readBooleanValue(elements, el, INTERIOR_PARAM.deductFromFlooring);
  const doorCount = Math.max(0, Math.round(readNumberValue(elements, el, INTERIOR_PARAM.doorCount) ?? 0));
  const drawerCount = Math.max(0, Math.round(readNumberValue(elements, el, INTERIOR_PARAM.drawerCount) ?? 0));

  let outline: readonly Vec2[];
  let center: Vec2;
  let lengthMm: number;
  let depthMm: number;
  if (el.kind === "component") {
    outline = componentPlanOutline(el);
    center = el.position;
    lengthMm = Math.max(0, el.size.x);
    depthMm = Math.max(0, el.size.y);
  } else {
    const shape = elementShape(elements, el, levelElevByName);
    if (!shape) return null;
    const { min, max } = shape.box;
    outline = [
      { x: min.x, y: min.y },
      { x: max.x, y: min.y },
      { x: max.x, y: max.y },
      { x: min.x, y: max.y },
    ];
    center = { x: (min.x + max.x) / 2, y: (min.y + max.y) / 2 };
    const dx = Math.max(0, max.x - min.x);
    const dy = Math.max(0, max.y - min.y);
    lengthMm = Math.max(dx, dy);
    depthMm = Math.min(dx, dy);
  }

  return {
    element: el,
    levelKey: levelKeyOf(elements, el),
    outline,
    center,
    lengthMm,
    depthMm,
    rotationDeg: el.rotationDeg,
    cabinetKind,
    fixtureKind,
    deductExplicit,
    doorCount,
    drawerCount,
  };
}

/** Per-model cached index built strictly from `elementsOfKind` (zero full-model scans). */
export function interiorIndexOf(elements: Elements): InteriorIndex {
  const cached = interiorIndexCache.get(elements);
  if (cached) return cached;

  const levels = elementsOfKind(elements, "level");
  const elevMap = new Map<string, number>();
  for (const l of levels) elevMap.set(l.name, l.elevationMm);
  const levelElevByName = (name: string): number | null => elevMap.get(name) ?? null;

  const rooms = elementsOfKind(elements, "room").filter((r) => retained(r)).sort((a, b) => a.id.localeCompare(b.id));
  const wallsByLevel = new Map<string, Wall[]>();
  for (const w of elementsOfKind(elements, "wall").sort((a, b) => a.id.localeCompare(b.id))) {
    if (!retained(w)) continue;
    pushTo(wallsByLevel, levelKeyOf(elements, w), w);
  }

  const footprintsByLevel = new Map<string, FootprintRecord[]>();
  const allFootprints: FootprintRecord[] = [];
  const candidates: Array<Component | PartInstance> = [
    ...elementsOfKind(elements, "component"),
    ...elementsOfKind(elements, "part"),
  ].sort((a, b) => a.id.localeCompare(b.id));
  for (const el of candidates) {
    const fp = buildFootprint(elements, el, levelElevByName);
    if (!fp) continue;
    allFootprints.push(fp);
    pushTo(footprintsByLevel, fp.levelKey, fp);
  }

  const footprintById = new Map<string, FootprintRecord>(allFootprints.map((fp) => [fp.element.id, fp]));
  const built: InteriorIndex = { footprintById, levelElevByName, rooms, wallsByLevel, footprintsByLevel, allFootprints };
  interiorIndexCache.set(elements, built);
  return built;
}

export function shouldDeductFromFlooring(fp: FootprintRecord): boolean {
  if (fp.deductExplicit !== undefined) return fp.deductExplicit;
  if (fp.cabinetKind !== undefined) return DEDUCT_CABINET_KINDS.has(fp.cabinetKind);
  if (fp.fixtureKind !== undefined) return DEDUCT_FIXTURE_KINDS.has(fp.fixtureKind);
  return false;
}

export function isWetFixture(fp: FootprintRecord): boolean {
  return fp.fixtureKind === "tub" || fp.fixtureKind === "shower" || fp.cabinetKind === "tub_shower";
}

export function roomClipAreaMm2(roomPieces: readonly (readonly Vec2[])[], ring: readonly Vec2[]): number {
  let area = 0;
  for (const piece of roomPieces) area += convexIntersectionArea(ring, piece);
  return area;
}

export function roomWallSpans(
  room: Room,
  walls: readonly Wall[],
): { readonly spans: readonly WallFaceSpan[]; readonly outsideCornerBeadMm: number } {
  const ring = room.outline;
  if (ring.length < 3) return { spans: [], outsideCornerBeadMm: 0 };
  const winding = signedPolygonArea(ring) >= 0 ? 1 : -1;
  const spansByWall = new Map<string, Interval[]>();
  const wallById = new Map<string, Wall>();

  for (let i = 0; i < ring.length; i++) {
    const p0 = ring[i];
    const p1 = ring[(i + 1) % ring.length];
    if (!p0 || !p1) continue;
    const edx = p1.x - p0.x;
    const edy = p1.y - p0.y;
    const eLen = Math.hypot(edx, edy);
    if (eLen <= EPS_MM) continue;
    const ex = edx / eLen;
    const ey = edy / eLen;

    for (const w of walls) {
      const { tangent: { x: wx, y: wy }, lengthMm: wLen } = wallUnitAxes(w);
      if (wLen <= EPS_MM) continue;
      if (Math.abs(ex * wx + ey * wy) < WALL_ALIGN_COS) continue;
      const midX = (p0.x + p1.x) / 2 - w.start.x;
      const midY = (p0.y + p1.y) / 2 - w.start.y;
      const perpDist = Math.abs(-wy * midX + wx * midY);
      if (perpDist > Math.max(0, w.thickness) / 2 + WALL_PROXIMITY_TOL_MM) continue;
      const t0 = (p0.x - w.start.x) * wx + (p0.y - w.start.y) * wy;
      const t1 = (p1.x - w.start.x) * wx + (p1.y - w.start.y) * wy;
      const s = Math.max(0, Math.min(t0, t1));
      const e = Math.min(wLen, Math.max(t0, t1));
      if (e - s <= EPS_MM) continue;
      wallById.set(w.id, w);
      pushTo(spansByWall, w.id, { start: s, end: e });
    }
  }

  const spans: WallFaceSpan[] = [];
  for (const [id, raw] of spansByWall) {
    const wall = wallById.get(id);
    if (!wall) continue;
    for (const { start, end } of mergeIntervals(raw)) spans.push({ wall, start, end });
  }

  let outsideCornerBeadMm = 0;
  for (let i = 0; i < ring.length; i++) {
    const prev = ring[(i - 1 + ring.length) % ring.length];
    const curr = ring[i];
    const next = ring[(i + 1) % ring.length];
    if (!prev || !curr || !next) continue;
    const l1 = Math.hypot(curr.x - prev.x, curr.y - prev.y);
    const l2 = Math.hypot(next.x - curr.x, next.y - curr.y);
    if (l1 <= EPS_MM || l2 <= EPS_MM) continue;
    const cross =
      winding * (((curr.x - prev.x) / l1) * ((next.y - curr.y) / l2) - ((curr.y - prev.y) / l1) * ((next.x - curr.x) / l2));
    if (cross >= -Math.sin((5 * Math.PI) / 180)) continue;
    let h = 0;
    for (const w of wallById.values()) {
      if (
        Math.hypot(curr.x - w.start.x, curr.y - w.start.y) <= CORNER_MATCH_TOL_MM ||
        Math.hypot(curr.x - w.end.x, curr.y - w.end.y) <= CORNER_MATCH_TOL_MM
      ) {
        h = Math.max(h, Math.max(0, w.height));
      }
    }
    outsideCornerBeadMm += h;
  }
  return { spans, outsideCornerBeadMm };
}
