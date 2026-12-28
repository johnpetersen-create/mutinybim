/**
 * @jest-environment node
 *
 * An upright rectangular duct comes in turned the way the file draws it. Its record keeps the direction of its width,
 * so it isn't drawn along a default or along whatever it joins.
 *
 * Fails before the fix: a 600 x 300 riser (600 along x) was drawn 300 along x and 600 along y.
 */
import { landImport, segmentRings, segmentWidthAxis, type ModelState, type RunFitting, type RunSegment } from "@permitzip/bim-kernel";
import { exportIfc, importIfc } from "../src";
import { hostModel, type IfcText } from "./i9-fixtures";
import { fitting, join, linkedReasons, plan, port, start, type P3 } from "./revit-mep-fixtures";

const SUPPLY = { "System Classification": "Supply Air", "System Name": "Mechanical Supply Air 1" };
const PROJECT = { id: "2c9a7e14-5b3d-4f86-a1e0-7d4c3b2a1f09", name: "Upright ducts" };
const rad = (deg: number) => (deg * Math.PI) / 180;
const X = (deg: number): P3 => [Math.cos(rad(deg)), Math.sin(rad(deg)), 0];
const Y = (deg: number): P3 => [-Math.sin(rad(deg)), Math.cos(rad(deg)), 0];

/** A duct from `at` along `push` for `length`: a rectangle `x` by `y`, its x along `xDir`. */
function box(t: IfcText, at: P3, push: P3, xDir: P3, x: number, y: number, length: number, stated?: number, name = "Riser"): number {
  const id = t.product("Level 1", "IFCDUCTSEGMENT", name, [0, 0, 0], t.body([t.extrude(t.rect(x, y), length, t.axis3(at, push, xDir))]), "$");
  t.pset("Mechanical", [id], SUPPLY);
  if (stated !== undefined) {
    const length = t.add("IFCPROPERTYSINGLEVALUE", `'Length',$,IFCLENGTHMEASURE(${stated}.),$`);
    const set = t.add("IFCPROPERTYSET", `${t.guid()},$,'Dimensions',$,(#${length})`);
    t.add("IFCRELDEFINESBYPROPERTIES", `${t.guid()},$,$,$,(#${id}),#${set}`);
  }
  return id;
}

const runsOf = (model: ModelState) => Object.values(model.elements).filter((e): e is RunSegment => e.kind === "run_segment");
const isPlumb = (s: RunSegment) => Math.hypot(s.end.x - s.start.x, s.end.y - s.start.y) < 100;

function landed(t: IfcText): ModelState {
  const { model, dropped } = landImport(hostModel(), plan(t).records);
  expect(dropped).toEqual([]);
  return model;
}

/** The plan corners of a run's drawn section at its start, from its centre. */
function drawn(model: ModelState, run: RunSegment): Array<[number, number]> {
  const ring = segmentRings(model.elements, run).start;
  return [1, -1].flatMap((i) => [1, -1].map((j): [number, number] => [i * ring.a.x + j * ring.b.x, i * ring.a.y + j * ring.b.y]));
}

/** The corners the file draws: `x` along `deg`, `y` square to it. */
const filed = (x: number, y: number, deg: number): Array<[number, number]> =>
  [1, -1].flatMap((i) => [1, -1].map((j): [number, number] => [(i * x * X(deg)[0] + j * y * Y(deg)[0]) / 2, (i * x * X(deg)[1] + j * y * Y(deg)[1]) / 2]));

function sameCorners(got: Array<[number, number]>, want: Array<[number, number]>): void {
  for (const w of want) expect(Math.min(...got.map((g) => Math.hypot(g[0] - w[0], g[1] - w[1])))).toBeLessThan(0.2);
}

const ANGLES = [0, 15, 30, 39.9, 40.1, 45, 60, 90, 120, 135, 180, 270, 315];

