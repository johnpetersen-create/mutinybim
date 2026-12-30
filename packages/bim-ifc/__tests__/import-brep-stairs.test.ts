/**
 * @jest-environment node
 *
 * Issue #926: an `IfcStair` (or `IfcStairFlight`) whose body is a closed
 * faceted brep (or closed triangulated face set) converts to an editable
 * `architecture.stair` when its horizontal upward-facing tread tops climb in
 * one straight, uniform flight — matching the exact same output as extruded
 * step blocks. Flat landings written as `IfcStair` (such as ArchiCAD's
 * `trapbordes`) and irregular, turning, winder, curved or open stair meshes
 * stay linked with specific, honest reasons instead of "its shape is a mesh".
 */
import { asStair, stairGeometry } from "@permitzip/bim-pack-architecture";
import type { BimElement } from "@permitzip/bim-kernel";
import { importIfc } from "../src";
import { hostModel, IfcText } from "./i9-fixtures";

type P3 = readonly [number, number, number];
type P2 = readonly [number, number];

const ONE_LEVEL = [{ id: "L1", name: "Level 1", elevationMm: 0 }];
const TWO_LEVELS = [
  { id: "L1", name: "Level 1", elevationMm: 0 },
  { id: "L2", name: "Level 2", elevationMm: 4000 },
];

function importArch(text: string, levels = ONE_LEVEL) {
  const host = hostModel(levels);
  const plan = importIfc(text, {
    model: host,
    referenceId: "ref",
    sourceKey: "v1",
    sourceId: "ver-1",
    label: "Brep stairs",
    disciplines: ["architecture"],
  });
  const stairs = plan.records.filter((r): r is BimElement => r.kind === "architecture.stair").map((r) => asStair(r)!);
  const linked = plan.report.classes
    .filter((c) => c.classId === "arch.stair")
    .flatMap((c) => c.linked.flatMap((l) => Array<string>(l.count).fill(l.reason)));
  return { plan, host, stairs, linked };
}

