// SPDX-License-Identifier: Apache-2.0
import {
  elementsOfKind,
  isLiveElement,
  outlineAreaMm2,
  pointInPolygon as contains,
  pointSegmentDistanceMm,
  rectangleAxis,
  roomsOfSpace,
  spaceAreaM2,
  spaceOutlines,
  type BimElement,
  type ModelState,
  type Room,
  type Space,
  type Vec2,
} from "@permitzip/bim-kernel";
import { measureIn } from "@permitzip/bim-units";
import {
  CEILING_CONSTRUCTIONS,
  FIRE_SPRINKLER_DEFAULT_BASIS,
  FIRE_SPRINKLER_PARAM,
  HAZARD_CLASSES,
  type CeilingConstruction,
  type HazardClass,
} from "./ids";
import { listSprinklerHeads, type SprinklerHeadData } from "./heads";
import {
  effectiveSpacingLimits,
  ftToMm,
  m2ToFt2,
  mmToFt,
  mmToIn,
  sprinklerDischarge,
  type EffectiveSpacingLimits,
} from "./nfpa13";

const EPS_MM = 1; // 1 mm geometric tolerance

export type ClassifiedSpaceElement = Room | Space;

export interface SpaceHazardInfo {
  readonly elementId: string;
  readonly kind: "room" | "space";
  readonly number: string;
  readonly name: string;
  readonly levelId: string | null;
  readonly outline: readonly Vec2[];
  /** A space can follow several distinct rooms, without a synthetic outline spanning them. */
  readonly outlines?: readonly (readonly Vec2[])[];
  readonly areaSqM: number;
  readonly areaFt2: number;
  readonly hazardClass: HazardClass | null;
  readonly ceilingConstruction: CeilingConstruction;
  readonly protectionRequired: boolean;
  readonly hazardBasis: string;
  readonly limits: EffectiveSpacingLimits | null;
}

function asString(v: unknown): string | null {
  return typeof v === "string" && v.trim().length > 0 ? v.trim() : null;
}

function asPositiveNumber(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null;
}

function isHazardClass(v: string | null): v is HazardClass {
  return v !== null && (HAZARD_CLASSES as readonly string[]).includes(v);
}

function isCeilingConstruction(v: string | null): v is CeilingConstruction {
  return v !== null && (CEILING_CONSTRUCTIONS as readonly string[]).includes(v);
}

function polygonAreaSqM(outline: readonly Vec2[]): number {
  return outlineAreaMm2(outline) / 1e6;
}

export function spaceOutlineOf(el: ClassifiedSpaceElement): readonly Vec2[] {
  if (el.kind === "room") return el.outline;
  if (el.bounds.kind === "outline" || el.bounds.kind === "bounded") return el.bounds.outline;
  return [];
}

export function spaceAreaSqMOf(el: ClassifiedSpaceElement): number {
  if (el.kind === "room") return el.areaSqM > 0 ? el.areaSqM : polygonAreaSqM(el.outline);
  if (el.bounds.kind === "outline" || el.bounds.kind === "bounded") return polygonAreaSqM(el.bounds.outline);
  return 0;
}