describe.each([[600, 300], [300, 600]])("an upright duct %i by %i", (x, y) => {
  it.each(ANGLES)("turned %d° in plan is drawn as the file has it, up or down, and again after export and import", (deg) => {
    for (const push of [[0, 0, 1], [0, 0, -1]] as P3[]) {
      const t = start();
      box(t, [1000, 2000, 3000], push, X(deg), x, y, 2000);
      const model = landed(t);
      const [run] = runsOf(model);
      sameCorners(drawn(model, run!), filed(x, y, deg));

      const back = importIfc(exportIfc({ model, project: PROJECT, timeStamp: "2026-12-21T00:00:00" }).text, { model: hostModel(), referenceId: "ref2", sourceKey: "v1", sourceId: "v1", label: "Back", disciplines: ["mechanical"] });
      const again = landImport(hostModel(), back.records).model;
      const [second] = runsOf(again);
      sameCorners(drawn(again, second!), filed(x, y, deg));
      expect(second!.size).toEqual(run!.size);
    }
  });

  it("drawn as its side pushed across, with its length stated, is turned as the file has it", () => {
    for (const deg of ANGLES) {
      const t = start();
      // The side: x wide and 2,000 high, pushed y across.
      box(t, [0, 0, 4000], Y(deg), X(deg), x, 2000, y, 2000);
      const model = landed(t);
      const [run] = runsOf(model);
      expect(isPlumb(run!)).toBe(true);
      sameCorners(drawn(model, run!), filed(x, y, deg));
    }
  });
});

it("two upright ducts of one shape name their sides alike, whichever side each lists first", () => {
  const t = start();
  box(t, [0, 0, 0], [0, 0, 1], X(45), 600, 300, 2000);
  box(t, [5000, 0, 0], [0, 0, 1], Y(45), 300, 600, 2000);
  const [a, b] = runsOf(landed(t));
  expect(a!.size).toEqual(b!.size);
  expect(a!.widthAxis).toEqual(b!.widthAxis);
});

describe("ducts with no turn to keep", () => {
  it("a square upright duct along x and y comes in as before; one turned 30° keeps its turn", () => {
    const t = start();
    box(t, [0, 0, 0], [0, 0, 1], X(0), 400, 400, 2000);
    box(t, [5000, 0, 0], [0, 0, 1], X(30), 400, 400, 2000);
    const model = landed(t);
    const [plain, turned] = runsOf(model).sort((a, b) => a.start.x - b.start.x);
    expect(plain!.widthAxis).toBeUndefined();
    sameCorners(drawn(model, plain!), filed(400, 400, 0));
    sameCorners(drawn(model, turned!), filed(400, 400, 30));
  });

  it("a round upright duct keeps none", () => {
    const t = start();
    const id = t.product("Level 1", "IFCDUCTSEGMENT", "Round", [0, 0, 0], t.body([t.extrude(t.circle(100), 2000, t.axis3([0, 0, 0]))]), "$");
    t.pset("Mechanical", [id], SUPPLY);
    expect(runsOf(landed(t))[0]!.widthAxis).toBeUndefined();
  });

  it.each([0, 30, 90, 200])("a level duct heading %d° keeps its width level and its height up, and stores no direction", (deg) => {
    for (const [xDir, x, y] of [[Y(deg), 600, 300], [[0, 0, 1], 300, 600]] as Array<[P3, number, number]>) {
      const t = start();
      box(t, [0, 0, 3000], X(deg), xDir, x, y, 2000);
      const [run] = runsOf(landed(t));
      expect(run!.size).toEqual({ shape: "rect", width: 600, height: 300 });
      expect(run!.widthAxis).toBeUndefined();
    }
  });

  it.each([22.5, 45, 60, 80])("a duct sloped %d° keeps its level side as its width, whichever side the file lists first", (slope) => {
    const along: P3 = [Math.cos(rad(slope)), 0, Math.sin(rad(slope))];
    const up: P3 = [-Math.sin(rad(slope)), 0, Math.cos(rad(slope))];
    for (const [xDir, x, y] of [[[0, 1, 0], 600, 300], [up, 300, 600]] as Array<[P3, number, number]>) {
      const t = start();
      box(t, [0, 0, 1000], along, xDir, x, y, 2000);
      const run = plan(t).records.find((r): r is RunSegment => r.kind === "run_segment");
      expect(run!.size).toEqual({ shape: "rect", width: 600, height: 300 });
      expect(run!.widthAxis).toBeUndefined();
    }
  });
});

