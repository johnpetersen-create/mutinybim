// SPDX-License-Identifier: Apache-2.0
import {
  clipConvexHalfPlane,
  lengthText,
  signedPolygonArea,
  unitSystemOf,
  type Vec2,
  type Wall,
} from "@permitzip/bim-kernel";
import type { RuleContext } from "@permitzip/bim-pack/runtime";
import { INTERIOR_LINT, type CabinetKind, type FixtureKind } from "./parameters";
import { EPS_MM, levelKeyOf, retained, wallUnitAxes } from "../geometry";
import { RESIDENTIAL_PACK_ID } from "../ids";
import { type ScreeningRule, emitFinding, IN_MM } from "../shared";
import { interiorIndexOf, type FootprintRecord } from "./takeoff";

const DEFAULT_SIDE_CENTERLINE_IN = 15;
const DEFAULT_FRONT_CLEAR_IN = 21;
const DEFAULT_MIN_AISLE_IN = 36;
const RECOMMENDED_SINGLE_COOK_AISLE_IN = 42;
const BACK_WALL_TOL_MM = 25;
const PARALLEL_COS = Math.cos((15 * Math.PI) / 180);
const MIN_AISLE_OVERLAP_MM = 150;

const FLOOR_KITCHEN_CABINETS: ReadonlySet<CabinetKind> = new Set([
  "base", "sink_base", "drawer_base", "corner_base", "tall_pantry", "island_base", "appliance_floor",
]);
const FLOOR_KITCHEN_FIXTURES: ReadonlySet<FixtureKind> = new Set(["range", "refrigerator", "dishwasher"]);

function ruleNumParam(ctx: RuleContext, name: string, fallback: number): number {
  const raw: unknown = ctx.params?.[name];
  return typeof raw === "number" && Number.isFinite(raw) && raw > 0 ? raw : fallback;
}

function axesOf(rotationDeg: number): { readonly right: Vec2; readonly front: Vec2 } {
  const rad = (rotationDeg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  // Local +x = width axis ("right"), local +y = forward/facing direction ("front").
  return { right: { x: c, y: s }, front: { x: -s, y: c } };
}

function toLocal(pt: Vec2, origin: Vec2, right: Vec2, front: Vec2): Vec2 {
  const dx = pt.x - origin.x;
  const dy = pt.y - origin.y;
  return { x: dx * right.x + dy * right.y, y: dx * front.x + dy * front.y };
}

function wallOutline(wall: Wall): readonly Vec2[] | null {
  const { normal, lengthMm } = wallUnitAxes(wall);
  if (lengthMm <= EPS_MM) return null;
  const halfT = Math.max(0, wall.thickness) / 2;
  const nx = normal.x * halfT;
  const ny = normal.y * halfT;
  return [
    { x: wall.start.x - nx, y: wall.start.y - ny },
    { x: wall.end.x - nx, y: wall.end.y - ny },
    { x: wall.end.x + nx, y: wall.end.y + ny },
    { x: wall.start.x + nx, y: wall.start.y + ny },
  ];
}

function clipToRect(ring: readonly Vec2[], xMin: number, xMax: number, yMin: number, yMax: number): readonly Vec2[] {
  let out = clipConvexHalfPlane(ring, (p) => p.y - yMin);
  out = clipConvexHalfPlane(out, (p) => yMax - p.y);
  out = clipConvexHalfPlane(out, (p) => p.x - xMin);
  out = clipConvexHalfPlane(out, (p) => xMax - p.x);
  return out;
}

function localBoxOf(fp: FootprintRecord, origin: Vec2, right: Vec2, front: Vec2): {
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
} {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const pt of fp.outline) {
    const l = toLocal(pt, origin, right, front);
    if (l.x < minX) minX = l.x;
    if (l.x > maxX) maxX = l.x;
    if (l.y < minY) minY = l.y;
    if (l.y > maxY) maxY = l.y;
  }
  return { minX, maxX, minY, maxY };
}

/** Use the lint engine's plan indexes before testing rotated clearances.
 * Components can be absent from the clash index. Parts and walls use body boxes. */
function neighbors(ctx: RuleContext, subject: FootprintRecord, clearanceMm: number) {
  const elements = ctx.model.elements;
  const index = interiorIndexOf(elements);
  const { center, outline, levelKey } = subject;
  const radius = Math.max(...outline.map((p) => Math.hypot(p.x - center.x, p.y - center.y))) + Math.SQRT2 * clearanceMm;
  const min = { x: center.x - radius, y: center.y - radius };
  const max = { x: center.x + radius, y: center.y + radius };
  const ids = new Set<string>(ctx.componentsNear(min, max).map((component) => component.id));
  const walls: Wall[] = [];
  for (const body of ctx.bodiesNear({ min: { ...min, z: -Infinity }, max: { ...max, z: Infinity } })) {
    if (body.elementId === null) continue;
    const el = elements[body.elementId];
    if (el?.kind === "wall" && retained(el) && levelKeyOf(elements, el) === levelKey) walls.push(el);
    if (el?.kind === "part") ids.add(el.id);
  }
  const items: FootprintRecord[] = [];
  for (const id of ids) {
    const fp = index.footprintById.get(id);
    if (fp?.levelKey === levelKey) items.push(fp);
  }
  return { walls, items };
}