export function resolveSpaceHazard(
  el: ClassifiedSpaceElement,
  levelIdByName?: ReadonlyMap<string, string>,
  elements?: ModelState["elements"],
): SpaceHazardInfo {
  const values = el.values ?? {};
  const rawHazard = asString(values[FIRE_SPRINKLER_PARAM.hazardClass]);
  const hazardClass = isHazardClass(rawHazard) ? rawHazard : null;
  const rawCeiling = asString(values[FIRE_SPRINKLER_PARAM.ceilingConstruction]);
  const ceilingConstruction: CeilingConstruction = isCeilingConstruction(rawCeiling) ? rawCeiling : "unobstructed";
  const densityOverride = asPositiveNumber(values[FIRE_SPRINKLER_PARAM.designDensityGpmFt2]);
  const remoteAreaOverride = asPositiveNumber(values[FIRE_SPRINKLER_PARAM.remoteAreaFt2]);
  const rawReq = values[FIRE_SPRINKLER_PARAM.protectionRequired];
  const protectionRequired = hazardClass === "unprotected_exempt" ? false : typeof rawReq === "boolean" ? rawReq : hazardClass !== null;
  const hazardBasis = asString(values[FIRE_SPRINKLER_PARAM.hazardBasis]) ?? FIRE_SPRINKLER_DEFAULT_BASIS;

  const outlines = el.kind === "space" && elements ? spaceOutlines(elements, el) : [spaceOutlineOf(el)];
  const outline = outlines[0] ?? [];
  const areaSqM = el.kind === "space" && elements ? spaceAreaM2(elements, el) ?? 0 : spaceAreaSqMOf(el);
  const areaFt2 = m2ToFt2(areaSqM);
  const partitionLevel = el.partition?.level;
  const resolvedFromPartition = partitionLevel ? (levelIdByName?.get(partitionLevel) ?? partitionLevel) : null;
  const levelId = el.kind === "space" ? (el.levelId ?? resolvedFromPartition) : resolvedFromPartition;

  const limits =
    hazardClass !== null && hazardClass !== "unprotected_exempt"
      ? effectiveSpacingLimits(hazardClass, ceilingConstruction, {
          densityGpmFt2: densityOverride,
          remoteAreaFt2: remoteAreaOverride,
        })
      : null;

  return {
    elementId: el.id,
    kind: el.kind,
    number: el.number,
    name: el.name,
    levelId,
    outline,
    outlines,
    areaSqM,
    areaFt2,
    hazardClass,
    ceilingConstruction,
    protectionRequired,
    hazardBasis,
    limits,
  };
}

/** Distance from point `p` to line segment `a`–`b`, in mm. */
export function pointToSegmentDistMm(p: Vec2, a: Vec2, b: Vec2): number {
  return pointSegmentDistanceMm(p, a, b);
}

export function pointInPolygon(p: Vec2, polygon: readonly Vec2[], epsMm = EPS_MM): boolean {
  return contains(p, polygon, epsMm);
}

export interface HeadPairDistance {
  readonly a: SprinklerHeadData;
  readonly b: SprinklerHeadData;
  readonly distanceMm: number;
  readonly distanceFt: number;
  readonly minimumFt?: number;
  readonly limits?: EffectiveSpacingLimits;
}

/**
 * Adjacent orthogonal/grid sprinkler pairs inside a room (relaxed Gabriel graph):
 * Two heads A and B are considered an adjacent spacing pair when no third head C subtends
 * an angle ∠ACB >= 80° (cos(∠ACB) <= cos(80°) ≈ 0.1736).
 * This yields exact branch-line and cross-line spacing edges (S and L) for both exact
 * rectangular grids and slightly armover-offset parallelograms while excluding false-positive diagonals.
 */
const DIAGONAL_COS_THRESHOLD = Math.cos((80 * Math.PI) / 180);

export function gabrielHeadPairs(heads: readonly SprinklerHeadData[]): readonly HeadPairDistance[] {
  const pairs: HeadPairDistance[] = [];
  const n = heads.length;
  for (let i = 0; i < n; i += 1) {
    const a = heads[i];
    if (!a) continue;
    for (let j = i + 1; j < n; j += 1) {
      const b = heads[j];
      if (!b) continue;
      const distMm = Math.hypot(b.position.x - a.position.x, b.position.y - a.position.y);
      let blocked = false;
      for (let k = 0; k < n; k += 1) {
        if (k === i || k === j) continue;
        const c = heads[k];
        if (!c) continue;
        const vax = a.position.x - c.position.x;
        const vay = a.position.y - c.position.y;
        const vbx = b.position.x - c.position.x;
        const vby = b.position.y - c.position.y;
        const la = Math.hypot(vax, vay);
        const lb = Math.hypot(vbx, vby);
        if (la <= 1e-6 || lb <= 1e-6) continue;
        const cosAngle = (vax * vbx + vay * vby) / (la * lb);
        if (cosAngle <= DIAGONAL_COS_THRESHOLD) {
          blocked = true;
          break;
        }
      }
      if (!blocked) {
        pairs.push({ a, b, distanceMm: distMm, distanceFt: mmToFt(distMm) });
      }
    }
  }
  return pairs;
}