describe("turn about a level or sloped run", () => {
  // Roll the section around the run centreline. A side extrusion represents
  // the same box with its stated length on a profile edge instead of the push.
  function rolled(slope: number, roll: number, side: boolean) {
    const t = start();
    const c = Math.cos(rad(slope)), s = Math.sin(rad(slope));
    const along: P3 = [c, 0, s];
    const width: P3 = [-s * Math.sin(rad(roll)), Math.cos(rad(roll)), c * Math.sin(rad(roll))];
    if (side) box(t, [0, 0, 3000], width, along, 2000, 300, 600, 2000);
    else box(t, [0, 0, 3000], along, width, 600, 300, 2000);
    return plan(t);
  }

  it.each([[0, 20], [30, -20], [86, 5]])("leaves a run at %d° with a %d° roll linked instead of straightening its body", (slope, roll) => {
    for (const side of [false, true]) {
      const result = rolled(slope, roll, side);
      expect(result.records.filter((r) => r.kind === "run_segment")).toHaveLength(0);
      expect(linkedReasons(result)).toEqual(["its rectangular section is turned about its own length"]);
    }
  });

  it.each([0, 30, 86])("at %d° accepts either side as the level width, including file rounding", (slope) => {
    for (const side of [false, true]) {
      for (const roll of [0.1, 90]) {
        const result = rolled(slope, roll, side);
        expect(linkedReasons(result)).toEqual([]);
        const run = result.records.find((r): r is RunSegment => r.kind === "run_segment");
        expect(run?.size).toEqual(roll === 90 ? { shape: "rect", width: 300, height: 600 } : { shape: "rect", width: 600, height: 300 });
      }
    }
  });
});

describe("next to an elbow", () => {
  /** A level 600 x 300 duct heading `deg` to the corner, a bend, and a riser `x` along the leg's own width by `y`, turned `twist` more. */
  function corner(deg: number, x: number, y: number, twist = 0, up = 1): IfcText {
    const t = start();
    const h = X(deg);
    const at: P3 = [h[0] * 3000, h[1] * 3000, 5000];
    const leg = box(t, [0, 0, 5000], h, Y(deg), 600, 300, 3000, undefined, "Leg");
    const riser = box(t, at, [0, 0, up], Y(deg + twist), x, y, 2000);
    const legEnd = port(t, leg, "End", at, h);
    const riserEnd = port(t, riser, "Start", at, [0, 0, -up]);
    const bend = fitting(t, "IFCDUCTFITTING", "Elbow", at, [[at[0] - h[0] * 0.5, at[1] - h[1] * 0.5, at[2]], [at[0], at[1], at[2] + up * 0.5]]);
    t.pset("Mechanical", [bend.id], SUPPLY);
    join(t, legEnd, bend.ports[0]!);
    join(t, riserEnd, bend.ports[1]!);
    return t;
  }

  it.each([0, 30, 45, 90, 135, 210])("the riser lies as the file draws it and the elbow comes in, the leg heading %d°", (deg) => {
    for (const up of [1, -1]) {
      const model = landed(corner(deg, 600, 300, 0, up));
      expect(linkedReasons(plan(corner(deg, 600, 300, 0, up)))).toEqual([]);
      const riser = runsOf(model).find(isPlumb)!;
      sameCorners(drawn(model, riser), filed(600, 300, deg + 90));
      const elbow = Object.values(model.elements).find((e): e is RunFitting => e.kind === "run_fitting");
      expect(elbow?.fittingType).toBe("elbow");
      expect(riser.links.start?.elementId).toBe(elbow!.id);
    }
  });

  it.each([[300, 600, 0], [600, 300, 30]])("a riser %i along the leg's width by %i, turned %d°, keeps its own lie, and the elbow no single bend can be stays linked", (x, y, twist) => {
    const t = corner(0, x, y, twist);
    expect(linkedReasons(plan(t))).toEqual(["the upright run it joins is turned about its own length from the other run"]);
    const model = landed(t);
    const riser = runsOf(model).find(isPlumb)!;
    sameCorners(drawn(model, riser), filed(x, y, 90 + twist));
    expect(Math.abs(segmentWidthAxis(model.elements, riser).z)).toBe(0);
  });
});

