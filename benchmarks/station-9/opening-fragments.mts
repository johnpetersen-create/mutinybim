// SPDX-License-Identifier: Apache-2.0

/** Input evidence for the fixture's supported collinear-wall split. All coordinates are millimetres. */
export interface OpeningFragment {
  readonly id: unknown;
  readonly hostSurfaceId: unknown;
  readonly verticesMm: unknown;
  readonly surfaceId: unknown;
  readonly surfaceCategory: unknown;
  readonly surfaceVerticesMm: unknown;
}

type Point3 = readonly [number, number, number];
type Rectangle = { readonly s0: number; readonly s1: number; readonly z0: number; readonly z1: number };
const EPS_MM = 0.01;
const near = (a: number, b: number) => Math.abs(a - b) <= EPS_MM;

function corners(value: unknown): readonly Point3[] | null {
  if (!Array.isArray(value) || value.length !== 4 || !value.every((p: unknown) =>
    Array.isArray(p) && p.length === 3 && p.every((v: unknown) => typeof v === "number" && Number.isFinite(v)))) return null;
  return value as readonly Point3[];
}

export function splitOpeningProblem(fragments: readonly OpeningFragment[]): string | null {
  if (fragments.length < 2) return null;
  const first = corners(fragments[0]!.verticesMm);
  const origin = first?.[0];
  if (!origin) return "fragment geometry is missing or not rectangular";
  const side = first?.find((p) => Math.hypot(p[0] - origin[0], p[1] - origin[1]) > EPS_MM);
  if (!side) return "fragment has no horizontal span";
  const span = Math.hypot(side[0] - origin[0], side[1] - origin[1]);
  const sx = (side[0] - origin[0]) / span;
  const sy = (side[1] - origin[1]) / span;

  function rectangle(value: unknown): Rectangle | null {
    const cloud = corners(value);
    if (!cloud || !origin) return null;
    const projected = cloud.map(([x, y, z]) => {
      const dx = x - origin[0], dy = y - origin[1];
      return { station: sx * dx + sy * dy, off: sx * dy - sy * dx, z };
    });
    if (projected.some((p) => !Number.isFinite(p.station) || !near(p.off, 0))) return null;
    const ss = projected.map((p) => p.station), zz = projected.map((p) => p.z);
    const s0 = Math.min(...ss), s1 = Math.max(...ss), z0 = Math.min(...zz), z1 = Math.max(...zz);
    if (!(s1 - s0 > EPS_MM && z1 - z0 > EPS_MM)) return null;
    for (const s of [s0, s1]) for (const z of [z0, z1]) {
      if (projected.filter((p) => near(p.station, s) && near(p.z, z)).length !== 1) return null;
    }
    if (projected.some((p, i) => {
      const next = projected[(i + 1) % projected.length]!;
      return near(p.station, next.station) === near(p.z, next.z);
    })) return null;
    return { s0, s1, z0, z1 };
  }

  const ids = new Set<string>();
  const hosts = new Set<string>();
  const spans: (Rectangle & { wall: Rectangle })[] = [];
  for (const f of fragments) {
    if (typeof f.id !== "string" || f.id.length === 0 || ids.has(f.id)) return "fragment IDs are missing or repeated";
    if (typeof f.surfaceId !== "string" || f.surfaceId.length === 0 || f.hostSurfaceId !== f.surfaceId || hosts.has(f.surfaceId)) {
      return "fragments do not name distinct supporting faces";
    }
    if (f.surfaceCategory !== "interior_wall" && f.surfaceCategory !== "exterior_wall") {
      return "a supporting face is not a wall";
    }
    ids.add(f.id);
    hosts.add(f.surfaceId);
    const aperture = rectangle(f.verticesMm);
    const wall = rectangle(f.surfaceVerticesMm);
    if (!aperture || !wall) return "fragments and supporting faces need coplanar rectangular vertices";
    if (aperture.s0 < wall.s0 - EPS_MM || aperture.s1 > wall.s1 + EPS_MM || aperture.z0 < wall.z0 - EPS_MM || aperture.z1 > wall.z1 + EPS_MM) {
      return "a fragment is outside its supporting face";
    }
    spans.push({ ...aperture, wall });
  }
  spans.sort((a, b) => a.s0 - b.s0);
  const firstSpan = spans[0]!;
  for (let i = 1; i < spans.length; i++) {
    const left = spans[i - 1]!, right = spans[i]!;
    if (!near(firstSpan.z0, right.z0) || !near(firstSpan.z1, right.z1)) return "fragments do not share a sill and head";
    if (right.s0 < left.s1 - EPS_MM) return "fragments overlap";
    if (right.s0 > left.s1 + EPS_MM) return "fragments have a gap between them";
    // A clip at a wall join must end on the boundary of each supporting face.
    if (!near(left.wall.s1, left.s1) || !near(right.wall.s0, right.s0) || !near(left.wall.s1, right.wall.s0)) {
      return "supporting faces do not meet at the fragment seam";
    }
  }
  return null;
}