export interface WallGapFinding {
  readonly kind: "too_far" | "too_close";
  readonly headId?: string;
  readonly headMark?: string;
  readonly point: Vec2;
  readonly distanceMm: number;
  readonly distanceFt: number;
  readonly distanceIn: number;
  readonly limitMm: number;
}

/**
 * Evaluate NFPA 13 wall-distance constraints for a room polygon:
 * 1. Minimum distance from any head to any wall edge >= 4 in. (102 mm), NFPA 13 §10.2.5.3.1.
 * 2. Maximum distance from walls <= S_max / 2 perpendicularly (NFPA 13 §10.2.5.2.1),
 *    by taking the union of covered wall intervals. A short gap between
 *    neighbouring intervals cannot disappear between sample points.
 */
export function evaluateWallDistances(
  outline: readonly Vec2[],
  heads: readonly SprinklerHeadData[],
  limits: EffectiveSpacingLimits,
): readonly WallGapFinding[] {
  if (outline.length < 3 || heads.length === 0) return [];
  const findings: WallGapFinding[] = [];
  const n = outline.length;

  // A sidewall sprinkler mounts on the closest wall. Its minimum clearance
  // concerns the other walls. A corner still needs the second wall checked.
  for (const h of heads) {
    let minEdgeDist = Infinity, nextEdgeDist = Infinity;
    for (let i = 0; i < n; i += 1) {
      const a = outline[i];
      const b = outline[(i + 1) % n];
      if (!a || !b) continue;
      const d = pointToSegmentDistMm(h.position, a, b);
      if (d < minEdgeDist) {
        nextEdgeDist = minEdgeDist;
        minEdgeDist = d;
      } else if (d < nextEdgeDist) nextEdgeDist = d;
    }
    if (h.headType === "sidewall") minEdgeDist = nextEdgeDist;
    if (minEdgeDist < limits.minWallDistanceMm - EPS_MM) {
      findings.push({
        kind: "too_close",
        headId: h.id,
        headMark: h.mark,
        point: h.position,
        distanceMm: minEdgeDist,
        distanceFt: mmToFt(minEdgeDist),
        distanceIn: mmToIn(minEdgeDist),
        limitMm: limits.minWallDistanceMm,
      });
    }
  }

  // Project the head onto each wall. Only heads close enough to that
  // wall can cover part of it. Each contributes a closed interval ± S/2.
  const wallMax = limits.maxWallDistanceMm;
  let worstTooFar: WallGapFinding | null = null;
  for (let i = 0; i < n; i++) {
    const a = outline[i], b = outline[(i + 1) % n];
    if (!a || !b) continue;
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    if (length <= EPS_MM) continue;
    const ux = (b.x - a.x) / length, uy = (b.y - a.y) / length;
    const projections = heads.map(({ position: p }) => ({
      along: (p.x - a.x) * ux + (p.y - a.y) * uy,
      normal: Math.abs((p.y - a.y) * ux - (p.x - a.x) * uy),
    }));
    const reach = wallMax + EPS_MM;
    const spans = projections.filter((p) => p.normal <= reach).sort((u, v) => u.along - v.along);
    let end = 0;
    let gap = 0, at = 0;
    for (const { along } of spans) {
      const start = Math.min(length, along - reach);
      if (start - end > gap) {
        gap = start - end;
        at = (start + end) / 2;
      }
      end = Math.max(end, along + reach);
      if (end >= length) break;
    }
    if (length - end > gap) {
      gap = length - end;
      at = (length + end) / 2;
    }
    if (gap <= 0) continue;
    const distanceMm = projections.reduce((best, p) =>
      Math.min(best, Math.max(p.normal, Math.abs(p.along - at))), Infinity);
    if (!worstTooFar || distanceMm > worstTooFar.distanceMm) {
      worstTooFar = {
        kind: "too_far",
        point: { x: a.x + ux * at, y: a.y + uy * at },
        distanceMm,
        distanceFt: mmToFt(distanceMm),
        distanceIn: mmToIn(distanceMm),
        limitMm: wallMax,
      };
    }
  }

  if (worstTooFar) findings.push(worstTooFar);
  return findings;
}