function minAbsXOf(poly: readonly Vec2[]): number {
  let best = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    if (!a || !b) continue;
    if ((a.x <= 0 && b.x >= 0) || (b.x <= 0 && a.x >= 0)) return 0;
    best = Math.min(best, Math.abs(a.x), Math.abs(b.x));
  }
  return best;
}

function isKitchenFloorFace(fp: FootprintRecord): boolean {
  if (fp.cabinetKind !== undefined) return FLOOR_KITCHEN_CABINETS.has(fp.cabinetKind);
  if (fp.fixtureKind !== undefined) return FLOOR_KITCHEN_FIXTURES.has(fp.fixtureKind);
  return false;
}

export const BATH_FIXTURE_CLEARANCE_RULE: ScreeningRule = {
  id: INTERIOR_LINT.bathFixtureClearance,
  version: 1,
  pack: RESIDENTIAL_PACK_ID,
  severity: "warning",
  title: "Toilet lacks minimum side centerline or front clearance (IRC R307.1 / P2705.1 screening)",
  scope: "element",
  kinds: ["part", "component"],
  reads: ["wall", "part", "component", "element_type", "part_type", "level"],
  params: {
    min_side_centerline_in: {
      type: "number",
      default: DEFAULT_SIDE_CENTERLINE_IN,
      unit: "in",
      min: 1,
      description: "Minimum clearance from toilet centerline to adjacent side wall, vanity, tub, or fixture.",
    },
    min_front_clear_in: {
      type: "number",
      default: DEFAULT_FRONT_CLEAR_IN,
      unit: "in",
      min: 1,
      description: "Minimum clear space in front of the toilet bowl.",
    },
  },
  run(ctx, el, screened) {
    const elements = ctx.model.elements;
    const index = interiorIndexOf(elements);
    const toilet = index.footprintById.get(el.id);
    if (!toilet || toilet.fixtureKind !== "toilet") return;
    screened?.();

    const minSideMm = ruleNumParam(ctx, "min_side_centerline_in", DEFAULT_SIDE_CENTERLINE_IN) * IN_MM;
    const minFrontMm = ruleNumParam(ctx, "min_front_clear_in", DEFAULT_FRONT_CLEAR_IN) * IN_MM;
    const { right, front } = axesOf(toilet.rotationDeg);
    const selfBox = localBoxOf(toilet, toilet.center, right, front);
    const bandYMin = selfBox.minY + BACK_WALL_TOL_MM;
    const bandYMax = selfBox.maxY;
    const frontHalfW = Math.max((selfBox.maxX - selfBox.minX) / 2, 190.5);

    const obstacles: Array<{ readonly id: string; readonly label: string; readonly local: readonly Vec2[] }> = [];
    const nearby = neighbors(ctx, toilet, Math.max(minSideMm, minFrontMm, frontHalfW));
    for (const wall of nearby.walls) {
      const outline = wallOutline(wall);
      if (outline) obstacles.push({ id: wall.id, label: `wall ${wall.id}`, local: outline.map((p) => toLocal(p, toilet.center, right, front)) });
    }
    for (const other of nearby.items) {
      if (other.element.id === el.id || other.cabinetKind === "wall_upper") continue;
      obstacles.push({
        id: other.element.id,
        label: other.cabinetKind ?? other.fixtureKind ?? other.element.kind,
        local: other.outline.map((p) => toLocal(p, toilet.center, right, front)),
      });
    }

    const units = unitSystemOf(ctx.model);
    let worstSide: { readonly id: string; readonly label: string; readonly distMm: number } | null = null;
    let worstFront: { readonly id: string; readonly label: string; readonly distMm: number } | null = null;

    for (const obs of obstacles) {
      if (obs.local.length < 3) continue;
      const sideClip = clipToRect(obs.local, -minSideMm, minSideMm, bandYMin, bandYMax);
      if (sideClip.length >= 3 && Math.abs(signedPolygonArea(sideClip)) > 1) {
        const distMm = minAbsXOf(sideClip);
        if (distMm < minSideMm - 0.5 && (!worstSide || distMm < worstSide.distMm)) {
          worstSide = { id: obs.id, label: obs.label, distMm };
        }
      }
      const frontClip = clipToRect(obs.local, -frontHalfW, frontHalfW, selfBox.maxY, selfBox.maxY + minFrontMm);
      if (frontClip.length >= 3 && Math.abs(signedPolygonArea(frontClip)) > 1) {
        const minY = Math.min(...frontClip.map((p) => p.y));
        const distMm = Math.max(0, minY - selfBox.maxY);
        if (distMm < minFrontMm - 0.5 && (!worstFront || distMm < worstFront.distMm)) {
          worstFront = { id: obs.id, label: obs.label, distMm };
        }
      }
    }

    if (worstSide) {
      emitFinding(ctx, el, {
        rule: INTERIOR_LINT.bathFixtureClearance,
        severity: "warning",
        elementIds: [el.id, worstSide.id],
        at: toilet.center,
        message: `Toilet ${el.id} has ${lengthText(worstSide.distMm, units)} centerline clearance to ${worstSide.label} (minimum ${lengthText(minSideMm, units)}, IRC R307.1 / P2705.1 screening). Verify local plumbing code and rough-in dimensions.`,
      });
    }
    if (worstFront) {
      emitFinding(ctx, el, {
        rule: INTERIOR_LINT.bathFixtureClearance,
        severity: "warning",
        elementIds: [el.id, worstFront.id],
        at: toilet.center,
        message: `Toilet ${el.id} has ${lengthText(worstFront.distMm, units)} clear space in front of the bowl to ${worstFront.label} (minimum ${lengthText(minFrontMm, units)}, IRC R307.1 / P2705.1 screening). Verify local plumbing code and rough-in dimensions.`,
      });
    }
  },
};

