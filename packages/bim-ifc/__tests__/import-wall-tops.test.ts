/**
 * @jest-environment node
 *
 * A wall whose top isn't level along its length (a gable, a wall stepped down at one end, a dormer cheek cut to the
 * roof's pitch) converts with that top kept as its body profile, as the file has it: from half-spaces that clip an
 * extruded wall (Revit), or from the top faces of a brep wall (ArchiCAD). A top that slopes across the wall's
 * thickness, or a cut that takes only part of its thickness away, can't be said by a wall record, so that wall stays
 * linked and says why. Synthetic STEP only.
 *
 * Fails on main: every such wall stayed linked as "its shape is cut by another shape" or "its shape is a mesh".
 */
import type { Wall } from "@permitzip/bim-kernel";
import { exportIfc, importIfc } from "../src";
import { hostModel, IfcText } from "./i9-fixtures";

type P2 = readonly [number, number];
type P3 = readonly [number, number, number];

const opts = { model: hostModel(), referenceId: "ref", sourceKey: "v1", sourceId: "ver-1", label: "Tops", disciplines: ["architecture"] };

/** A cut removing what lies above a plane through `at` with upward normal `n`, over the plan polygon `within` (else everywhere). */
interface Cut {
  readonly at: P3;
  readonly n: P3;
  readonly within?: readonly P2[];
}

/** A wall `length` x `thickness` (centred on its line, which runs along +x from the origin), `height` tall, clipped by `cuts`. */
function clippedWall(t: IfcText, name: string, length: number, thickness: number, height: number, cuts: readonly Cut[], at: P3 = [0, 0, 0]): number {
  let solid = t.extrude(t.rect(length, thickness, [length / 2, 0]), height);
  for (const cut of cuts) {
    // AgreementFlag FALSE: the normal (up) points into the removed part, as Revit writes a wall's top cut.
    const plane = t.add("IFCPLANE", `#${t.axis3(cut.at, cut.n)}`);
    const half = cut.within
      ? t.add("IFCPOLYGONALBOUNDEDHALFSPACE", `#${plane},.F.,#${t.axis3([0, 0, 0])},#${t.add("IFCPOLYLINE", `(${[...cut.within, cut.within[0] as P2].map(([x, y]) => `#${t.pt(x, y)}`).join(",")})`)}`)
      : t.add("IFCHALFSPACESOLID", `#${plane},.F.`);
    solid = t.add("IFCBOOLEANCLIPPINGRESULT", `.DIFFERENCE.,#${solid},#${half}`);
  }
  return t.product("Level 1", "IFCWALL", name, at, t.body([solid], "Body", "Clipping"), ".STANDARD.", { axis: [1, 0, 0] });
}

/** A plane's upward normal rising `rise` per `run` along x (or across, along y). */
const pitch = (rise: number, run: number, across = false): P3 => {
  const l = Math.hypot(rise, run);
  return across ? [0, -rise / l, run / l] : [-rise / l, 0, run / l];
};