export interface SprinklerGridArea {
  readonly headId: string;
  readonly mark: string;
  readonly sFt: number;
  readonly lFt: number;
  readonly areaFt2: number;
  readonly densityFlowGpm: number;
  readonly requiredFlowGpm: number | null;
  readonly requiredPressurePsi: number | null;
}

/** Standard spray S × L on a complete rectangular grid. Use the larger
 * adjacent distance on each axis, doubling a head's end distance to a wall.
 * A staggered layout or a hole in the grid needs an individual check. */
function rectangularGrid(
  outline: readonly Vec2[], heads: readonly SprinklerHeadData[], limits: EffectiveSpacingLimits,
): { areas: SprinklerGridArea[]; neighbors: HeadPairDistance[] } | null {
  if (!heads.length || !rectangleAxis(outline) ||
    heads.some((h) => h.coverageType !== "standard" || h.responseType === "esfr" ||
      !h.headType || h.headType === "sidewall")) return null;
  const [a, b, , d] = outline;
  if (!a || !b || !d) return null;
  const axis = (end: Vec2) => {
    const length = Math.hypot(end.x - a.x, end.y - a.y);
    const points = heads.map((head, i) => ({
      i, at: ((head.position.x - a.x) * (end.x - a.x) + (head.position.y - a.y) * (end.y - a.y)) / length,
    })).sort((u, v) => u.at - v.at);
    const lines: number[] = [];
    const which: number[] = [];
    for (const { i, at } of points) {
      if (at - (lines.at(-1) ?? -Infinity) > EPS_MM) lines.push(at);
      which[i] = lines.length - 1;
    }
    const spans = lines.map((v, i) => mmToFt(Math.max(
      v - (lines[i - 1] ?? -v), (lines[i + 1] ?? 2 * length - v) - v,
    )));
    return { lines, which, spans };
  };
  const x = axis(b), y = axis(d);
  if (x.lines.length * y.lines.length !== heads.length) return null;
  const cells = new Map(heads.map((head, i) => [x.which[i] + ":" + y.which[i], head]));
  if (cells.size !== heads.length) return null;
  // On a complete rectangular layout, each head has at most two forward
  // neighbors. A cubic all-triples scan is unnecessary, and can hide a long
  // row interval next to a very closely spaced parallel row.
  const neighbors: HeadPairDistance[] = [];
  const areas: SprinklerGridArea[] = [];
  for (const [i, head] of heads.entries()) {
    const col = x.which[i], row = y.which[i];
    if (col === undefined || row === undefined) return null;
    for (const other of [cells.get((col + 1) + ":" + row), cells.get(col + ":" + (row + 1))]) {
      if (!other) continue;
      const distanceMm = Math.hypot(head.position.x - other.position.x, head.position.y - other.position.y);
      neighbors.push({ a: head, b: other, distanceMm, distanceFt: mmToFt(distanceMm) });
    }
    const sFt = x.spans[col], lFt = y.spans[row];
    if (sFt === undefined || lFt === undefined) return null;
    const areaFt2 = sFt * lFt;
    const densityFlowGpm = areaFt2 * limits.densityGpmFt2;
    const k = head.kFactor;
    const requiredPressurePsi = k === null ? null : Math.max(head.minPressurePsi, (densityFlowGpm / k) ** 2);
    areas.push({
      headId: head.id, mark: head.mark, sFt, lFt, areaFt2, densityFlowGpm, requiredPressurePsi,
      requiredFlowGpm: requiredPressurePsi === null || k === null ? null : measureIn(sprinklerDischarge(k, requiredPressurePsi), "gpm"),
    });
  }
  return { areas, neighbors };
}

