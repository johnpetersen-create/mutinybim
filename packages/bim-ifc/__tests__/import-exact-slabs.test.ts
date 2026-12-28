/**
 * @jest-environment node
 *
 * An IfcSlab that is one exact closed solid, but that no slab or roof record can hold (a roof plate with its edges cut
 * at different angles, a plate square to its slope), comes in as a generic model of its exact shape and is written
 * back as the IfcSlab it came from. Anything short of one exact closed solid stays linked, saying why. Synthetic STEP
 * only.
 *
 * Fails without the change: every one of these stayed linked as "its shape is a mesh" or "it isn't flat".
 */
import {
  GLOBAL_PARTITION,
  MESH_FILE_KIND,
  decodeMeshFile,
  executeCommand,
  landImport,
  localBounds,
  meshFileBodies,
  meshFileInfoOf,
  planIfcImport,
  resolveGeometry,
  withUpgradePolicy,
  type BimElement,
  type PartInstance,
  type PartTypeElement,
} from "@permitzip/bim-kernel";
import { exportIfc, exportIfcOntoBase, importIfc, readIfcSource } from "../src";
import { bytesOfText, textOfBytes } from "../src/step-patch";
import { hostModel, IfcText } from "./i9-fixtures";

type V = readonly [number, number, number];
type Schema = "IFC4" | "IFC2X3";

const opts = { model: hostModel(), referenceId: "ref", sourceKey: "exact", sourceId: "v1", label: "Other tool", disciplines: ["architecture"], meshFiles: true };

function start(): IfcText {
  const t = IfcText.start();
  t.storey("Level 1", 0);
  return t;
}
const text = (t: IfcText, schema: Schema = "IFC4") => t.text().replace("FILE_SCHEMA(('IFC4'))", `FILE_SCHEMA(('${schema}'))`);

/** Faces, each its loops (outer first), as a shell of `kind`. */
function shell(t: IfcText, faces: readonly (readonly (readonly V[])[])[], kind = "IFCCLOSEDSHELL"): number {
  const ids = faces.map((loops) => t.add("IFCFACE", `(${loops.map((loop, i) => {
    const line = t.add("IFCPOLYLOOP", `(${loop.map((c) => `#${t.pt(...c)}`).join(",")})`);
    return `#${t.add(i === 0 ? "IFCFACEOUTERBOUND" : "IFCFACEBOUND", `#${line},.T.`)}`;
  }).join(",")})`));
  return t.add(kind, `(${ids.map((i) => `#${i}`).join(",")})`);
}
const brep = (t: IfcText, faces: readonly (readonly (readonly V[])[])[]) => t.add("IFCFACETEDBREP", `#${shell(t, faces)}`);

function slab(t: IfcText, items: readonly number[], rest = ".ROOF.", at: V = [2000, 3000, 2500]): number {
  return t.product("Level 1", "IFCSLAB", "Roof plate", at, t.body(items, "Body", "Brep"), rest, { tag: "RP-1" });
}

/** The faces of a plate between a bottom and a top outline, corner for corner, wound outwards; both outlines run counter-clockwise from above. */
function plate(bottom: readonly V[], top: readonly V[]): V[][][] {
  const sides = bottom.map((a, i) => {
    const j = (i + 1) % bottom.length;
    return [[a, bottom[j]!, top[j]!, top[i]!]];
  });
  return [[[...bottom].reverse()], [[...top]], ...sides];
}

const SLOPE = 0.7;
/** A corner of a plate on the slope (it rises along y), `up` square to the slope from its underside, its foot shifted by `lean` in plan. */
const on = (x: number, y: number, up = 0): V => [x, y - up * 0.5735, y * SLOPE + up * 0.8192];
/** A roof plate 200 thick, its left edge plumb in section, its right edge a hip cut on a slant, its eave square to the slope. */
const HIP_BOTTOM: V[] = [on(0, 0), on(4000, 0), on(2500, 3000), on(0, 3000)];
const upBy = (n: number, [x, y, z]: V, dx = 0, dy = 0): V => [x + dx, y + dy, z + dy * SLOPE + n];
const HIP_TOP: V[] = [upBy(200, HIP_BOTTOM[0]!, 0, -98), upBy(200, HIP_BOTTOM[1]!, 123, -98), upBy(200, HIP_BOTTOM[2]!, 74), upBy(200, HIP_BOTTOM[3]!)];
const hipPlate = () => plate(HIP_BOTTOM, HIP_TOP);

function volumeOf(faces: readonly (readonly (readonly V[])[])[]): number {
  let six = 0;
  for (const face of faces) for (const loop of face) for (let i = 1; i + 1 < loop.length; i++) {
    const [a, b, c] = [loop[0]!, loop[i]!, loop[i + 1]!];
    six += a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
  }
  return six / 6;
}

const read = (ifc: string, extra: Partial<typeof opts> = {}) => {
  const plan = importIfc(ifc, { ...opts, ...extra });
  const parts = plan.records.filter((r): r is PartInstance => r.kind === "part");
  const types = plan.records.filter((r): r is PartTypeElement => r.kind === "part_type");
  const mesh = plan.records.filter((r) => String(r.kind) === MESH_FILE_KIND).map((r) => meshFileInfoOf(r as BimElement)!);
  const linked = plan.report.classes.flatMap((c) => c.linked.map((l) => `${c.label}: ${l.reason}`));
  return { plan, parts, types, mesh, linked, slabs: plan.records.filter((r) => r.kind === "slab") };
};