describe("a riser names its sides the way the run it joins lies, as the kernel draws it (#222)", () => {
  /** The level leg heading `deg`, an elbow, a riser `x` by `y` with its x along `riserX`, and, if `upper`, a second riser on top of it. */
  function bendUp(deg: number, riserX: P3, x: number, y: number, upper = false): IfcText {
    const t = start();
    const h = X(deg);
    const at: P3 = [h[0] * 3000, h[1] * 3000, 5000];
    const leg = box(t, [0, 0, 5000], h, Y(deg), 600, 300, 3000, undefined, "Leg");
    const riser = box(t, at, [0, 0, 1], riserX, x, y, 2000);
    const bend = fitting(t, "IFCDUCTFITTING", "Elbow", at, [[at[0] - h[0] * 0.5, at[1] - h[1] * 0.5, at[2]], [at[0], at[1], at[2] + 0.5]]);
    t.pset("Mechanical", [bend.id], SUPPLY);
    join(t, port(t, leg, "End", at, h), bend.ports[0]!);
    join(t, port(t, riser, "Start", at, [0, 0, -1]), bend.ports[1]!);
    if (upper) {
      const top: P3 = [at[0], at[1], 7000];
      // The upper riser lists its sides the other way round from the lower one: the same body.
      const second = box(t, top, [0, 0, 1], [-riserX[1], riserX[0], 0], y, x, 2000, undefined, "Upper");
      join(t, port(t, riser, "End", top, [0, 0, 1]), port(t, second, "Start", top, [0, 0, -1]));
    }
    return t;
  }
  const within = (a: { x: number; y: number; z: number } | undefined, b: P3) => Math.abs((a?.x ?? 0) * b[0] + (a?.y ?? 0) * b[1] + (a?.z ?? 0) * b[2]);

  it.each([0, 30, 90, 135, 200])("out of a leg heading %d°, its width is the leg's width, whichever side the file lists first", (deg) => {
    for (const [riserX, x, y] of [[Y(deg), 600, 300], [X(deg + 180), 300, 600]] as Array<[P3, number, number]>) {
      const t = bendUp(deg, riserX, x, y);
      expect(linkedReasons(plan(t))).toEqual([]);
      const model = landed(t);
      const riser = runsOf(model).find(isPlumb)!;
      expect(riser.size).toEqual({ shape: "rect", width: 600, height: 300 });
      expect(within(segmentWidthAxis(model.elements, riser), Y(deg))).toBeCloseTo(1, 6);
      sameCorners(drawn(model, riser), filed(600, 300, deg + 90));
    }
  });

  it("our own export of such a riser reads back with the same width, height and lie, at any heading", () => {
    for (const deg of [0, 30, 90, 135, 200]) {
      const model = landed(bendUp(deg, Y(deg), 600, 300));
      const riser = runsOf(model).find(isPlumb)!;
      const back = importIfc(exportIfc({ model, project: PROJECT, timeStamp: "2026-12-21T00:00:00" }).text, { model: hostModel(), referenceId: "ref2", sourceKey: "v1", sourceId: "v1", label: "Back", disciplines: ["mechanical"] });
      const again = landImport(hostModel(), back.records).model;
      const second = runsOf(again).find(isPlumb)!;
      expect(second.size).toEqual(riser.size);
      expect(within(segmentWidthAxis(again.elements, second), Y(deg))).toBeCloseTo(1, 6);
      sameCorners(drawn(again, second), filed(600, 300, deg + 90));
    }
  });

  it("a riser on top of that one, joined straight to it, is named the same way, and the two join", () => {
    for (const deg of [0, 90]) {
      const model = landed(bendUp(deg, Y(deg), 600, 300, true));
      const risers = runsOf(model).filter(isPlumb);
      expect(risers).toHaveLength(2);
      for (const r of risers) {
        expect(r.size).toEqual({ shape: "rect", width: 600, height: 300 });
        expect(within(segmentWidthAxis(model.elements, r), Y(deg))).toBeCloseTo(1, 6);
      }
      const upper = risers.find((r) => r.start.z > 6000)!;
      expect(upper.links.start?.elementId).toBe(risers.find((r) => r !== upper)!.id);
    }
  });

  it("out of a leg rolled about its own length, which stays linked, it is named as with nothing to follow", () => {
    const t = start();
    const at: P3 = [0, 3000, 5000];
    const roll = rad(20);
    const leg = box(t, [0, 0, 5000], [0, 1, 0], [-Math.cos(roll), 0, Math.sin(roll)], 600, 300, 3000, undefined, "Leg");
    const riser = box(t, at, [0, 0, 1], X(0), 600, 300, 2000);
    const bend = fitting(t, "IFCDUCTFITTING", "Elbow", at, [[0, 2999.5, 5000], [0, 3000, 5000.5]]);
    t.pset("Mechanical", [bend.id], SUPPLY);
    join(t, port(t, leg, "End", at, [0, 1, 0]), bend.ports[0]!);
    join(t, port(t, riser, "Start", at, [0, 0, -1]), bend.ports[1]!);
    expect(linkedReasons(plan(t))).toContain("its rectangular section is turned about its own length");
    const model = landImport(hostModel(), plan(t).records).model;
    const up = runsOf(model).find(isPlumb)!;
    // Not followed: a leg that is the 600 side along x would have named the riser 600 x 300.
    expect(up.size).toEqual({ shape: "rect", width: 300, height: 600 });
    sameCorners(drawn(model, up), filed(600, 300, 0));
  });

  it("with nothing level to follow, it is named as before: its width is the side nearer north-south", () => {
    for (const [xDir, x, y] of [[X(0), 600, 300], [X(90), 300, 600]] as Array<[P3, number, number]>) {
      const t = start();
      box(t, [0, 0, 0], [0, 0, 1], xDir, x, y, 2000);
      const [run] = runsOf(landed(t));
      expect(run!.size).toEqual({ shape: "rect", width: 300, height: 600 });
    }
  });
});