export interface RoomCoverageEvaluation {
  readonly space: SpaceHazardInfo;
  readonly heads: readonly SprinklerHeadData[];
  readonly effectiveLimits: EffectiveSpacingLimits | null;
  readonly actualAreaPerHeadFt2: number | null;
  readonly maxAreaExceeded: boolean;
  readonly gridAreas: readonly SprinklerGridArea[];
  readonly governingAreaFt2: number | null;
  readonly overSpacedPairs: readonly HeadPairDistance[];
  readonly coldSolderPairs: readonly HeadPairDistance[];
  readonly wallFindings: readonly WallGapFinding[];
  readonly unprotected: boolean;
  readonly unprotectedOutlines: number;
  readonly missingHazardClass: boolean;
}

/** Per-model cached index of rooms/spaces and their contained sprinkler heads (`WeakMap` over immutable elements map). */
export interface SprinklerSpatialIndex {
  readonly heads: readonly SprinklerHeadData[];
  readonly spaces: readonly SpaceHazardInfo[];
  readonly headsBySpaceId: ReadonlyMap<string, readonly SprinklerHeadData[]>;
  readonly spaceByHeadId: ReadonlyMap<string, SpaceHazardInfo>;
  readonly evaluationsBySpaceId: ReadonlyMap<string, RoomCoverageEvaluation>;
}

const spatialIndexCache = new WeakMap<Readonly<Record<string, BimElement>>, SprinklerSpatialIndex>();

export function sprinklerSpatialIndexOf(model: Pick<ModelState, "elements">): SprinklerSpatialIndex {
  const hit = spatialIndexCache.get(model.elements);
  if (hit) return hit;

  const levelIdByName = new Map<string, string>();
  for (const lvl of elementsOfKind(model.elements, "level")) {
    if (!isLiveElement(lvl)) continue;
    levelIdByName.set(lvl.name, lvl.id);
    levelIdByName.set(lvl.id, lvl.id);
  }

  const heads = listSprinklerHeads(model);
  const spaces: SpaceHazardInfo[] = [];
  const followed = new Set<string>();
  for (const el of Object.values(model.elements)) {
    if (!isLiveElement(el)) continue;
    if (el.kind === "room" || el.kind === "space") {
      const info = resolveSpaceHazard(el, levelIdByName, model.elements);
      spaces.push(info);
      if (el.kind === "space" && info.hazardClass && el.bounds.kind === "rooms") {
        for (const room of roomsOfSpace(model.elements, el)) followed.add(room.id);
      }
    }
  }
  spaces.sort((a, b) => (a.number !== b.number ? a.number.localeCompare(b.number) : a.elementId.localeCompare(b.elementId)));

  const headsBySpaceId = new Map<string, SprinklerHeadData[]>();
  const spaceByHeadId = new Map<string, SpaceHazardInfo>();
  for (const sp of spaces) headsBySpaceId.set(sp.elementId, []);

  // Group spaces by level for fast lookup without scanning unrelated storeys.
  const spacesByLevel = new Map<string, SpaceHazardInfo[]>();
  for (const sp of spaces) {
    if (!sp.levelId || sp.outline.length < 3) continue;
    let list = spacesByLevel.get(sp.levelId);
    if (!list) {
      list = [];
      spacesByLevel.set(sp.levelId, list);
    }
    list.push(sp);
  }

  for (const head of heads) {
    const candidates = spacesByLevel.get(head.levelId) ?? [];
    for (const sp of candidates) {
      if ((sp.outlines ?? [sp.outline]).some((ring) => pointInPolygon(head.position, ring))) {
        headsBySpaceId.get(sp.elementId)?.push(head);
        // Room and space classifications are evaluated independently. Do not
        // let alphabetical order make a head disappear from the other host.
        const primary = spaceByHeadId.get(head.id);
        if (!primary || (!primary.hazardClass && sp.hazardClass)) spaceByHeadId.set(head.id, sp);
      }
    }
  }

  const evaluationsBySpaceId = new Map<string, RoomCoverageEvaluation>();
  for (const sp of spaces) {
    const roomHeads = headsBySpaceId.get(sp.elementId) ?? [];
    const evaluation = evaluateRoomCoverage(sp, roomHeads);
    const evalResult = followed.has(sp.elementId) && !sp.hazardClass && !sp.protectionRequired
      ? { ...evaluation, missingHazardClass: false } : evaluation;
    evaluationsBySpaceId.set(sp.elementId, evalResult);
  }

  const built: SprinklerSpatialIndex = {
    heads,
    spaces,
    headsBySpaceId,
    spaceByHeadId,
    evaluationsBySpaceId,
  };
  spatialIndexCache.set(model.elements, built);
  return built;
}