/** The one part a file gives, with every corner of its mesh in the model's own coordinates, rounded to 0.001 mm. */
function meshCorners(got: ReturnType<typeof read>): string[] {
  const [part] = got.parts;
  const file = decodeMeshFile([...(got.plan.meshFiles?.values() ?? [])][0]!);
  if (!part || typeof file === "string") throw new Error("no mesh part");
  const a = (part.rotationDeg * Math.PI) / 180;
  const out = new Set<string>();
  for (let i = 0; i < file.positions.length; i += 3) {
    const [x, y, z] = [file.positions[i]!, file.positions[i + 1]!, file.positions[i + 2]!];
    out.add([part.position.x + x * Math.cos(a) - y * Math.sin(a), part.position.y + x * Math.sin(a) + y * Math.cos(a), part.offsetMm + z].map((n) => (Math.round(n * 1000) / 1000 + 0).toString()).join(","));
  }
  return [...out].sort();
}
const placed = (corners: readonly V[], at: V = [2000, 3000, 2500]) => corners.map((c) => c.map((n, i) => (Math.round((n + at[i]!) * 1000) / 1000 + 0).toString()).join(",")).sort();

/** The box round the one part a file gives, in the model's own coordinates (these parts aren't turned). */
function boxOf(got: ReturnType<typeof read>) {
  const [part] = got.parts;
  const { min, max } = localBounds(resolveGeometry(got.types[0]!.definition));
  expect(part!.rotationDeg).toBe(0);
  const at = [part!.position.x, part!.position.y, part!.offsetMm] as const;
  return { min: min.map((n, i) => n + at[i]!), max: max.map((n, i) => n + at[i]!) };
}

/** Import, land, export and import again. */
function roundTrip(ifc: string) {
  const first = read(ifc);
  for (const [digest, bytes] of first.plan.meshFiles ?? []) expect(meshFileBodies.add(opts.model.modelId, digest, bytes)).toBeNull();
  const landed = withUpgradePolicy(() => true, () => landImport(opts.model, first.plan.records));
  expect(landed.dropped).toEqual([]);
  const out = exportIfc({ model: landed.model, project: { id: "p", name: "Slabs" }, timeStamp: "2026-12-21T00:00:00" }).text;
  return { first, out, second: read(out) };
}

afterEach(() => meshFileBodies.clear());