/** Build an `IfcFacetedBrep` from outward-wound planar face loops. */
function brep(f: IfcText, faces: readonly (readonly P3[])[]): number {
  const ids = faces.map((pts) => {
    const loop = f.add("IFCPOLYLOOP", `(${pts.map(([x, y, z]) => `#${f.pt(x, y, z)}`).join(",")})`);
    return f.add("IFCFACE", `(#${f.add("IFCFACEOUTERBOUND", `#${loop},.T.`)})`);
  });
  return f.add("IFCFACETEDBREP", `#${f.add("IFCCLOSEDSHELL", `(${ids.map((id) => `#${id}`).join(",")})`)}`);
}

/** Closed rectangular box `[x0,x1] × [y0,y1] × [z0,z1]` as 6 outward-wound quad faces. */
function boxFaces(x0: number, x1: number, y0: number, y1: number, z0: number, z1: number): P3[][] {
  return [
    [[x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [x1, y0, z0]], // bottom (-Z)
    [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]], // top (+Z)
    [[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]], // south (-Y)
    [[x1, y1, z0], [x0, y1, z0], [x0, y1, z1], [x1, y1, z1]], // north (+Y)
    [[x0, y1, z0], [x0, y0, z0], [x0, y0, z1], [x0, y1, z1]], // west (-X)
    [[x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1]], // east (+X)
  ];
}

/**
 * Closed shell of a solid 2D (x, z) profile extruded along y from `y0` to `y1`.
 * `profile` must be CCW in the (x, z) plane (so the front face at `y = y0`
 * points along `-Y`, and every upward edge along `+X` generates an upward `+Z` face).
 */
function profileAlongYFaces(profile: readonly P2[], y0: number, y1: number, subdivideTop = false): P3[][] {
  const faces: P3[][] = [];
  // Side caps at y0 (-Y normal) and y1 (+Y normal).
  faces.push(profile.map(([x, z]): P3 => [x, y0, z]));
  faces.push([...profile].reverse().map(([x, z]): P3 => [x, y1, z]));
  // Extruded ribbon faces around the profile.
  for (let i = 0; i < profile.length; i++) {
    const [x0, z0] = profile[i]!;
    const [x1, z1] = profile[(i + 1) % profile.length]!;
    const isTop = subdivideTop && Math.abs(z0 - z1) < 1e-6 && x1 > x0;
    if (isTop) {
      // Split each horizontal tread into 3 triangles with a T-junction along the back edge.
      const xm = (x0 + x1) / 2;
      const ym = (y0 + y1) / 2;
      faces.push([[x0, y0, z0], [x1, y0, z0], [xm, ym, z0]]);
      faces.push([[x1, y0, z0], [x1, y1, z0], [xm, ym, z0]]);
      faces.push([[x1, y1, z0], [x0, y1, z0], [xm, ym, z0]]);
      faces.push([[x0, y1, z0], [x0, y0, z0], [xm, ym, z0]]);
    } else {
      // CCW profile in (x, z): edge (x0,z0)->(x1,z1) has outward normal (z1-z0, 0, -(x1-x0))?
      // Wait: for CCW in (x, z), going +X on the TOP means profile travels LEFT (-X) along top!
      // Let's orient directly: (p0, y0) -> (p1, y0) -> (p1, y1) -> (p0, y1) has normal (p1-p0) × (0,1,0) = (-(z1-z0), 0, x1-x0).
      // So a top edge travelling +X gives +Z normal! Therefore profile is CW in (x, z) and front face at y0 reverses it.
      faces.push([[x0, y0, z0], [x1, y0, z1], [x1, y1, z1], [x0, y1, z0]]);
    }
  }
  return faces;
}

/**
 * Monolithic closed faceted-brep straight stair profile: `steps` steps of
 * `(going, rise)`, width `y ∈ [y0, y1]`, either flat-bottomed (`waist = null`)
 * or with a realistic ArchiCAD-style sloped underside waist slab of thickness `waist`.
 */
function monolithicFlightFaces(
  steps: number,
  going: number,
  rise: number,
  y0: number,
  y1: number,
  opts: { waist?: number; zBase?: number; xBase?: number; subdivideTop?: boolean; reverseWinding?: boolean } = {},
): P3[][] {
  const zBase = opts.zBase ?? 0;
  const xBase = opts.xBase ?? 0;
  // Walk clockwise in (x, z): up first riser, across first tread (+X), ..., down back face, along underside back to start.
  const prof: P2[] = [[xBase, zBase]];
  for (let i = 0; i < steps; i++) {
    prof.push([xBase + i * going, zBase + (i + 1) * rise]);
    prof.push([xBase + (i + 1) * going, zBase + (i + 1) * rise]);
  }
  if (opts.waist !== undefined) {
    // Realistic sloped soffit (ArchiCAD concrete flight): vertical back down by waist, then sloped underside to foot.
    const topX = xBase + steps * going;
    const topZ = zBase + steps * rise;
    prof.push([topX, Math.max(zBase, topZ - opts.waist)]);
    prof.push([xBase + Math.min(going, opts.waist), zBase]);
  } else {
    // Flat bottom joined shell (exact Issue #926 synthetic 3-step block stair).
    prof.push([xBase + steps * going, zBase]);
  }
  // Reverse the first two side caps so the whole closed shell is outward-wound:
  // For CW profile in (x, z), `(x, y0, z)` in reversed order gives outward `-Y` normal!
  const faces = profileAlongYFaces(prof, y0, y1, opts.subdivideTop);
  faces[0] = [...faces[0]!].reverse();
  faces[1] = [...faces[1]!].reverse();
  return opts.reverseWinding ? faces.map((loop) => [...loop].reverse()) : faces;
}

/** Rotate and translate 3D faces in plan by `angleDeg` about the Z axis, then add `(tx, ty, tz)`. */
function transformFaces(faces: readonly (readonly P3[])[], angleDeg: number, shift: P3 = [0, 0, 0]): P3[][] {
  const rad = (angleDeg * Math.PI) / 180;
  const [c, s] = [Math.cos(rad), Math.sin(rad)];
  return faces.map((loop) =>
    loop.map(([x, y, z]): P3 => [x * c - y * s + shift[0], x * s + y * c + shift[1], z + shift[2]]),
  );
}

/** Triangulate every quad/polygon face of a faceted brep into triangles (e.g. ArchiCAD 30-face landing). */
function triangulateFaces(faces: readonly (readonly P3[])[]): (readonly [P3, P3, P3])[] {
  const out: (readonly [P3, P3, P3])[] = [];
  for (const f of faces) {
    for (let i = 1; i + 1 < f.length; i++) out.push([f[0]!, f[i]!, f[i + 1]!]);
  }
  return out;
}

describe("IFC import: faceted-brep stairs and landings (#926)", () => {
  it("converts the Issue #926 3-step faceted-brep stair identically to 3 extruded blocks", () => {
    // 1. Extruded baseline: 3 blocks 250 × 1000 × 180 mm, each one step higher.
    const ext = IfcText.start();
    ext.storey("Level 1", 0);
    const extBlocks = [0, 1, 2].map((i) =>
      ext.extrude(ext.polygon([[i * 250, 0], [(i + 1) * 250, 0], [(i + 1) * 250, 1000], [i * 250, 1000]]), (i + 1) * 180),
    );
    ext.product("Level 1", "IFCSTAIR", "Stair", [0, 0, 0], ext.body(extBlocks), ".STRAIGHT_RUN_STAIR.");
    const extRes = importArch(ext.text());

    // 2. Faceted brep: the same 3 steps joined into one closed shell.
    const br = IfcText.start();
    br.storey("Level 1", 0);
    const shell = brep(br, monolithicFlightFaces(3, 250, 180, 0, 1000));
    br.product("Level 1", "IFCSTAIR", "Stair", [0, 0, 0], br.body([shell], "Body", "Brep"), ".STRAIGHT_RUN_STAIR.");
    const brepRes = importArch(br.text());

    expect(brepRes.linked).toEqual([]);
    expect(brepRes.stairs).toHaveLength(1);
    expect(extRes.stairs).toHaveLength(1);
    expect(brepRes.stairs[0]).toMatchObject({
      levelId: "L1",
      start: extRes.stairs[0]!.start,
      end: extRes.stairs[0]!.end,
      widthMm: extRes.stairs[0]!.widthMm,
      risers: extRes.stairs[0]!.risers,
    });
    expect(brepRes.stairs[0]).toMatchObject({
      start: { x: 0, y: 500 },
      end: { x: 750, y: 500 },
      widthMm: 1000,
      risers: 4,
    });
  });

  it("reads a realistic ArchiCAD-style 9-step flight with sloped underside, subdivided treads and thin stringer caps", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    // 9 treads × 205 mm going = 1,845 mm run, 1,200 mm wide, 180 mm rise, 200 mm sloped concrete waist slab.
    const flight = brep(f, monolithicFlightFaces(9, 205, 180, 0, 1200, { waist: 200, subdivideTop: true }));
    // Two thin 40 mm wide horizontal stringer end-caps beside the flight (raised above the treads, below TREAD_MIN_MM = 100 mm -> ignored).
    const capLeft = brep(f, boxFaces(0, 180, -40, 0, 0, 260));
    const capRight = brep(f, boxFaces(0, 180, 1200, 1240, 0, 260));
    f.product("Level 1", "IFCSTAIR", "trappen", [1000, 2000, 0], f.body([flight, capLeft, capRight], "Body", "Brep"), ".NOTDEFINED.");

    const { stairs, linked } = importArch(f.text());
    expect(linked).toEqual([]);
    expect(stairs).toHaveLength(1);
    expect(stairs[0]).toMatchObject({
      levelId: "L1",
      start: { x: 1000, y: 2600 },
      end: { x: 2845, y: 2600 },
      widthMm: 1200,
      risers: 10,
    });
  });

  it("extracts exact rotated direction and geometry for non-axis-aligned straight faceted-brep flights", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    const angle = 37;
    const rad = (angle * Math.PI) / 180;
    const [c, s] = [Math.cos(rad), Math.sin(rad)];
    const faces = transformFaces(monolithicFlightFaces(6, 260, 175, -550, 550, { waist: 180 }), angle, [3000, 4000, 0]);
    f.product("Level 1", "IFCSTAIR", "Rotated flight", [0, 0, 0], f.body([brep(f, faces)], "Body", "Brep"), ".STRAIGHT_RUN_STAIR.");

    const { stairs, linked } = importArch(f.text());
    expect(linked).toEqual([]);
    expect(stairs).toHaveLength(1);
    const stair = stairs[0]!;
    expect(stair.widthMm).toBeCloseTo(1100, 1);
    expect(stair.risers).toBe(7);
    expect(Math.hypot(stair.start.x - 3000, stair.start.y - 4000)).toBeLessThan(0.2);
    const expectedEndX = 3000 + 6 * 260 * c;
    const expectedEndY = 4000 + 6 * 260 * s;
    expect(Math.hypot(stair.end.x - expectedEndX, stair.end.y - expectedEndY)).toBeLessThan(0.2);
  });

  it("handles inward-wound closed breps, nosing overhangs, and multi-brep floating treads", () => {
    // Inward-wound shell.
    const inv = IfcText.start();
    inv.storey("Level 1", 0);
    inv.product("Level 1", "IFCSTAIR", "Inward", [0, 0, 0], inv.body([brep(inv, monolithicFlightFaces(4, 250, 180, 0, 1000, { reverseWinding: true }))], "Body", "Brep"), ".NOTDEFINED.");
    expect(importArch(inv.text()).stairs[0]).toMatchObject({ start: { x: 0, y: 500 }, end: { x: 1000, y: 500 }, widthMm: 1000, risers: 5 });

    // 4 floating treads (each its own closed brep) with 25 mm nosing overhang.
    const nos = IfcText.start();
    nos.storey("Level 1", 0);
    const items = [0, 1, 2, 3].map((i) => brep(nos, boxFaces(i * 250 - 25, (i + 1) * 250, 0, 1000, (i + 1) * 180 - 40, (i + 1) * 180)));
    nos.product("Level 1", "IFCSTAIR", "Floating", [0, 0, 0], nos.body(items, "Body", "Brep"), ".STRAIGHT_RUN_STAIR.");
    const nosStair = importArch(nos.text()).stairs[0]!;
    expect(nosStair).toMatchObject({ widthMm: 1000, risers: 5 });
    expect(Math.hypot(nosStair.end.x - nosStair.start.x, nosStair.end.y - nosStair.start.y)).toBeCloseTo(1000, 1);
  });

  it.each([false, true])("verifies a claimed closed IFC4 stair mesh, missing side triangle = %s", (missingSide) => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    const tris = triangulateFaces(monolithicFlightFaces(3, 250, 180, 0, 1000));
    if (missingSide) tris.shift();
    const coords: P3[] = [];
    const idxMap = new Map<string, number>();
    const idx = (p: P3): number => {
      const k = p.join(",");
      const had = idxMap.get(k);
      if (had !== undefined) return had;
      coords.push(p);
      const n = coords.length;
      idxMap.set(k, n);
      return n;
    };
    const triIdx = tris.map(([a, b, c]) => `(${idx(a)},${idx(b)},${idx(c)})`).join(",");
    const ptList = f.add("IFCCARTESIANPOINTLIST3D", `((${coords.map(([x, y, z]) => `${x}.,${y}.,${z}.`).join("),(")}))`);
    const tfs = f.add("IFCTRIANGULATEDFACESET", `#${ptList},$,.T.,(${triIdx}),$`);
    f.product("Level 1", "IFCSTAIR", "TFS stair", [0, 0, 0], f.body([tfs], "Body", "Tessellation"), ".STRAIGHT_RUN_STAIR.");

    const { stairs, linked } = importArch(f.text());
    if (missingSide) {
      expect(stairs).toHaveLength(0);
      expect(linked).toEqual(["its shape is an open mesh"]);
      return;
    }
    expect(linked).toEqual([]);
    expect(stairs[0]).toMatchObject({ start: { x: 0, y: 500 }, end: { x: 750, y: 500 }, widthMm: 1000, risers: 4 });
  });

  it("converts an aggregated IfcStair whose IfcStairFlight parts are faceted breps", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    f.storey("Level 2", 4000);
    const rise = 4000 / 20; // 200 mm
    const going = 280;
    const width = 1100;
    // Straight run: 19 treads (20 risers) in one faceted-brep IfcStairFlight.
    const flightShape = f.body([brep(f, monolithicFlightFaces(19, going, rise, -width / 2, width / 2, { waist: 180 }))], "Body", "Brep");
    const stairId = f.product("Level 1", "IFCSTAIR", "Aggregated brep stair", [0, 0, 0], null, ".STRAIGHT_RUN_STAIR.");
    const flightPlacement = f.place(f.storeyPlacements.get("Level 1") ?? null, f.axis3([0, 0, 0]));
    const flightId = f.add("IFCSTAIRFLIGHT", `${f.guid()},$,'Flight 1',$,$,#${flightPlacement},#${flightShape},$,20,19,${rise},${going},.STRAIGHT.`);
    f.add("IFCRELAGGREGATES", `${f.guid()},$,$,$,#${stairId},(#${flightId})`);

    const { stairs, linked, host } = importArch(f.text(), TWO_LEVELS);
    expect(linked).toEqual([]);
    expect(stairs).toHaveLength(1);
    expect(stairs[0]).toMatchObject({ levelId: "L1", topLevelId: "L2", start: { x: 0, y: 0 }, end: { x: 19 * going, y: 0 }, widthMm: width, risers: 20 });
    expect(stairGeometry(stairs[0]!, host.elements)).toMatchObject({ risers: 20, treads: 19 });
  });

  it("keeps a flat landing written as an IfcStair brep linked with an honest landing reason (not 'its shape is a mesh')", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    // ArchiCAD Schependomlaan `trapbordes`: 1,570 × 2,516 × 215 mm triangulated flat landing.
    const landing = brep(f, triangulateFaces(boxFaces(0, 1570, 0, 2516, 1400, 1615)));
    f.product("Level 1", "IFCSTAIR", "trapbordes", [0, 0, 0], f.body([landing], "Body", "Brep"), ".NOTDEFINED.");

    const { stairs, linked } = importArch(f.text());
    expect(stairs).toEqual([]);
    expect(linked).toEqual(["it is a flat landing with no steps"]);
    expect(linked[0]).not.toContain("mesh");
  });

  it("keeps a multi-layer flat landing brep linked as a flat landing", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    const slab = brep(f, boxFaces(0, 1570, 0, 2516, 1400, 1580));
    const screed = brep(f, boxFaces(0, 1570, 0, 2516, 1580, 1615));
    f.product("Level 1", "IFCSTAIR", "Layered landing", [0, 0, 0], f.body([slab, screed], "Body", "Brep"), ".NOTDEFINED.");

    const { stairs, linked } = importArch(f.text());
    expect(stairs).toEqual([]);
    expect(linked).toEqual(["it is a flat landing with no steps"]);
  });

  it("refuses L-turn, winder, non-uniform, flared, forked, ramp and open brep stairs honestly", () => {
    // 1. L-turn stair (2 steps east, then 2 steps north in one IfcStair).
    const lTurn = IfcText.start();
    lTurn.storey("Level 1", 0);
    lTurn.product("Level 1", "IFCSTAIR", "L-turn", [0, 0, 0], lTurn.body([
      brep(lTurn, boxFaces(0, 250, 0, 1000, 0, 180)),
      brep(lTurn, boxFaces(250, 500, 0, 1000, 0, 360)),
      brep(lTurn, boxFaces(500, 1500, 1000, 1250, 0, 540)),
      brep(lTurn, boxFaces(500, 1500, 1250, 1500, 0, 720)),
    ], "Body", "Brep"), ".NOTDEFINED.");
    expect(importArch(lTurn.text())).toMatchObject({
      stairs: [],
      linked: ["its steps don't climb in one straight line at one going and rise (turning, winders or a curve)"],
    });

    // 2. Winder stair (triangular / trapezoidal treads turning a corner).
    const winder = IfcText.start();
    winder.storey("Level 1", 0);
    const wedge = (p0: P2, p1: P2, p2: P2, z0: number, z1: number): P3[][] => [
      [[p0[0], p0[1], z0], [p2[0], p2[1], z0], [p1[0], p1[1], z0]],
      [[p0[0], p0[1], z1], [p1[0], p1[1], z1], [p2[0], p2[1], z1]],
      [[p0[0], p0[1], z0], [p1[0], p1[1], z0], [p1[0], p1[1], z1], [p0[0], p0[1], z1]],
      [[p1[0], p1[1], z0], [p2[0], p2[1], z0], [p2[0], p2[1], z1], [p1[0], p1[1], z1]],
      [[p2[0], p2[1], z0], [p0[0], p0[1], z0], [p0[0], p0[1], z1], [p2[0], p2[1], z1]],
    ];
    winder.product("Level 1", "IFCSTAIR", "Winder", [0, 0, 0], winder.body([
      brep(winder, wedge([0, 0], [1000, 0], [1000, 600], 0, 180)),
      brep(winder, wedge([0, 0], [1000, 600], [600, 1000], 0, 360)),
      brep(winder, wedge([0, 0], [600, 1000], [0, 1000], 0, 540)),
    ], "Body", "Brep"), ".NOTDEFINED.");
    const winderRes = importArch(winder.text());
    expect(winderRes.stairs).toEqual([]);
    expect(winderRes.linked[0]).toMatch(/winder|curve|straight line|rectangle/i);

    // 3. Non-uniform riser height (180, 180, 260).
    const uneven = IfcText.start();
    uneven.storey("Level 1", 0);
    uneven.product("Level 1", "IFCSTAIR", "Uneven", [0, 0, 0], uneven.body([
      brep(uneven, boxFaces(0, 250, 0, 1000, 0, 180)),
      brep(uneven, boxFaces(250, 500, 0, 1000, 0, 360)),
      brep(uneven, boxFaces(500, 750, 0, 1000, 0, 620)),
    ], "Body", "Brep"), ".STRAIGHT_RUN_STAIR.");
    expect(importArch(uneven.text())).toMatchObject({
      stairs: [],
      linked: ["its steps don't climb in one straight line at one going and rise (turning, winders or a curve)"],
    });

    // 4. Flared bottom step (treads of different widths).
    const flared = IfcText.start();
    flared.storey("Level 1", 0);
    flared.product("Level 1", "IFCSTAIR", "Flared", [0, 0, 0], flared.body([
      brep(flared, boxFaces(0, 250, -200, 1200, 0, 180)),
      brep(flared, boxFaces(250, 500, 0, 1000, 0, 360)),
      brep(flared, boxFaces(500, 750, 0, 1000, 0, 540)),
    ], "Body", "Brep"), ".STRAIGHT_RUN_STAIR.");
    expect(importArch(flared.text())).toMatchObject({
      stairs: [],
      linked: ["its treads aren't all the same width"],
    });

    // 5. Forked stair (two treads at the same elevation).
    const forked = IfcText.start();
    forked.storey("Level 1", 0);
    forked.product("Level 1", "IFCSTAIR", "Forked", [0, 0, 0], forked.body([
      brep(forked, boxFaces(0, 250, 0, 1000, 0, 180)),
      brep(forked, boxFaces(250, 500, 0, 1000, 0, 360)),
      brep(forked, boxFaces(250, 500, 2000, 3000, 0, 360)),
    ], "Body", "Brep"), ".NOTDEFINED.");
    expect(importArch(forked.text())).toMatchObject({
      stairs: [],
      linked: ["it has more than one tread at one height"],
    });

    // 6. Sloped ramp written as IfcStair (no level treads at all).
    const ramp = IfcText.start();
    ramp.storey("Level 1", 0);
    const rampProfile: P2[] = [[0, 0], [0, 150], [2000, 1150], [2000, 1000]];
    const rampFaces = profileAlongYFaces(rampProfile, 0, 1000);
    rampFaces[0] = [...rampFaces[0]!].reverse();
    rampFaces[1] = [...rampFaces[1]!].reverse();
    ramp.product("Level 1", "IFCSTAIR", "Ramp", [0, 0, 0], ramp.body([brep(ramp, rampFaces)], "Body", "Brep"), ".NOTDEFINED.");
    expect(importArch(ramp.text())).toMatchObject({
      stairs: [],
      linked: ["it has no level treads to read (a ramp or curved surface)"],
    });

    // 7. Open mesh (IfcTriangulatedFaceSet Closed=.F.).
    const open = IfcText.start();
    open.storey("Level 1", 0);
    const ptList = open.add("IFCCARTESIANPOINTLIST3D", "((0.,0.,180.),(250.,0.,180.),(250.,1000.,180.),(0.,1000.,180.))");
    const tfs = open.add("IFCTRIANGULATEDFACESET", `#${ptList},$,.F.,((1,2,3),(1,3,4)),$`);
    open.product("Level 1", "IFCSTAIR", "Open", [0, 0, 0], open.body([tfs], "Body", "Tessellation"), ".NOTDEFINED.");
    expect(importArch(open.text())).toMatchObject({
      stairs: [],
      linked: ["its shape is an open mesh"],
    });

    // 7b. Unflagged open mesh (Closed=$) caught by edge-closure check.
    const openUnflagged = IfcText.start();
    openUnflagged.storey("Level 1", 0);
    const ptList2 = openUnflagged.add("IFCCARTESIANPOINTLIST3D", "((0.,0.,180.),(250.,0.,180.),(250.,1000.,180.),(0.,1000.,180.))");
    const tfs2 = openUnflagged.add("IFCTRIANGULATEDFACESET", `#${ptList2},$,$,((1,2,3),(1,3,4)),$`);
    openUnflagged.product("Level 1", "IFCSTAIR", "OpenUnflagged", [0, 0, 0], openUnflagged.body([tfs2], "Body", "Tessellation"), ".NOTDEFINED.");
    expect(importArch(openUnflagged.text())).toMatchObject({
      stairs: [],
      linked: ["its shape is an open mesh"],
    });

    // 7c. Stair brep with an opening void cut through it.
    const voided = IfcText.start();
    voided.storey("Level 1", 0);
    const voidStair = voided.product("Level 1", "IFCSTAIR", "Voided", [0, 0, 0], voided.body([brep(voided, monolithicFlightFaces(3, 250, 180, 0, 1000))], "Body", "Brep"), ".STRAIGHT_RUN_STAIR.");
    const openingBody = voided.body([voided.extrude(voided.rect(200, 200), 600)]);
    const opening = voided.add("IFCOPENINGELEMENT", `${voided.guid()},$,'Void',$,$,#${voided.place(voided.storeyPlacements.get("Level 1") ?? null, voided.axis3([300, 500, 0]))},#${openingBody},$,.OPENING.`);
    voided.add("IFCRELVOIDSELEMENT", `${voided.guid()},$,$,$,#${voidStair},#${opening}`);
    expect(importArch(voided.text())).toMatchObject({
      stairs: [],
      linked: ["it has openings cut through it"],
    });

    // 8. Contradictory Pset_StairCommon.NumberOfRiser.
    const badCount = IfcText.start();
    badCount.storey("Level 1", 0);
    const stairId = badCount.product("Level 1", "IFCSTAIR", "BadCount", [0, 0, 0], badCount.body([brep(badCount, monolithicFlightFaces(3, 250, 180, 0, 1000))], "Body", "Brep"), ".STRAIGHT_RUN_STAIR.");
    const prop = badCount.add("IFCPROPERTYSINGLEVALUE", "'NumberOfRiser',$,IFCINTEGER(9),$");
    const pset = badCount.add("IFCPROPERTYSET", `${badCount.guid()},$,'Pset_StairCommon',$,(#${prop})`);
    badCount.add("IFCRELDEFINESBYPROPERTIES", `${badCount.guid()},$,$,$,(#${stairId}),#${pset}`);
    expect(importArch(badCount.text())).toMatchObject({
      stairs: [],
      linked: ["it says 9 risers but has 3 treads"],
    });
  });

  it("handles a Schependomlaan-style 3-storey stair (6 brep flights + 3 brep landings as separate IfcStair): 6 convert, 3 stay linked as flat landings", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    f.storey("Level 2", 2900);
    f.storey("Level 3", 5800);
    for (const storey of ["Level 1", "Level 2", "Level 3"]) {
      // Two opposing half-storey flights (8 treads × 229.375 mm = 1,835 mm run, 1,200 mm wide) + 1 flat landing (1,570 × 2,516 × 215 mm).
      const f1 = brep(f, monolithicFlightFaces(8, 229.375, 181.25, 0, 1200, { waist: 180, subdivideTop: true }));
      const f2 = brep(f, transformFaces(monolithicFlightFaces(8, 229.375, 181.25, 0, 1200, { waist: 180 }), 180, [1835, 2516, 1450]));
      const landing = brep(f, triangulateFaces(boxFaces(1835, 3405, 0, 2516, 1235, 1450)));
      f.product(storey, "IFCSTAIR", "trappen", [0, 0, 0], f.body([f1], "Body", "Brep"), ".NOTDEFINED.");
      f.product(storey, "IFCSTAIR", "trappen", [0, 0, 0], f.body([f2], "Body", "Brep"), ".NOTDEFINED.");
      f.product(storey, "IFCSTAIR", "trapbordes", [0, 0, 0], f.body([landing], "Body", "Brep"), ".NOTDEFINED.");
    }
    const { stairs, linked, plan } = importArch(f.text(), ONE_LEVEL);
    expect(stairs).toHaveLength(6);
    expect(stairs.every((s) => s.widthMm === 1200 && s.risers === 9)).toBe(true);
    expect(linked).toEqual(["it is a flat landing with no steps", "it is a flat landing with no steps", "it is a flat landing with no steps"]);
    expect(plan.report.classes.find((c) => c.classId === "arch.stair")).toMatchObject({
      converted: 6,
      linked: [{ reason: "it is a flat landing with no steps", count: 3 }],
    });
  });

  it("preserves precision under large survey offsets and T-junction triangulated treads", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    // Survey offset (~150 km east, 450 km north in mm).
    const sx = 150_000_000;
    const sy = 450_000_000;
    // Build a 3-step flight where each tread has a T-junction along its back edge (1 edge meets 2 half-edges).
    const baseFaces = monolithicFlightFaces(3, 250, 180, 0, 1000, { waist: 180 });
    const withTJunction: P3[][] = [];
    for (const face of baseFaces) {
      const zs = face.map((p) => p[2]);
      const flat = Math.max(...zs) - Math.min(...zs) < 1e-3 && zs[0]! > 10;
      if (flat && face.length === 4) {
        const xs = face.map((p) => p[0]);
        const ys = face.map((p) => p[1]);
        const [x0, x1] = [Math.min(...xs), Math.max(...xs)];
        const [y0, y1] = [Math.min(...ys), Math.max(...ys)];
        const ym = (y0 + y1) / 2;
        const z = zs[0]!;
        // T-junction at (x1, ym) on the back edge!
        withTJunction.push([[x0, y0, z], [x1, y0, z], [x1, ym, z]]);
        withTJunction.push([[x0, y0, z], [x1, ym, z], [x0, y1, z]]);
        withTJunction.push([[x1, ym, z], [x1, y1, z], [x0, y1, z]]);
      } else {
        withTJunction.push(face);
      }
    }
    const shifted = transformFaces(withTJunction, 0, [sx, sy, 0]);
    f.product("Level 1", "IFCSTAIR", "Survey stair", [0, 0, 0], f.body([brep(f, shifted)], "Body", "Brep"), ".STRAIGHT_RUN_STAIR.");

    const { stairs, linked } = importArch(f.text());
    expect(linked).toEqual([]);
    expect(stairs).toHaveLength(1);
    expect(stairs[0]).toMatchObject({
      start: { x: sx, y: sy + 500 },
      end: { x: sx + 750, y: sy + 500 },
      widthMm: 1000,
      risers: 4,
    });
  });
});