export function evaluateRoomCoverage(
  space: SpaceHazardInfo,
  heads: readonly SprinklerHeadData[],
): RoomCoverageEvaluation {
  if (space.outlines && space.outlines.length > 1) {
    const checks = space.outlines.map((outline) => {
      const areaSqM = polygonAreaSqM(outline);
      const local = { ...space, outline, outlines: [outline], areaSqM, areaFt2: m2ToFt2(areaSqM) };
      return evaluateRoomCoverage(local, heads.filter((h) => pointInPolygon(h.position, outline)));
    });
    const worst = checks.reduce<RoomCoverageEvaluation | undefined>((prior, item) => {
      if (!prior) return item;
      if (prior.maxAreaExceeded !== item.maxAreaExceeded) return item.maxAreaExceeded ? item : prior;
      return (item.governingAreaFt2 ?? 0) > (prior.governingAreaFt2 ?? 0) ? item : prior;
    }, undefined);
    return {
      space, heads,
      effectiveLimits: worst?.effectiveLimits ?? space.limits,
      actualAreaPerHeadFt2: heads.length ? space.areaFt2 / heads.length : null,
      maxAreaExceeded: worst?.maxAreaExceeded ?? false,
      gridAreas: checks.flatMap((item) => item.gridAreas),
      governingAreaFt2: worst?.governingAreaFt2 ?? null,
      overSpacedPairs: checks.flatMap((c) => c.overSpacedPairs),
      coldSolderPairs: checks.flatMap((c) => c.coldSolderPairs),
      wallFindings: checks.flatMap((c) => c.wallFindings),
      unprotected: checks.some((c) => c.unprotected),
      unprotectedOutlines: checks.filter((c) => c.unprotected).length,
      missingHazardClass: checks.some((c) => c.missingHazardClass),
    };
  }
  const missingHazardClass = space.hazardClass === null && (heads.length > 0 || space.protectionRequired);
  const unprotected =
    space.hazardClass !== null &&
    space.hazardClass !== "unprotected_exempt" &&
    space.protectionRequired &&
    heads.length === 0;

  let effectiveLimits = space.limits;
  if (effectiveLimits && heads.length > 0) {
    // A stricter listed head still governs when its neighbour is unlisted.
    // Standard spray listings do not relax the hazard-class limits.
    let listedArea = Infinity, listedSpacing = Infinity;
    for (const head of heads) {
      const extended = head.coverageType === "extended";
      const area = head.listedMaxAreaFt2 ?? effectiveLimits.maxAreaFt2;
      const spacing = head.listedMaxSpacingFt ?? effectiveLimits.maxSpacingFt;
      const sidewall = head.headType === "sidewall" && !extended
        ? space.hazardClass === "light" ? 14 : space.hazardClass?.startsWith("ordinary") ? 10 : Infinity
        : Infinity;
      listedArea = Math.min(listedArea, area, extended ? Infinity : effectiveLimits.maxAreaFt2);
      listedSpacing = Math.min(listedSpacing, spacing, sidewall, extended ? Infinity : effectiveLimits.maxSpacingFt);
    }
    if (listedArea !== effectiveLimits.maxAreaFt2 || listedSpacing !== effectiveLimits.maxSpacingFt) {
      effectiveLimits = effectiveSpacingLimits(effectiveLimits.hazardClass, effectiveLimits.ceilingConstruction, {
        listedMaxAreaFt2: listedArea,
        listedMaxSpacingFt: listedSpacing,
        densityGpmFt2: effectiveLimits.densityGpmFt2,
        remoteAreaFt2: effectiveLimits.remoteAreaFt2,
      });
    }
  }

  const actualAreaPerHeadFt2 = heads.length > 0 && space.areaFt2 > 0 ? space.areaFt2 / heads.length : null;
  const grid = effectiveLimits ? rectangularGrid(space.outline, heads, effectiveLimits) : null;
  const gridAreas = grid?.areas ?? [];
  const governingAreaFt2 = gridAreas.length
    ? gridAreas.reduce((worst, item) => Math.max(worst, item.areaFt2), 0)
    : actualAreaPerHeadFt2;
  const maxAreaExceeded = effectiveLimits !== null && governingAreaFt2 !== null &&
    governingAreaFt2 > effectiveLimits.maxAreaFt2 + 1e-8;

  // Sweep the short-range pairs, including diagonals, independently of
  // the row-spacing check. This also catches coincident heads.
  const coldSolderPairs: HeadPairDistance[] = [];
  if (effectiveLimits && heads.length >= 2) {
    const sorted = [...heads].sort((a, b) => a.position.x - b.position.x);
    const searchMm = Math.max(ftToMm(8), effectiveLimits.minSpacingMm);
    for (let i = 0; i < sorted.length; i += 1) {
      const a = sorted[i];
      if (!a) continue;
      for (let j = i + 1; j < sorted.length; j += 1) {
        const b = sorted[j];
        if (!b) continue;
        if (b.position.x - a.position.x > searchMm) break;
        if (Math.abs(b.position.y - a.position.y) > searchMm) continue;
        const dMm = Math.hypot(b.position.x - a.position.x, b.position.y - a.position.y);
        const minimumFt = a.coverageType === "extended" || b.coverageType === "extended" ? 8 : effectiveLimits.minSpacingFt;
        if (dMm < ftToMm(minimumFt) - EPS_MM) {
          coldSolderPairs.push({ a, b, distanceMm: dMm, distanceFt: mmToFt(dMm), minimumFt });
        }
      }
    }
  }

  // For non-grid layouts, fall back to the geometric neighbor screen.
  const overSpacedPairs: HeadPairDistance[] = [];
  if (effectiveLimits && heads.length >= 2) {
    for (const pair of grid?.neighbors ?? gabrielHeadPairs(heads)) {
      if (pair.distanceMm > effectiveLimits.maxSpacingMm + EPS_MM) {
        overSpacedPairs.push({ ...pair, limits: effectiveLimits });
      }
    }
  }

  const wallFindings =
    effectiveLimits && heads.length > 0 && space.outline.length >= 3
      ? evaluateWallDistances(space.outline, heads, effectiveLimits)
      : [];

  return {
    space,
    heads,
    effectiveLimits,
    actualAreaPerHeadFt2,
    maxAreaExceeded,
    gridAreas,
    governingAreaFt2,
    overSpacedPairs,
    coldSolderPairs,
    wallFindings,
    unprotected,
    unprotectedOutlines: unprotected ? 1 : 0,
    missingHazardClass,
  };
}