function brep(f: IfcText, faces: readonly (readonly P3[])[]): number {
  const loop = (pts: readonly P3[]) => f.add("IFCPOLYLOOP", `(${pts.map(([x, y, z]) => `#${f.pt(x, y, z)}`).join(",")})`);
  const ids = faces.map((pts) => f.add("IFCFACE", `(#${f.add("IFCFACEOUTERBOUND", `#${loop(pts)},.T.`)})`));
  return f.add("IFCFACETEDBREP", `#${f.add("IFCCLOSEDSHELL", `(${ids.map((id) => `#${id}`).join(",")})`)}`);
}

function brepWall(f: IfcText, name: string, at: P3, faces: readonly (readonly P3[])[]): number {
  return f.product("Level 1", "IFCWALL", name, at, f.body([brep(f, faces)], "Body", "Brep"), ".STANDARD.", { axis: [1, 0, 0] });
}

const wallsOf = (plan: ReturnType<typeof importIfc>) => plan.records.filter((r): r is Wall => r.kind === "wall");
const classOf = (plan: ReturnType<typeof importIfc>, classId: string) => plan.report.classes.find((c) => c.classId === classId);
/** A wall's body profile as [x, base, top] along +x, whichever end the wall starts from. */
const profile = (w: Wall | undefined) => {
  const rows = w?.bodyProfile?.map((p) => [w.start.x < w.end.x ? w.start.x + p.atMm : w.start.x - p.atMm, p.baseMm, p.topMm]);
  return rows && w && w.start.x > w.end.x ? rows.reverse() : rows;
};

describe("a wall whose top isn't level along its length", () => {
  it("a gable clipped by two bounded half-spaces converts with its top as the file has it", () => {
    const t = IfcText.start();
    t.storey("Level 1", 0);
    // 8000 long, 4000 tall; the top falls to 3000 at each end, the ridge in the middle.
    clippedWall(t, "Gable", 8000, 200, 4000, [
      { at: [0, 0, 3000], n: pitch(1000, 4000), within: [[0, -100], [4000, -100], [4000, 100], [0, 100]] },
      { at: [8000, 0, 3000], n: pitch(-1000, 4000), within: [[4000, -100], [8000, -100], [8000, 100], [4000, 100]] },
    ]);
    const plan = importIfc(t.text(), opts);
    expect(classOf(plan, "arch.wall")).toMatchObject({ converted: 1, linked: [] });
    const [wall] = wallsOf(plan);
    expect(wall).toMatchObject({ height: 4000, thickness: 200 });
    expect(profile(wall)).toEqual([[0, 0, 3000], [4000, 0, 4000], [8000, 0, 3000]]);
  });

  it("a gable clipped by two unbounded half-spaces reads the ridge where the planes meet", () => {
    const t = IfcText.start();
    t.storey("Level 1", 0);
    clippedWall(t, "Gable", 8000, 200, 5000, [
      { at: [0, 0, 3000], n: pitch(1000, 4000) },
      { at: [8000, 0, 3000], n: pitch(-1000, 4000) },
    ]);
    const plan = importIfc(t.text(), opts);
    const [wall] = wallsOf(plan);
    expect(wall).toMatchObject({ height: 4000 });
    expect(profile(wall)).toEqual([[0, 0, 3000], [4000, 0, 4000], [8000, 0, 3000]]);
  });

  it("a top stepped down over part of its length converts with the step", () => {
    const t = IfcText.start();
    t.storey("Level 1", 0);
    clippedWall(t, "Stepped", 6000, 200, 3000, [{ at: [0, 0, 2500], n: [0, 0, 1], within: [[-10, -200], [2000, -200], [2000, 200], [-10, 200]] }]);
    const [wall] = wallsOf(importIfc(t.text(), opts));
    expect(wall).toMatchObject({ height: 3000 });
    expect(profile(wall)).toEqual([[0, 0, 2500], [2000, 0, 2500], [2000, 0, 3000], [6000, 0, 3000]]);
  });

  it("a step whose edge is a fraction of a degree off square steps where the edge starts", () => {
    const t = IfcText.start();
    t.storey("Level 1", 0);
    // The cut's end runs from 2000 at one face to 2000.8 at the other: a 0.8 mm sliver where the faces differ.
    clippedWall(t, "Skewed step", 6000, 200, 3000, [{ at: [0, 0, 2500], n: [0, 0, 1], within: [[-10, -200], [2000, -200], [2000, -100], [2000.8, 100], [2000.8, 200], [-10, 200]] }]);
    const [wall] = wallsOf(importIfc(t.text(), opts));
    expect(profile(wall)).toEqual([[0, 0, 2500], [2000, 0, 2500], [2000, 0, 3000], [6000, 0, 3000]]);
  });

  it("a cut that lowers the whole top makes a flat wall that tall", () => {
    const t = IfcText.start();
    t.storey("Level 1", 0);
    clippedWall(t, "Lowered", 6000, 200, 3000, [{ at: [0, 0, 2500], n: [0, 0, 1] }]);
    const [wall] = wallsOf(importIfc(t.text(), opts));
    expect(wall).toMatchObject({ height: 2500 });
    expect(wall?.bodyProfile).toBeUndefined();
  });

  it("keeps the base offset of a wall that stands above its level", () => {
    const t = IfcText.start();
    t.storey("Level 1", 0);
    clippedWall(t, "Raised", 4000, 200, 3000, [{ at: [0, 0, 2000], n: pitch(500, 4000) }], [0, 0, 300]);
    const [wall] = wallsOf(importIfc(t.text(), opts));
    expect(profile(wall)).toEqual([[0, 300, 2300], [4000, 300, 2800]]);
    expect(wall).toMatchObject({ height: 2500, placement: { startOffsetMm: 300, endOffsetMm: 300 } });
  });

  it("brings in a door in a gable wall", () => {
    const t = IfcText.start();
    t.storey("Level 1", 0);
    const id = clippedWall(t, "Gable", 8000, 200, 4000, [
      { at: [0, 0, 3000], n: pitch(1000, 4000) },
      { at: [8000, 0, 3000], n: pitch(-1000, 4000) },
    ]);
    t.door("Level 1", id, [0, 0], 4000, 900, 2100, "D1");
    const plan = importIfc(t.text(), opts);
    expect(classOf(plan, "arch.wall")).toMatchObject({ converted: 1, linked: [] });
    expect(classOf(plan, "arch.door")).toMatchObject({ converted: 1, linked: [] });
  });

  it("a brep wall whose top runs from 3000 to 3500 along its length converts with that top", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    brepWall(f, "Sloped", [0, 0, 0], [
      [[0, -100, 0], [0, 100, 0], [4000, 100, 0], [4000, -100, 0]],
      [[0, -100, 3000], [4000, -100, 3500], [4000, 100, 3500], [0, 100, 3000]],
      [[0, -100, 0], [4000, -100, 0], [4000, -100, 3500], [0, -100, 3000]],
      [[0, 100, 0], [0, 100, 3000], [4000, 100, 3500], [4000, 100, 0]],
      [[0, -100, 0], [0, -100, 3000], [0, 100, 3000], [0, 100, 0]],
      [[4000, -100, 0], [4000, 100, 0], [4000, 100, 3500], [4000, -100, 3500]],
    ]);
    const plan = importIfc(f.text(), opts);
    expect(classOf(plan, "arch.wall")).toMatchObject({ converted: 1, linked: [] });
    const [wall] = wallsOf(plan);
    expect(wall).toMatchObject({ height: 3500, thickness: 200 });
    expect(profile(wall)).toEqual([[0, 0, 3000], [4000, 0, 3500]]);
  });

  it("a brep gable (a pentagon pushed through the wall's thickness) converts with its ridge", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    const face: P2[] = [[0, 0], [6000, 0], [6000, 2500], [3000, 4000], [0, 2500]];
    const at = (y: number) => face.map(([x, z]): P3 => [x, y, z]);
    const sides = face.map(([x, z], i): P3[] => {
      const [nx, nz] = face[(i + 1) % face.length] as P2;
      return [[x, -100, z], [nx, -100, nz], [nx, 100, nz], [x, 100, z]];
    });
    brepWall(f, "Gable", [0, 0, 0], [at(-100), at(100).reverse(), ...sides]);
    const [wall] = wallsOf(importIfc(f.text(), opts));
    expect(wall).toMatchObject({ height: 4000 });
    expect(profile(wall)).toEqual([[0, 0, 2500], [3000, 0, 4000], [6000, 0, 2500]]);
  });
});

describe("a wall whose top slopes across its thickness (Issue #938)", () => {
  it("converts an eaves wall clipped by a half-space tilting across its thickness with exact per-face top heights", () => {
    const t = IfcText.start();
    t.storey("Level 1", 0);
    // Exact BasicHouse eaves wall: 6000 x 540 x 2535 mm clipped by half-space through (0, -270, 2535) with normal (0, 0.2425, 0.9701).
    clippedWall(t, "Eaves", 6000, 540, 2535, [{ at: [0, -270, 2535], n: [0, 0.2425, 0.9701] }]);
    const plan = importIfc(t.text(), opts);
    expect(classOf(plan, "arch.wall")).toMatchObject({ converted: 1, linked: [] });
    const [wall] = wallsOf(plan);
    expect(wall).toMatchObject({ height: 2535, thickness: 540 });
    expect(wall?.bodyProfile).toEqual([
      { atMm: 0, baseMm: 0, topMm: 2467.5, leftTopMm: 2400, rightTopMm: 2535 },
      { atMm: 6000, baseMm: 0, topMm: 2467.5, leftTopMm: 2400, rightTopMm: 2535 },
    ]);
  });

  it("brings in hosted doors and windows in an eaves wall clipped by a bounded half-space", () => {
    const t = IfcText.start();
    t.storey("Level 1", 0);
    const wallId = clippedWall(t, "Eaves", 6000, 540, 2535, [{
      at: [0, -270, 2535],
      n: [0, 0.2425, 0.9701],
      within: [[-100, -400], [6100, -400], [6100, 400], [-100, 400]],
    }]);
    t.door("Level 1", wallId, [0, 0], 1500, 900, 2100, "D1");
    t.window("Level 1", wallId, [0, 0], 4000, 1200, 1200, 900, "W1");
    const plan = importIfc(t.text(), opts);
    expect(classOf(plan, "arch.wall")).toMatchObject({ converted: 1, linked: [] });
    expect(classOf(plan, "arch.door")).toMatchObject({ converted: 1, linked: [] });
    expect(classOf(plan, "arch.window")).toMatchObject({ converted: 1, linked: [] });
    const [wall] = wallsOf(plan);
    expect(wall?.bodyProfile).toEqual([
      { atMm: 0, baseMm: 0, topMm: 2467.5, leftTopMm: 2400, rightTopMm: 2535 },
      { atMm: 6000, baseMm: 0, topMm: 2467.5, leftTopMm: 2400, rightTopMm: 2535 },
    ]);
  });

  it("converts a wall whose top slopes both along its length and across its thickness (including a gable + cross-slope)", () => {
    const t = IfcText.start();
    t.storey("Level 1", 0);
    // Two planes meeting at x = 4000, rising along x at 0.25 and falling across +y at 0.25 (so right is 100 mm taller than left on a 400 mm wall).
    const l = Math.hypot(0.25, 0.25, 1);
    clippedWall(t, "GableEaves", 8000, 400, 5000, [
      { at: [0, 0, 3000], n: [-0.25 / l, 0.25 / l, 1 / l] },
      { at: [8000, 0, 3000], n: [0.25 / l, 0.25 / l, 1 / l] },
    ]);
    const plan = importIfc(t.text(), opts);
    expect(classOf(plan, "arch.wall")).toMatchObject({ converted: 1, linked: [] });
    const [wall] = wallsOf(plan);
    expect(wall).toMatchObject({ height: 4050, thickness: 400 });
    expect(wall?.bodyProfile).toEqual([
      { atMm: 0, baseMm: 0, topMm: 3000, leftTopMm: 2950, rightTopMm: 3050 },
      { atMm: 4000, baseMm: 0, topMm: 4000, leftTopMm: 3950, rightTopMm: 4050 },
      { atMm: 8000, baseMm: 0, topMm: 3000, leftTopMm: 2950, rightTopMm: 3050 },
    ]);
  });

  it("converts a brep eaves wall and round-trips an eaves wall with hosted openings through IFC export and re-import", () => {
    const t = IfcText.start();
    t.storey("Level 1", 0);
    const wallId = clippedWall(t, "Eaves", 6000, 540, 2535, [{ at: [0, -270, 2535], n: [0, 0.2425, 0.9701] }]);
    t.door("Level 1", wallId, [0, 0], 1500, 900, 2100, "D1");
    t.window("Level 1", wallId, [0, 0], 4000, 1200, 1200, 900, "W1");
    const first = importIfc(t.text(), opts);
    expect(classOf(first, "arch.wall")).toMatchObject({ converted: 1, linked: [] });
    const base = hostModel();
    const elements = { ...base.elements };
    for (const r of first.records) elements[r.id] = r;
    const exported = exportIfc({
      model: { ...base, elements },
      project: { id: "rt-938", name: "Eaves Round Trip" },
      timeStamp: "2026-01-01T00:00:00Z",
    });
    expect(exported.text).toContain("IFCFACETEDBREP");
    // Constant Height is omitted from Qto_WallBaseQuantities when the top slopes across thickness.
    expect(exported.text).not.toContain("IFCQUANTITYLENGTH('Height'");
    const second = importIfc(exported.text, opts);
    expect(classOf(second, "arch.wall")).toMatchObject({ converted: 1, linked: [] });
    expect(classOf(second, "arch.door")).toMatchObject({ converted: 1, linked: [] });
    expect(classOf(second, "arch.window")).toMatchObject({ converted: 1, linked: [] });
    const [rtWall] = wallsOf(second);
    expect(rtWall).toMatchObject({ height: 2535, thickness: 540 });
    // World y = +270 face is 2400 mm and y = -270 face is 2535 mm, whichever direction the brep wall line runs.
    const sameDir = (rtWall?.start.x ?? 0) < (rtWall?.end.x ?? 0);
    const northTop = (p: NonNullable<Wall["bodyProfile"]>[number]) => (sameDir ? p.leftTopMm : p.rightTopMm);
    const southTop = (p: NonNullable<Wall["bodyProfile"]>[number]) => (sameDir ? p.rightTopMm : p.leftTopMm);
    expect(rtWall?.bodyProfile?.map((p) => [p.baseMm, p.topMm, northTop(p), southTop(p)])).toEqual([
      [0, 2467.5, 2400, 2535],
      [0, 2467.5, 2400, 2535],
    ]);
  });
});

describe("a wall whose top a wall record can't say stays linked", () => {
  const reason = "its top isn't one straight line across its thickness (stepped, or cut over part of it)";

  it("a cut that takes the top off only part of its thickness", () => {
    const t = IfcText.start();
    t.storey("Level 1", 0);
    clippedWall(t, "Rebate", 6000, 200, 3000, [{ at: [0, 0, 2800], n: [0, 0, 1], within: [[0, 0], [6000, 0], [6000, 100], [0, 100]] }]);
    const plan = importIfc(t.text(), opts);
    expect(classOf(plan, "arch.wall")).toMatchObject({ converted: 0, linked: [{ reason, count: 1 }] });
  });

  it("a bevel that only clips part of the thickness (creased top) stays linked", () => {
    const t = IfcText.start();
    t.storey("Level 1", 0);
    // Flat at 2535 over y in [-270, 0], sloping down from 2535 at y = 0 to 2467.5 at y = +270: a crease along the middle.
    clippedWall(t, "Creased", 6000, 540, 2535, [{ at: [0, 0, 2535], n: [0, 0.2425, 0.9701] }]);
    const plan = importIfc(t.text(), opts);
    expect(wallsOf(plan)).toEqual([]);
    expect(classOf(plan, "arch.wall")).toMatchObject({ converted: 0, linked: [{ reason, count: 1 }] });
  });

  it("a level cut from below raises its foot (see import-wall-trims-and-feet)", () => {
    const t = IfcText.start();
    t.storey("Level 1", 0);
    // AgreementFlag TRUE with the normal up: the removed part is below the plane.
    const solid = t.extrude(t.rect(6000, 200, [3000, 0]), 3000);
    const half = t.add("IFCHALFSPACESOLID", `#${t.add("IFCPLANE", `#${t.axis3([0, 0, 500], [0, 0, 1])}`)},.T.`);
    t.product("Level 1", "IFCWALL", "Under", [0, 0, 0], t.body([t.add("IFCBOOLEANCLIPPINGRESULT", `.DIFFERENCE.,#${solid},#${half}`)], "Body", "Clipping"), ".STANDARD.", { axis: [1, 0, 0] });
    const plan = importIfc(t.text(), opts);
    expect(classOf(plan, "arch.wall")).toMatchObject({ converted: 1, linked: [] });
    expect(wallsOf(plan)[0]).toMatchObject({ height: 2500, placement: { startOffsetMm: 500, endOffsetMm: 500 } });
  });

  it("a slab under a sloped cut still stays linked as cut", () => {
    const t = IfcText.start();
    t.storey("Level 1", 0);
    const solid = t.extrude(t.rect(6000, 4000, [3000, 0]), 300);
    const half = t.add("IFCHALFSPACESOLID", `#${t.add("IFCPLANE", `#${t.axis3([0, 0, 200], [0, 0, 1])}`)},.F.`);
    t.product("Level 1", "IFCSLAB", "Floor", [0, 0, 0], t.body([t.add("IFCBOOLEANCLIPPINGRESULT", `.DIFFERENCE.,#${solid},#${half}`)], "Body", "Clipping"), ".FLOOR.");
    const plan = importIfc(t.text(), opts);
    expect(plan.records.filter((r) => r.kind === "slab")).toEqual([]);
  });
});

/** A brep box from y0 to y1 across, 0 to `length` along, whose top runs from `z0` to `z1` along it. */
function slopedBox(y0: number, y1: number, length: number, z0: number, z1: number): P3[][] {
  return [
    [[0, y0, 0], [0, y1, 0], [length, y1, 0], [length, y0, 0]],
    [[0, y0, z0], [length, y0, z1], [length, y1, z1], [0, y1, z0]],
    [[0, y0, 0], [length, y0, 0], [length, y0, z1], [0, y0, z0]],
    [[0, y1, 0], [0, y1, z0], [length, y1, z1], [length, y1, 0]],
    [[0, y0, 0], [0, y0, z0], [0, y1, z0], [0, y1, 0]],
    [[length, y0, 0], [length, y1, 0], [length, y1, z1], [length, y0, z1]],
  ];
}

/** A wall written as one brep per layer, side by side. */
function layeredWall(f: IfcText, name: string, layers: readonly (readonly (readonly P3[])[])[]): number {
  return f.product("Level 1", "IFCWALL", name, [0, 0, 0], f.body(layers.map((faces) => brep(f, faces)), "Body", "Brep"), ".STANDARD.", { axis: [1, 0, 0] });
}

describe("a brep wall written as layers side by side, its top cut to a roof", () => {
  it("converts as one wall when the layers' tops agree", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    // A knee wall under a roof falling along it, one brep per layer.
    layeredWall(f, "Knee wall", [slopedBox(-100, 0, 4000, 1000, 1200), slopedBox(0, 100, 4000, 1000, 1200)]);
    const plan = importIfc(f.text(), opts);
    expect(classOf(plan, "arch.wall")).toMatchObject({ converted: 1, linked: [] });
    const [wall] = wallsOf(plan);
    expect(wall).toMatchObject({ thickness: 200, height: 1200 });
    expect(profile(wall)).toEqual([[0, 0, 1000], [4000, 0, 1200]]);
  });

  it("stays linked when one layer stands higher than the other", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    layeredWall(f, "Knee wall", [slopedBox(-100, 0, 4000, 1000, 1200), slopedBox(0, 100, 4000, 1050, 1250)]);
    const plan = importIfc(f.text(), opts);
    expect(classOf(plan, "arch.wall")).toMatchObject({ converted: 0, linked: [{ reason: "its top isn't one straight line across its thickness (stepped, or cut over part of it)", count: 1 }] });
  });
});