export const KITCHEN_WORK_AISLE_RULE: ScreeningRule = {
  id: INTERIOR_LINT.kitchenWorkAisle,
  version: 1,
  pack: RESIDENTIAL_PACK_ID,
  severity: "warning",
  title: "Kitchen island or peninsula work aisle is narrower than stated minimum",
  scope: "element",
  kinds: ["component", "part"],
  reads: ["component", "part", "element_type", "part_type", "level"],
  params: {
    min_work_aisle_in: {
      type: "number",
      default: DEFAULT_MIN_AISLE_IN,
      unit: "in",
      min: 1,
      description: "Minimum clear work aisle between opposing parallel island and base/tall/appliance faces (42 in. typical single-cook recommendation).",
    },
  },
  run(ctx, el, screened) {
    const elements = ctx.model.elements;
    const index = interiorIndexOf(elements);
    const island = index.footprintById.get(el.id);
    if (!island || island.cabinetKind !== "island_base") return;
    screened?.();

    const minAisleMm = ruleNumParam(ctx, "min_work_aisle_in", DEFAULT_MIN_AISLE_IN) * IN_MM;
    const units = unitSystemOf(ctx.model);
    const { right, front } = axesOf(island.rotationDeg);
    const selfBox = localBoxOf(island, island.center, right, front);

    for (const other of neighbors(ctx, island, minAisleMm).items) {
      if (other.element.id === el.id || !isKitchenFloorFace(other)) continue;
      if (other.cabinetKind === "island_base" && el.id > other.element.id) continue;
      const otherAxes = axesOf(other.rotationDeg);
      const parallel =
        Math.abs(right.x * otherAxes.right.x + right.y * otherAxes.right.y) >= PARALLEL_COS ||
        Math.abs(right.x * otherAxes.front.x + right.y * otherAxes.front.y) >= PARALLEL_COS;
      if (!parallel) continue;

      const box = localBoxOf(other, island.center, right, front);
      const overlapX = Math.min(selfBox.maxX, box.maxX) - Math.max(selfBox.minX, box.minX);
      const overlapY = Math.min(selfBox.maxY, box.maxY) - Math.max(selfBox.minY, box.minY);
      const gapY = Math.max(box.minY - selfBox.maxY, selfBox.minY - box.maxY);
      const gapX = Math.max(box.minX - selfBox.maxX, selfBox.minX - box.maxX);

      let aisleMm: number | null = null;
      if (overlapX >= MIN_AISLE_OVERLAP_MM && gapY > 0.5) aisleMm = gapY;
      else if (overlapY >= MIN_AISLE_OVERLAP_MM && gapX > 0.5) aisleMm = gapX;
      if (aisleMm === null || aisleMm >= minAisleMm - 0.5) continue;

      emitFinding(ctx, el, {
        rule: INTERIOR_LINT.kitchenWorkAisle,
        severity: "warning",
        elementIds: [el.id, other.element.id],
        at: island.center,
        message: `Kitchen work aisle between ${el.id} and ${other.element.id} is ${lengthText(aisleMm, units)} (minimum ${lengthText(minAisleMm, units)}; ${RECOMMENDED_SINGLE_COOK_AISLE_IN} in. single-cook screening recommendation). Adjust island or cabinet spacing.`,
      });
    }
  },
};

export const INTERIOR_RULES: readonly ScreeningRule[] = [
  BATH_FIXTURE_CLEARANCE_RULE,
  KITCHEN_WORK_AISLE_RULE,
];