describe("two upright ducts in one line", () => {
  function stack(second: readonly [number, number, number], transition: boolean): IfcText {
    const t = start();
    const a = box(t, [0, 0, 0], [0, 0, 1], X(0), 600, 300, 2000, undefined, "Lower");
    const b = box(t, [0, 0, 2000], [0, 0, 1], X(second[2]), second[0], second[1], 2000, undefined, "Upper");
    const top = port(t, a, "End", [0, 0, 2000], [0, 0, 1]);
    const foot = port(t, b, "Start", [0, 0, 2000], [0, 0, -1]);
    if (!transition) join(t, top, foot);
    else {
      const f = fitting(t, "IFCDUCTFITTING", "Reducer", [0, 0, 2000], [[0, 0, 1999.5], [0, 0, 2000.5]]);
      t.pset("Mechanical", [f.id], SUPPLY);
      join(t, top, f.ports[0]!);
      join(t, foot, f.ports[1]!);
    }
    return t;
  }

  it("join end to end when they lie alike, though the file lists their sides the other way; turned a quarter, they stay apart", () => {
    const alike = runsOf(landed(stack([300, 600, 90], false)));
    expect(alike.every((r) => r.links.start || r.links.end)).toBe(true);
    const crossed = landed(stack([600, 300, 90], false));
    expect(runsOf(crossed).every((r) => !r.links.start && !r.links.end)).toBe(true);
  });

  it("take a transition between sides that lie alike (600 x 300 to 400 x 300); one turned 30° from the other leaves it linked", () => {
    const model = landed(stack([300, 400, 90], true));
    expect(Object.values(model.elements).some((e) => e.kind === "run_fitting" && e.fittingType === "transition")).toBe(true);
    const upper = runsOf(model).find((r) => r.start.z > 1000)!;
    sameCorners(drawn(model, upper), filed(400, 300, 0));
    expect(linkedReasons(plan(stack([400, 300, 30], true)))).toEqual(["the upright run it joins is turned about its own length from the other run"]);
  });
});