describe("importIfc: a slab no slab or roof record holds comes in as a generic model of its exact shape", () => {
  it("a sloped plate with its edges cut at different angles: every corner where the file has it, its volume the file's", () => {
    const t = start();
    slab(t, [brep(t, hipPlate())]);
    const got = read(text(t));
    expect(got.linked).toEqual([]);
    expect(got.slabs).toEqual([]);
    expect(got.parts).toHaveLength(1);
    expect(got.parts[0]).toMatchObject({ levelId: "L1", position: { x: 2000, y: 3000 }, offsetMm: 2500, mark: "RP-1" });
    expect(got.types[0]?.definition).toMatchObject({ category: "generic", typeName: "Roof plate", source: { kind: "ifc", entity: "IfcSlab", predefinedType: "ROOF" } });
    // A type of the whole model, as every imported part type is.
    expect(got.types[0]?.partition).toEqual(GLOBAL_PARTITION);
    expect(meshCorners(got)).toEqual(placed([...HIP_BOTTOM, ...HIP_TOP]));
    expect(got.mesh[0]?.volumeMm3).toBeCloseTo(volumeOf(hipPlate()), 0);
  });

  it("turned 25 degrees and far from the origin, every corner is still where the file has it", () => {
    const [c, n] = [Math.cos((25 * Math.PI) / 180), Math.sin((25 * Math.PI) / 180)];
    const at: V = [512_345.678, -498_765.432, 2500];
    const t = start();
    t.product("Level 1", "IFCSLAB", "Roof plate", at, t.body([brep(t, hipPlate())], "Body", "Brep"), ".ROOF.", { tag: "RP-1", z: [0, 0, 1], axis: [c, n, 0] });
    const got = read(text(t));
    expect(got.linked).toEqual([]);
    expect(got.parts[0]!.rotationDeg).toBeCloseTo(25, 6);
    expect(meshCorners(got)).toEqual(placed([...HIP_BOTTOM, ...HIP_TOP].map(([x, y, z]): V => [x * c - y * n, x * n + y * c, z]), at));
  });

  it("its points written 16 km from its own origin, close to where drawing would move them, every corner is still where the file has it", () => {
    // Drawn in single precision, a point this far out moves at most half a millimetre.
    const out = ([x, y, z]: V): V => [x + 16_000_000, y - 16_000_000, z];
    const t = start();
    slab(t, [brep(t, plate(HIP_BOTTOM.map(out), HIP_TOP.map(out)))]);
    const got = read(text(t));
    expect(got.linked).toEqual([]);
    expect(meshCorners(got)).toEqual(placed([...HIP_BOTTOM, ...HIP_TOP].map(out)));
  });

  it("40 km from the model's origin by its placement alone, its points near its own, every corner is still where the file has it", () => {
    const at: V = [40_000_001.9, -40_000_003.1, 2500];
    const t = start();
    slab(t, [brep(t, hipPlate())], ".ROOF.", at);
    const got = read(text(t));
    expect(got.linked).toEqual([]);
    expect(meshCorners(got)).toEqual(placed([...HIP_BOTTOM, ...HIP_TOP], at));
  });

  describe("a plan's time for checking meshes is its own", () => {
    /** Eight sloped round plates, each a shape of its own, so each costs its own check. */
    const many = (() => {
      const t = start();
      for (let k = 0; k < 8; k++) {
        const sides = 60 + k * 7;
        const ring = (lift: number): V[] => Array.from({ length: sides }, (_, i): V => [1500 * Math.cos((2 * Math.PI * i) / sides), 1500 * Math.sin((2 * Math.PI * i) / sides), 1500 * Math.sin((2 * Math.PI * i) / sides) / 3 + lift]);
        t.product("Level 1", "IFCSLAB", "Roof plate", [k * 5000, 0, 2500], t.body([brep(t, plate(ring(0), ring(200)))], "Body", "Brep"), ".ROOF.", { tag: `RP-${k + 1}` });
      }
      return text(t);
    })();
    /** What a plan of `source` brings in and leaves linked, by tag; with no `steps`, the import's own time. */
    const plannedFrom = (source: ReturnType<typeof readIfcSource>, steps?: number) => {
      const plan = planIfcImport(source, { model: opts.model, referenceId: opts.referenceId, sourceKey: opts.sourceKey, meshFiles: true, ...(steps === undefined ? {} : { meshCheckSteps: steps }) });
      return {
        parts: plan.records.filter((r): r is PartInstance => r.kind === "part").map((r) => r.mark).sort(),
        linked: plan.report.classes.flatMap((c) => c.linked.map((l) => `${c.label}: ${l.reason}`)).sort(),
      };
    };
    const fresh = () => readIfcSource(many, opts);
    const LARGE = 1e9;
    // The smallest of these budgets that runs out partway through the file, each tried on a read of its own.
    const partway = [1e3, 3e3, 1e4, 3e4, 1e5, 3e5, 1e6, 3e6].find((steps) => {
      const n = plannedFrom(fresh(), steps).parts.length;
      return n > 0 && n < 8;
    })!;

    it("the same read file planned twice, with time that runs out partway, gives the same plan", () => {
      expect(partway).toBeDefined();
      const source = fresh();
      const first = plannedFrom(source, partway);
      expect(first.parts.length).toBeGreaterThan(0);
      expect(first.linked.some((l) => l.endsWith("this import had used its time for checking meshes on other products before reaching it"))).toBe(true);
      expect(plannedFrom(source, partway)).toEqual(first);
    });

    /** An n-sided plate 10 m across and 200 thick, its top 3% smaller, each cap a fan round its middle. */
    const wheel = (t: IfcText, n: number, r: number, off = 0): number => {
      const pts: V[] = [];
      const tris: (readonly [number, number, number])[] = [];
      for (const [k, h] of [[1, 0], [0.97, 200]] as const) for (let i = 0; i < n; i++) pts.push([off + r * k * Math.cos((2 * Math.PI * i) / n), r * k * Math.sin((2 * Math.PI * i) / n), h]);
      pts.push([off, 0, 0], [off, 0, 200]);
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        tris.push([j, i, 2 * n], [n + i, n + j, 2 * n + 1], [i, j, n + j], [i, n + j, n + i]);
      }
      const list = t.add("IFCCARTESIANPOINTLIST3D", `(${pts.map((q) => `(${q.map((v) => v.toFixed(6)).join(",")})`).join(",")})`);
      return t.add("IFCTRIANGULATEDFACESET", `#${list},$,.T.,(${tris.map((q) => `(${q.map((v) => v + 1).join(",")})`).join(",")}),$`);
    };
    const plates = (list: readonly { readonly n: number; readonly off?: number; readonly shape?: number }[]) => {
      const t = start();
      const shapes = new Map<number, number>();
      list.forEach(({ n, off = 0, shape }, i) => {
        const item = shape === undefined ? wheel(t, n, 5000 + i, off) : (shapes.get(shape) ?? shapes.set(shape, wheel(t, n, 5000, off)).get(shape)!);
        t.product("Level 1", "IFCSLAB", `Plate ${i}`, [i * 12_000 - off, 0, 0], t.body([item], "Body", "Tessellation"), ".FLOOR.", { tag: `PL-${i}` });
      });
      return text(t);
    };
    const NO_TIME = "its shape is a mesh, and this import had used its time for checking meshes on other products before reaching it";
    /** Time for four 200-sided plates and part of a fifth: past it, a plan runs out partway as an import past its own time does. */
    const FOUR_AND_A_BIT = 443_441;

    it("five slabs that use up the time, then two small ones: one read planned twice gives what a fresh read gives", () => {
      const file = plates([{ n: 200 }, { n: 200 }, { n: 200 }, { n: 200 }, { n: 200 }, { n: 60 }, { n: 60 }]);
      const source = readIfcSource(file, opts);
      const first = plannedFrom(source, FOUR_AND_A_BIT);
      expect(first.parts).toEqual(["PL-0", "PL-1", "PL-2", "PL-3"]);
      expect(first.linked.length).toBeGreaterThan(0);
      expect(first.linked.every((l) => l.endsWith(NO_TIME))).toBe(true);
      expect(plannedFrom(source, FOUR_AND_A_BIT)).toEqual(first);
      expect(plannedFrom(readIfcSource(file, opts), FOUR_AND_A_BIT)).toEqual(first);
    });

    it("a slab that passes the check and is refused after it is counted once: it keeps its reason, and a later slab its time", () => {
      // Three slabs with points 40 km from their own origin, then a small one that can come in: counted twice, the three
      // would use up the time, change their reason and leave the small one linked.
      const far = { n: 200, off: 40_000_000 };
      const got = plannedFrom(readIfcSource(plates([far, far, far, { n: 60 }]), opts), FOUR_AND_A_BIT);
      expect(got.parts).toEqual(["PL-3"]);
      expect(got.linked.some((l) => l.endsWith(NO_TIME))).toBe(false);
    });

    it("six slabs of one shape are counted once", () => {
      const got = plannedFrom(readIfcSource(plates(Array.from({ length: 6 }, () => ({ n: 200, shape: 1 }))), opts), FOUR_AND_A_BIT);
      expect(got.parts).toHaveLength(6);
      expect(got.linked).toEqual([]);
    });

    it("a plan with little time after one with plenty decides as it does alone, and the reverse", () => {
      const alone = { small: plannedFrom(fresh(), partway), large: plannedFrom(fresh(), LARGE) };
      expect(alone.large.parts).toHaveLength(8);
      const one = fresh();
      plannedFrom(one, LARGE);
      expect(plannedFrom(one, partway)).toEqual(alone.small);
      const other = fresh();
      plannedFrom(other, partway);
      expect(plannedFrom(other, LARGE)).toEqual(alone.large);
    });
  });

  it("moved, and written back onto the file it came from, it stays the file's IfcSlab of its own type, where it was moved to", () => {
    const t = start();
    slab(t, [brep(t, hipPlate())]);
    // A second plate that stays where it is, so the export can tell the file sits where it was imported.
    t.product("Level 1", "IFCSLAB", "Roof plate", [20_000, 3000, 2500], t.body([brep(t, hipPlate())], "Body", "Brep"), ".ROOF.", { tag: "RP-2" });
    const original = text(t);
    const first = read(original);
    for (const [digest, bytes] of first.plan.meshFiles ?? []) expect(meshFileBodies.add(opts.model.modelId, digest, bytes)).toBeNull();
    const landed = withUpgradePolicy(() => true, () => landImport(opts.model, first.plan.records)).model;
    const part = Object.values(landed.elements).find((e): e is PartInstance => e?.kind === "part" && e.mark === "RP-1")!;
    const moved = withUpgradePolicy(() => true, () => executeCommand(landed, { type: "move_elements", ids: [part.id], delta: { x: 1500, y: -700 } }));
    if (!moved.ok) throw new Error(moved.error.message);
    const out = textOfBytes(exportIfcOntoBase({ model: JSON.parse(JSON.stringify(moved.model)) as typeof landed, base: bytesOfText(original) }).bytes);
    // Only its placement changed: the slab, its type and its shape are the file's own records.
    expect(out.match(/IFCSLAB\(/g)).toHaveLength(2);
    const again = read(out);
    expect(again.linked).toEqual([]);
    expect(again.parts.map((p) => [p.mark, p.position.x, p.position.y, p.offsetMm]).sort()).toEqual([["RP-1", 2000 + 1500, 3000 - 700, 2500], ["RP-2", 20_000, 3000, 2500]]);
    for (const type of again.types) expect(type.definition).toMatchObject({ typeName: "Roof plate", source: { kind: "ifc", entity: "IfcSlab", predefinedType: "ROOF" } });
  });

  it("a straight extrusion square to its slope is that prism, with no mesh file, with or without somewhere to keep one", () => {
    const c = Math.cos(Math.PI / 6), s = Math.sin(Math.PI / 6);
    for (const meshFiles of [true, false]) {
      const t = start();
      // An L-shaped outline in a plane rising 30° along y, pushed 150 mm square to it.
      slab(t, [t.extrude(t.polygon([[0, 0], [4000, 0], [4000, 1000], [2000, 1000], [2000, 3000], [0, 3000]]), 150, t.axis3([0, 0, 0], [0, -s, c], [1, 0, 0]))]);
      const got = read(text(t), { meshFiles });
      expect(got.linked).toEqual([]);
      expect(got.mesh).toEqual([]);
      const [solid] = got.types[0]!.definition.geometry;
      expect(got.types[0]!.definition.geometry).toHaveLength(1);
      expect(solid).toMatchObject({ kind: "oriented_extrusion", height: 150 });
      const b = boxOf(got);
      const want = { min: [2000, 3000 - 150 * s, 2500], max: [6000, 3000 + 3000 * c, 2500 + 3000 * s + 150 * c] };
      for (const i of [0, 1, 2] as const) {
        expect(b.min[i]).toBeCloseTo(want.min[i]!, 3);
        expect(b.max[i]).toBeCloseTo(want.max[i]!, 3);
      }
    }
  });

  it("a rectangular plate square to its slope, a box tilted out of level, comes in too", () => {
    const t = start();
    slab(t, [t.extrude(t.rect(4000, 3000), 150, t.axis3([0, 0, 0], [0, -0.6, 0.8], [1, 0, 0]))]);
    const got = read(text(t));
    expect(got.linked).toEqual([]);
    expect(got.types[0]?.definition.geometry).toMatchObject([{ kind: "oriented_extrusion", height: 150 }]);
  });

  it("a hole right through a sloped plate is kept", () => {
    const t = start();
    const hole = (up: number, dx: number): V[] => ([[1000, 1000], [2000, 1000], [2000, 2000], [1000, 2000]] as const).map(([x, y]): V => [x + dx, y, y * SLOPE + up]);
    const [low, high] = [hole(0, 0), hole(200, 40)];
    const [bottom, top, ...sides] = hipPlate();
    const inner = low.map((a, i) => [[low[(i + 1) % 4]!, a, high[i]!, high[(i + 1) % 4]!]]);
    slab(t, [brep(t, [[bottom![0]!, low], [top![0]!, [...high].reverse()], ...sides, ...inner])]);
    const got = read(text(t));
    expect(got.linked).toEqual([]);
    expect(meshCorners(got)).toEqual(placed([...HIP_BOTTOM, ...HIP_TOP, ...low, ...high]));
    expect(got.mesh[0]!.volumeMm3 / volumeOf(hipPlate())).toBeLessThan(0.99);
  });

  it.each(["IFC2X3", "IFC4"] as const)("%s: written back as an IfcSlab ROOF, and in again the same", (schema) => {
    const t = start();
    const id = slab(t, [brep(t, hipPlate())]);
    t.pset("Pset_SlabCommon", [id], { Reference: "RT-7" });
    t.add("IFCRELASSOCIATESMATERIAL", `${t.guid()},$,$,$,(#${id}),#${t.add("IFCMATERIAL", schema === "IFC4" ? "'Concrete',$,$" : "'Concrete'")}`);
    const { first, out, second } = roundTrip(text(t, schema));
    expect(first.linked).toEqual([]);
    expect(first.types[0]?.definition.source).toMatchObject({ entity: "IfcSlab", exportClass: { occurrence: "ROOF" } });
    expect(out).toMatch(/=IFCSLAB\([^;]*'RP-1'[^;]*,\.ROOF\.\);/);
    expect(out).not.toContain("IFCBUILDINGELEMENTPROXY(");
    expect(out).toContain("RT-7");
    expect(second.linked).toEqual([]);
    expect(second.slabs).toEqual([]);
    expect(second.parts[0]).toMatchObject({ position: first.parts[0]!.position, offsetMm: first.parts[0]!.offsetMm, mark: "RP-1" });
    expect(second.mesh.map((m) => m.digest)).toEqual(first.mesh.map((m) => m.digest));
    expect(second.types[0]?.definition.source).toMatchObject({ entity: "IfcSlab", predefinedType: "ROOF" });
    expect(second.parts[0]?.values).toEqual(first.parts[0]?.values);
  });

  it("a prism on a slope is written back as that solid, and in again the same", () => {
    const t = start();
    slab(t, [t.extrude(t.rect(4000, 3000), 150, t.axis3([0, 0, 0], [0, -0.6, 0.8], [1, 0, 0]))], ".FLOOR.");
    const { first, out, second } = roundTrip(text(t));
    expect(out).toMatch(/=IFCSLAB\([^;]*,\.FLOOR\.\);/);
    expect(second.linked).toEqual([]);
    const [a, b] = [first, second].map(boxOf);
    for (const i of [0, 1, 2] as const) {
      expect(b!.min[i]).toBeCloseTo(a!.min[i]!, 1);
      expect(b!.max[i]).toBeCloseTo(a!.max[i]!, 1);
    }
  });

  /** Every type an IfcSlab can be, as the file gives it. */
  const SLAB_TYPES = [".ROOF.", ".FLOOR.", ".LANDING.", ".BASESLAB.", ".NOTDEFINED."] as const;

  it.each(SLAB_TYPES)("several materials in layers, typed %s: it comes in without them and claims none, in the model or written back, and the report says so", (type) => {
    const withLayers = (layers: readonly (readonly [string, number])[]) => {
      const t = start();
      const id = slab(t, [brep(t, hipPlate())], type);
      const set = t.add("IFCMATERIALLAYERSET", `(${layers.map(([m, mm]) => `#${t.add("IFCMATERIALLAYER", `#${t.add("IFCMATERIAL", `'${m}',$,$`)},${mm},.F.,$,$,$,$`)}`).join(",")}),'Roof build-up',$`);
      t.add("IFCRELASSOCIATESMATERIAL", `${t.guid()},$,$,$,(#${id}),#${t.add("IFCMATERIALLAYERSETUSAGE", `#${set},.AXIS3.,.POSITIVE.,0.,$`)}`);
      return roundTrip(text(t));
    };
    const layered = withLayers([["Concrete", 120], ["Insulation", 80]]);
    expect(layered.first.parts).toHaveLength(1);
    expect(layered.first.parts[0]!.values["material.id"]).toBeUndefined();
    expect(layered.first.plan.report.notes).toContain(`Material layers left off 1 slab: it came in as a generic model of its exact shape, which holds no layers; each came in without them, and with no one material in place of the file's several`);
    expect(layered.out).not.toMatch(/IFCMATERIAL\(/);
    // One material, in one layer or several: the slab keeps it.
    for (const one of [[["Concrete", 200]], [["Concrete", 120], ["Concrete", 80]]] as const) {
      const kept = withLayers(one);
      expect(kept.first.parts[0]!.values["material.id"]).toBeDefined();
      expect(kept.first.plan.report.notes.some((n) => n.startsWith("Material layers left off"))).toBe(false);
      expect(kept.out).toMatch(/IFCMATERIAL\('Concrete'/);
    }
  });

  const ONE_MATERIAL = [
    ["Red clay", "plainly", 0], ["Red clay", "in one layer", 1], ["Red clay", "in two layers", 2],
    ["Concrete", "plainly", 0], ["Concrete", "in one layer", 1], ["Concrete", "in two layers", 2],
  ] as const;

  it.each(SLAB_TYPES.flatMap((type) => ONE_MATERIAL.map(([name, how, layers]) => [type, name, how, layers] as const)))("typed %s, one material whose colour the file states, %s given %s: the slab shows it, as a native slab does, and writes it back", (type, name, _, layers) => {
    const t = start();
    const id = slab(t, [brep(t, hipPlate())], type);
    const m = t.add("IFCMATERIAL", `'${name}',$,$`);
    const colour = t.add("IFCCOLOURRGB", "$,0.8,0.2,0.1");
    const style = t.add("IFCSURFACESTYLE", `'Surface',.BOTH.,(#${t.add("IFCSURFACESTYLESHADING", `#${colour},0.`)})`);
    const rep = t.add("IFCSTYLEDREPRESENTATION", `#${t.context},'Style','Material',(#${t.add("IFCSTYLEDITEM", `$,(#${style}),$`)})`);
    t.add("IFCMATERIALDEFINITIONREPRESENTATION", `$,$,(#${rep}),#${m}`);
    const set = layers === 0 ? m : t.add("IFCMATERIALLAYERSETUSAGE", `#${t.add("IFCMATERIALLAYERSET", `(${Array.from({ length: layers }, () => `#${t.add("IFCMATERIALLAYER", `#${m},${200 / layers}.,.F.,$,$,$,$`)}`).join(",")}),'Clay deck',$`)},.AXIS3.,.POSITIVE.,0.,$`);
    t.add("IFCRELASSOCIATESMATERIAL", `${t.guid()},$,$,$,(#${id}),#${set}`);
    const { first, out, second } = roundTrip(text(t));
    const look = (got: ReturnType<typeof read>) => {
      expect(got.parts).toHaveLength(1);
      const materialId = got.parts[0]!.values["material.id"];
      const entry = got.plan.records.flatMap((r) => (r.kind === "service_catalog" ? [r.entry as unknown as { id: string; name: string; color: string; displayColorOnly?: boolean }] : [])).find((e) => e.id === materialId);
      return entry && [entry.name, entry.color, entry.displayColorOnly];
    };
    expect(look(first)).toEqual([name, "#cc331a", true]);
    expect(first.plan.report.notes.filter((n) => /left off|kept/i.test(n))).toEqual([]);
    expect(out).toMatch(/IFCCOLOURRGB\([^,]*,0\.8\d*,0\.2\d*,0\.1\d*\)/);
    expect(out).toContain(`IFCMATERIAL('${name}'`);
    expect(look(second)).toEqual([name, "#cc331a", true]);
  });

  it("a flat slab still comes in as a slab, and a slab beside it that can't is counted as what it became", () => {
    const t = start();
    slab(t, [t.extrude(t.rect(4000, 3000), 200)], ".FLOOR.");
    slab(t, [brep(t, hipPlate())]);
    const got = read(text(t));
    expect(got.slabs).toHaveLength(1);
    expect(got.parts).toHaveLength(1);
    expect(got.plan.report.classes.filter((c) => c.converted > 0).map((c) => [c.label, c.converted]).sort()).toEqual(expect.arrayContaining([["Generic models", 1]]));
    expect(got.plan.report.stayLinked).toBe(0);
    // The report says the checks that walk slab edges don't walk this one's, and says nothing of the flat slab.
    expect(got.plan.report.notes).toContain("1 slab came in as a generic model of its exact shape: the fall-hazard review and the guard check don't walk its own edges, so look at it yourself");
  });

  it("the report names how many slabs came in as generic models, and says nothing when none did", () => {
    const two = start();
    slab(two, [brep(two, hipPlate())]);
    slab(two, [brep(two, hipPlate())]);
    expect(read(text(two)).plan.report.notes).toContain("2 slabs came in as generic models of their exact shape: the fall-hazard review and the guard check don't walk their own edges, so look at them yourself");
    const flat = start();
    slab(flat, [flat.extrude(flat.rect(4000, 3000), 200)], ".FLOOR.");
    expect(read(text(flat)).plan.report.notes.filter((n) => /fall-hazard/.test(n))).toEqual([]);
  });
});

describe("importIfc: a slab that isn't one exact closed solid stays linked, and says why", () => {
  const box = (x: number, y: number, z: number, l = 1000, w = 1000, h = 1000): V[][][] => {
    const b: V[] = [[x, y, z], [x + l, y, z], [x + l, y + w, z], [x, y + w, z]];
    return plate(b, b.map(([p, q, r]): V => [p, q, r + h]));
  };
  const reasonOf = (build: (t: IfcText) => readonly number[], extra: Partial<typeof opts> = {}): string => {
    const t = start();
    slab(t, build(t));
    const got = read(text(t), extra);
    expect(got.parts).toEqual([]);
    expect(got.types).toEqual([]);
    expect(got.slabs).toEqual([]);
    expect(got.mesh).toEqual([]);
    expect(got.linked).toHaveLength(1);
    return got.linked[0]!.replace(/^[^:]*: /, "");
  };
  const flipped = (faces: V[][][]) => faces.map((loops) => loops.map((l) => [...l].reverse()));

  it("nowhere to keep a mesh file: says so, and a shape that is no solid still says that", () => {
    expect(reasonOf((t) => [brep(t, hipPlate())], { meshFiles: false })).toBe("it isn't a flat slab, and this import has nowhere to keep its exact shape as a mesh file");
    expect(reasonOf((t) => [brep(t, hipPlate().slice(1))], { meshFiles: false })).toContain("it isn't closed");
  });

  it("its points written 40 km from its own origin, where drawing would move them by up to 2 mm", () => {
    const out = ([x, y, z]: V): V => [x + 40_000_000, y - 40_000_000, z];
    expect(reasonOf((t) => [brep(t, plate(HIP_BOTTOM.map(out), HIP_TOP.map(out)))])).toBe("its shape is a mesh whose points are too far from its own origin to be drawn within 1 mm of where the file puts them");
  });

  it("an open shell", () => {
    expect(reasonOf((t) => [brep(t, hipPlate().slice(1))])).toBe("its shape is a mesh that isn't one closed solid: it isn't closed: 4 edges border only one triangle");
  });

  it("one open face", () => {
    expect(reasonOf((t) => [t.add("IFCSHELLBASEDSURFACEMODEL", `(#${shell(t, [[[...HIP_TOP]]].map((f) => f.map((l) => l.map(([x, y]): V => [x, y, y * SLOPE]))), "IFCOPENSHELL")})`)])).toBe("it is one open face, not a solid");
  });

  it("several solids", () => {
    expect(reasonOf((t) => [brep(t, hipPlate()), brep(t, box(0, 6000, 0))])).toBe("its shape is a mesh of several solids, or one with a cut in it");
  });

  it("two pieces in one shell, apart or overlapping", () => {
    expect(reasonOf((t) => [brep(t, [...hipPlate(), ...box(9000, 0, 0)])])).toBe("its shape is a mesh of several pieces");
    expect(reasonOf((t) => [brep(t, [...hipPlate(), ...box(500, 500, 0)])])).toBe("its shape is a mesh of several pieces");
  });

  it("a closed shell whose faces pass through each other", () => {
    // A strip folded back over itself, on a slope: closed and every side facing out, but one flap runs through the other.
    const folded = ([[0, 0], [1000, 0], [1000, 1000], [400, 1000], [400, 600], [600, 600], [600, 1400], [0, 1400]] as const).map(([x, y]): V => [x, y, y * SLOPE]);
    const twisted = plate(folded, folded.map((p) => upBy(200, p)));
    expect(reasonOf((t) => [brep(t, twisted)])).toBe("its shape is a mesh whose faces pass through each other, so it isn't one solid");
  });

  it("a shell turned inside out, whole or in one face", () => {
    const why = "its shape is a mesh with faces turned inwards, so which side is solid can't be told for sure";
    expect(reasonOf((t) => [brep(t, flipped(hipPlate()))])).toBe(why);
    const [first, ...rest] = hipPlate();
    expect(reasonOf((t) => [brep(t, [...flipped([first!]), ...rest])])).toBe(why);
  });

  it("a separate opening cut into it, that its own shape doesn't show", () => {
    const t = start();
    const id = slab(t, [brep(t, hipPlate())]);
    const hole = t.add("IFCOPENINGELEMENT", `${t.guid()},$,'Rooflight',$,$,#${t.place(t.storeyPlacements.get("Level 1")!, t.axis3([3000, 4000, 2000]))},#${t.body([t.extrude(t.rect(500, 500), 3000)])},$,.OPENING.`);
    t.add("IFCRELVOIDSELEMENT", `${t.guid()},$,$,$,#${id},#${hole}`);
    const got = read(text(t));
    expect(got.parts).toEqual([]);
    expect(got.linked).toEqual(["Roof decks: its shape is a mesh, and separate openings are cut into it"]);
  });

  it("a kind of slab that couldn't be written back as it is: the file's own word, a standard case, no kind at all", () => {
    const why = "its shape is a mesh, and its kind of slab (its entity, type or PredefinedType as the file gives them) couldn't be written back as it is";
    const reasons = (got: ReturnType<typeof read>) => got.linked.map((l) => l.slice(l.indexOf(": ") + 2));
    const t = start();
    slab(t, [brep(t, hipPlate())], ".USERDEFINED.");
    expect(reasons(read(text(t)))).toEqual([why]);
    const u = start();
    u.product("Level 1", "IFCSLABSTANDARDCASE", "Roof plate", [2000, 3000, 2500], u.body([brep(u, hipPlate())], "Body", "Brep"), ".ROOF.", { tag: "RP-1" });
    expect(reasons(read(text(u)))).toEqual([why]);
    const w = start();
    w.product("Level 1", "IFCSLAB", "Roof plate", [2000, 3000, 2500], w.body([brep(w, hipPlate())], "Body", "Brep"), "", { tag: "RP-1" });
    expect(reasons(read(text(w)))).toEqual([why]);
  });

  it("one of the slabs of a roof that stays linked says so", () => {
    const t = start();
    const roof = t.product("Level 1", "IFCROOF", "Roof", [0, 0, 0], null, ".GABLE_ROOF.");
    const plate = slab(t);
    const missing = t.product("Level 1", "IFCSLAB", "Missing shape", [0, 2000, 3000], null, ".ROOF.");
    t.add("IFCRELAGGREGATES", `${t.guid()},$,$,$,#${roof},(#${plate},#${missing})`);
    function slab(t: IfcText) {
      return t.product("Level 1", "IFCSLAB", "Roof plate", [2000, 3000, 2500], t.body([brep(t, hipPlate())], "Body", "Brep"), ".ROOF.", { tag: "RP-1" });
    }
    const got = read(text(t));
    expect(got.parts).toEqual([]);
    expect(got.linked).toContain("Roof decks: its shape is a mesh, and it is one of the slabs of a roof, which stays linked with them");
  });
});

describe("importIfc: a slab placed through a map that mirrors it comes in as the file draws it", () => {
  type Axes = { readonly flip: 0 | 1 | 2 | null; readonly scale?: number };
  /** The body as a mapped item, through one operator a level (outermost first), each mirroring one axis or none. */
  function mapped(t: IfcText, item: number, levels: readonly Axes[], kind = "Brep"): number {
    let rep = t.add("IFCSHAPEREPRESENTATION", `$,'Body','${kind}',(#${item})`);
    let mappedItem = 0;
    for (const { flip, scale } of [...levels].reverse()) {
      const axis = (a: 0 | 1 | 2) => `#${t.dir(...([0, 1, 2].map((k) => (k === a ? (flip === a ? -1 : 1) : 0)) as [number, number, number]))}`;
      const op = t.add("IFCCARTESIANTRANSFORMATIONOPERATOR3D", `${axis(0)},${axis(1)},#${t.pt(0, 0, 0)},${scale === undefined ? "$" : `${scale}.`},${axis(2)}`);
      mappedItem = t.add("IFCMAPPEDITEM", `#${t.add("IFCREPRESENTATIONMAP", `#${t.axis3([0, 0, 0])},#${rep}`)},#${op}`);
      rep = t.add("IFCSHAPEREPRESENTATION", `$,'Body','MappedRepresentation',(#${mappedItem})`);
    }
    return t.product("Level 1", "IFCSLAB", "Roof plate", [2000, 3000, 2500], t.add("IFCPRODUCTDEFINITIONSHAPE", `$,$,(#${rep})`), ".ROOF.", { tag: "RP-1" });
  }
  const mirror = (corners: readonly V[], ...flips: (0 | 1 | 2 | null)[]) => corners.map((c) => c.map((n, i) => (flips.filter((f) => f === i).length % 2 ? -n : n)) as unknown as V);
  const flipped = (faces: V[][][]) => faces.map((loops) => loops.map((l) => [...l].reverse()));
  /** A polygonal face set of the faces (outer loops only). */
  function faceSet(t: IfcText, faces: readonly (readonly (readonly V[])[])[]): number {
    const corners: V[] = [];
    const index = (c: V) => { const k = corners.findIndex((d) => d.every((n, i) => n === c[i])); return (k >= 0 ? k : corners.push(c) - 1) + 1; };
    const ids = faces.map(([outer]) => t.add("IFCINDEXEDPOLYGONALFACE", `(${outer!.map(index).join(",")})`));
    const list = t.add("IFCCARTESIANPOINTLIST3D", `(${corners.map((c) => `(${c.map((n) => `${n}`.includes(".") ? `${n}` : `${n}.`).join(",")})`).join(",")}),$`);
    return t.add("IFCPOLYGONALFACESET", `#${list},.T.,(${ids.map((i) => `#${i}`).join(",")}),$`);
  }
  const corners = [...HIP_BOTTOM, ...HIP_TOP];

  it.each([0, 1, 2] as const)("mirrored across axis %s: every corner where the mirror puts it", (axis) => {
    const t = start();
    mapped(t, brep(t, hipPlate()), [{ flip: axis }]);
    const got = read(text(t));
    expect(got.linked).toEqual([]);
    expect(meshCorners(got)).toEqual(placed(mirror(corners, axis)));
    expect(got.mesh[0]!.volumeMm3).toBeCloseTo(volumeOf(hipPlate()), 0);
  });

  it("two mirrors that cancel, one map inside another, leave it as drawn", () => {
    const t = start();
    mapped(t, brep(t, hipPlate()), [{ flip: 0 }, { flip: 0 }]);
    const got = read(text(t));
    expect(got.linked).toEqual([]);
    expect(meshCorners(got)).toEqual(placed(corners));
    const u = start();
    mapped(u, brep(u, hipPlate()), [{ flip: 0 }, { flip: 1 }]);
    expect(meshCorners(read(text(u)))).toEqual(placed(mirror(corners, 0, 1)));
  });

  it("a mirror with a scale: every corner where the two put it", () => {
    const t = start();
    mapped(t, brep(t, hipPlate()), [{ flip: 0, scale: 2 }]);
    const got = read(text(t));
    expect(got.linked).toEqual([]);
    expect(meshCorners(got)).toEqual(placed(mirror(corners, 0).map((c) => c.map((n) => n * 2) as unknown as V)));
    expect(got.mesh[0]!.volumeMm3).toBeCloseTo(volumeOf(hipPlate()) * 8, -2);
  });

  it("a shell the file turns inside out stays refused, mirrored or not", () => {
    const why = "Roof decks: its shape is a mesh with faces turned inwards, so which side is solid can't be told for sure";
    for (const levels of [[{ flip: null }], [{ flip: 2 }]] as const) {
      const t = start();
      mapped(t, brep(t, flipped(hipPlate())), levels);
      expect(read(text(t)).linked).toEqual([why]);
    }
  });

  it("a mirrored plate with a hole through it, and a mirrored face set", () => {
    const t = start();
    const hole = (up: number, dx: number): V[] => ([[1000, 1000], [2000, 1000], [2000, 2000], [1000, 2000]] as const).map(([x, y]): V => [x + dx, y, y * SLOPE + up]);
    const [low, high] = [hole(0, 0), hole(200, 40)];
    const [bottom, top, ...sides] = hipPlate();
    const inner = low.map((a, i) => [[low[(i + 1) % 4]!, a, high[i]!, high[(i + 1) % 4]!]]);
    mapped(t, brep(t, [[bottom![0]!, low], [top![0]!, [...high].reverse()], ...sides, ...inner]), [{ flip: 1 }]);
    const holed = read(text(t));
    expect(holed.linked).toEqual([]);
    expect(meshCorners(holed)).toEqual(placed(mirror([...corners, ...low, ...high], 1)));
    const u = start();
    mapped(u, faceSet(u, hipPlate()), [{ flip: 0 }], "Tessellation");
    const set = read(text(u));
    expect(set.linked).toEqual([]);
    expect(meshCorners(set)).toEqual(placed(mirror(corners, 0)));
  });

  it("a mirrored generic part came in before and still does, the same shape, the right way out", () => {
    const t = start();
    const rep = t.add("IFCSHAPEREPRESENTATION", `$,'Body','Brep',(#${brep(t, hipPlate())})`);
    const op = t.add("IFCCARTESIANTRANSFORMATIONOPERATOR3D", `#${t.dir(-1, 0, 0)},#${t.dir(0, 1, 0)},#${t.pt(0, 0, 0)},$,#${t.dir(0, 0, 1)}`);
    const item = t.add("IFCMAPPEDITEM", `#${t.add("IFCREPRESENTATIONMAP", `#${t.axis3([0, 0, 0])},#${rep}`)},#${op}`);
    t.product("Level 1", "IFCMEMBER", "Bracket", [2000, 3000, 2500], t.add("IFCPRODUCTDEFINITIONSHAPE", `$,$,(#${t.add("IFCSHAPEREPRESENTATION", `$,'Body','MappedRepresentation',(#${item})`)})`), ".MULLION.", { tag: "B-1" });
    const got = read(text(t));
    expect(got.linked).toEqual([]);
    expect(got.parts).toHaveLength(1);
    expect(meshCorners(got)).toEqual(placed(mirror(corners, 0)));
    expect(got.mesh[0]!.volumeMm3).toBeCloseTo(volumeOf(hipPlate()), 0);
  });
});

