import { forEachRingEdge, recordsOfKinds, storedFields, type ModelState, type Vec2 } from "@permitzip/bim-kernel";
import { asStair, stairGeometry, stairLayout, STAIR_KIND, type StairFlightLayout, type StairLandingLayout } from "@permitzip/bim-pack-architecture";

export interface ResolvedStairFlight {
  readonly index: number;
  readonly start: Vec2;
  readonly end: Vec2;
  /** Unit vector along the climb direction. */
  readonly u: Vec2;
  /** Unit left-hand normal perpendicular to `u`. */
  readonly n: Vec2;
  readonly widthMm: number;
  readonly runMm: number;
  readonly z0: number;
  readonly z1: number;
  readonly risers: number;
  readonly treads: number;
  readonly riserMm: number;
  readonly treadMm: number;
  readonly rotationDeg: number;
  readonly outline: readonly Vec2[];
}

export interface ResolvedStairLanding {
  readonly index: number;
  readonly outline: readonly Vec2[];
  readonly zTop: number;
  readonly zBot: number;
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
}

export interface ResolvedStair3D {
  readonly stairId: string;
  readonly name: string;
  readonly form: "straight" | "l_shape" | "u_shape";
  readonly levelId: string;
  readonly levelName: string;
  readonly levelElevationMm: number;
  readonly topLevelId: string;
  readonly topLevelElevationMm: number;
  readonly flights: readonly ResolvedStairFlight[];
  readonly landings: readonly ResolvedStairLanding[];
  readonly totalAreaSqFt: number;
}

const SQMM_PER_SQFT = 304.8 * 304.8;

function add2(p: Vec2, v: Vec2, k = 1): Vec2 {
  return { x: p.x + v.x * k, y: p.y + v.y * k };
}

function quadArea(poly: readonly Vec2[]): number {
  let a = 0;
  forEachRingEdge(poly, (p, q) => {
    a += p.x * q.y - q.x * p.y;
  });
  return Math.abs(a) * 0.5;
}

function makeLanding(index: number, { outline, zTop, zBot }: StairLandingLayout): ResolvedStairLanding {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of outline) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  return { index, outline, zTop, zBot, minX, maxX, minY, maxY };
}

function makeFlight(flight: StairFlightLayout, index: number): ResolvedStairFlight {
  const { start, end, u, n, widthMm } = flight;
  const hw = widthMm * 0.5;
  const outline: Vec2[] = [
    add2(start, n, -hw),
    add2(end, n, -hw),
    add2(end, n, hw),
    add2(start, n, hw),
  ];
  const rotationDeg = (Math.atan2(u.y, u.x) * 180) / Math.PI;
  return { ...flight, index, rotationDeg, outline };
}

const STAIR_CACHE = new WeakMap<ModelState["elements"], readonly ResolvedStair3D[]>();

/** Resolve every active `architecture.stair` element in `model` into 3D flights & landings. */
export function extractStairs3D(model: ModelState): readonly ResolvedStair3D[] {
  const cached = STAIR_CACHE.get(model.elements);
  if (cached) return cached;

  const stairs: ResolvedStair3D[] = [];
  for (const el of recordsOfKinds(model.elements, [STAIR_KIND])) {
    const raw = storedFields(el);
    if (raw.deleted) continue;
    const stair = asStair(el);
    if (!stair) continue;
    const lvl = model.elements[stair.levelId];
    const geometry = stairGeometry(stair, model.elements);
    if (!geometry || lvl?.kind !== "level") continue;

    // Use the same walk surfaces as the drawing and the building-code review.
    const z0 = lvl.elevationMm;
    const { form, flights: runs, landings: platforms } = stairLayout(stair, geometry, z0);
    const flights = runs.map(makeFlight);
    const landings = platforms.map((l, i) => makeLanding(i, l));

    let areaMm2 = 0;
    for (const f of flights) areaMm2 += f.widthMm * f.runMm;
    for (const l of landings) areaMm2 += quadArea(l.outline);

    stairs.push({
      stairId: stair.id,
      name: (typeof raw.name === "string" && raw.name.trim()) || `Stair (${stair.id})`,
      form,
      levelId: lvl.id,
      levelName: lvl.name,
      levelElevationMm: z0,
      topLevelId: geometry.topLevelId,
      topLevelElevationMm: z0 + geometry.heightMm,
      flights,
      landings,
      totalAreaSqFt: Number((areaMm2 / SQMM_PER_SQFT).toFixed(1)),
    });
  }

  STAIR_CACHE.set(model.elements, stairs);
  return stairs;
}
