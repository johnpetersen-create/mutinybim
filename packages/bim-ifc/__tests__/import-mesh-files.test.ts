/**
 * @jest-environment node
 *
 * A generic model whose shape is a free-form mesh (a triangulated or polygonal face set, a faceted brep) comes in as
 * a part whose shape is a mesh file: named by its digest in a `mesh_file` record, kept beside the model, never inline.
 * The mesh must be one closed solid, or the product stays linked saying why. Copies share one file. An exact simple
 * solid still wins. Exported, its triangles are written with the file's own numbers, so export → import → export
 * writes the same triangles. IFC2X3 and IFC4 read alike.
 */
import {
  MESH_FILE_KIND,
  commandSchema,
  executeCommand,
  planCommit,
  threeWayMerge,
  type Changeset,
  type ModelState,
  MESH_PART_DESCRIPTION,
  landImport,
  meshFileBodies,
  meshFileBodyOf,
  meshFileInfoOf,
  withUpgradePolicy,
  type BimElement,
  type PartInstance,
  type PartTypeElement,
} from "@permitzip/bim-kernel";
import { exportIfc, importIfc } from "../src";
import { IfcText, hostModel } from "./i9-fixtures";

const opts = { model: hostModel(), referenceId: "ref", sourceKey: "mesh", sourceId: "v1", label: "Other tool", disciplines: ["architecture"], meshFiles: true };
const project = { id: "p", name: "Meshes" };
const timeStamp = "2026-12-19T00:00:00";

type V = readonly [number, number, number];

const ofKind = <K extends BimElement["kind"]>(els: readonly BimElement[], kind: K) => els.filter((e): e is Extract<BimElement, { kind: K }> => e.kind === kind);
const meshRecords = (els: readonly BimElement[]) => els.filter((e) => String(e.kind) === MESH_FILE_KIND);
const linkedReasons = (plan: ReturnType<typeof importIfc>): string[] => plan.report.classes.flatMap((c) => c.linked.map((l) => l.reason));

/** A pyramid on a 1000 × 800 base, 1200 high: no box, prism or cylinder. Corners and outward triangles. */
const PYRAMID: { corners: V[]; tris: [number, number, number][] } = {
  corners: [[0, 0, 0], [1000, 0, 0], [1000, 800, 0], [0, 800, 0], [500, 400, 1200]],
  tris: [[0, 2, 1], [0, 3, 2], [0, 1, 4], [1, 2, 4], [2, 3, 4], [3, 0, 4]],
};
const PYRAMID_VOLUME = (1000 * 800 * 1200) / 3;

function start(schema: "IFC4" | "IFC2X3" = "IFC4"): IfcText & { schema: string } {
  const t = IfcText.start() as IfcText & { schema: string };
  t.schema = schema;
  t.storey("Level 1", 0);
  return t;
}
const text = (t: IfcText & { schema: string }) => t.text().replace("FILE_SCHEMA(('IFC4'))", `FILE_SCHEMA(('${t.schema}'))`);

/** A proxy on Level 1 at `at`, with its own z and x axes. */
function proxy(t: IfcText, at: V, body: number, z?: V, x?: V, tag = "T-1"): number {
  const p = t.place(t.storeyPlacements.get("Level 1") ?? null, t.axis3(at, z, x));
  const id = t.add("IFCBUILDINGELEMENTPROXY", `${t.guid()},$,'Thing',$,$,#${p},#${body},'${tag}',$`);
  const s = t.storeys.get("Level 1");
  if (s) t.contained.set(s, [...(t.contained.get(s) ?? []), id]);
  return id;
}

/** An IfcTriangulatedFaceSet (IFC4) of `corners` and zero-based `tris`. */
function faceSet(t: IfcText, corners: readonly V[], tris: readonly (readonly number[])[]): number {
  const list = t.add("IFCCARTESIANPOINTLIST3D", `(${corners.map((c) => `(${c.map((n) => (Number.isInteger(n) ? `${n}.` : String(n))).join(",")})`).join(",")}),$`);
  const set = t.add("IFCTRIANGULATEDFACESET", `#${list},$,.T.,(${tris.map((tri) => `(${tri.map((i) => i + 1).join(",")})`).join(",")}),$`);
  return t.body([set], "Body", "Tessellation");
}

/** A closed faceted brep (IFC2X3 and IFC4) of faces given as corner lists. */
function brep(t: IfcText, faces: readonly (readonly V[])[]): number {
  const ids = faces.map((corners) => {
    const loop = t.add("IFCPOLYLOOP", `(${corners.map((c) => `#${t.pt(...c)}`).join(",")})`);
    return t.add("IFCFACE", `(#${t.add("IFCFACEOUTERBOUND", `#${loop},.T.`)})`);
  });
  const solid = t.add("IFCFACETEDBREP", `#${t.add("IFCCLOSEDSHELL", `(${ids.map((i) => `#${i}`).join(",")})`)}`);
  return t.body([solid], "Body", "Brep");
}

const pyramidFaces = (tris = PYRAMID.tris): V[][] => tris.map((tri) => tri.map((i) => PYRAMID.corners[i]!));

function onlyMeshPart(plan: ReturnType<typeof importIfc>): { part: PartInstance; type: PartTypeElement } {
  const parts = ofKind(plan.records, "part");
  const types = ofKind(plan.records, "part_type");
  expect(parts).toHaveLength(1);
  expect(types).toHaveLength(1);
  return { part: parts[0] as PartInstance, type: types[0] as PartTypeElement };
}

afterEach(() => meshFileBodies.clear());

describe("importIfc: a generic model shaped by a free-form mesh comes in with its mesh file", () => {
  it("IFC4: a triangulated face set comes in as a part named by its mesh file, measured from the mesh", () => {
    const t = start();
    proxy(t, [2000, 3000, 0], faceSet(t, PYRAMID.corners, PYRAMID.tris));
    const plan = importIfc(text(t), opts);
    const { part, type } = onlyMeshPart(plan);
    const body = meshFileBodyOf(type.definition);
    expect(body).not.toBeNull();
    const [record] = meshRecords(plan.records);
    const info = meshFileInfoOf(record);
    expect(info).toMatchObject({ format: "mbmesh", unit: "mm", vertices: 5, triangles: 6, bounds: { min: [0, 0, 0], max: [1000, 800, 1200] } });
    expect(info?.volumeMm3).toBeCloseTo(PYRAMID_VOLUME, 3);
    expect(body?.contentHash).toBe(info?.digest);
    expect(body?.fileId).toBe(record?.id);
    // The file is kept beside the model, not in it: the plan names it for the host to store.
    expect([...(plan.meshFiles?.keys() ?? [])]).toEqual([info?.digest]);
    expect(JSON.stringify(plan.records)).not.toContain("MBMESH01");
    expect(type.definition.description).toBe(MESH_PART_DESCRIPTION);
    expect(part.position).toEqual({ x: 2000, y: 3000 });
    expect(plan.report.stayLinked).toBe(0);
  });

  it("IFC2X3: a faceted brep comes in the same way, its four-cornered base cut into triangles", () => {
    const t = start("IFC2X3");
    const base: V[] = [[0, 0, 0], [0, 800, 0], [1000, 800, 0], [1000, 0, 0]];
    proxy(t, [0, 0, 0], brep(t, [base, ...pyramidFaces(PYRAMID.tris.slice(2))]));
    const plan = importIfc(text(t), opts);
    onlyMeshPart(plan);
    const info = meshFileInfoOf(meshRecords(plan.records)[0]);
    expect(info).toMatchObject({ vertices: 5, triangles: 6 });
    expect(info?.volumeMm3).toBeCloseTo(PYRAMID_VOLUME, 3);
  });

  it("without anywhere to keep a mesh file, it stays linked as before: no simple solid fits", () => {
    const t = start();
    proxy(t, [0, 0, 0], faceSet(t, PYRAMID.corners, PYRAMID.tris));
    const plan = importIfc(text(t), { ...opts, meshFiles: false });
    expect(ofKind(plan.records, "part")).toEqual([]);
    expect(linkedReasons(plan)).toEqual(["its shape is a mesh, and a generic model here can only be a box, upright prism or cylinder"]);
    expect(plan.meshFiles).toBeUndefined();
  });

  it("an open mesh stays linked with why: a face missing leaves edges bordering one triangle", () => {
    const t = start();
    proxy(t, [0, 0, 0], faceSet(t, PYRAMID.corners, PYRAMID.tris.slice(1)));
    const plan = importIfc(text(t), opts);
    expect(ofKind(plan.records, "part")).toEqual([]);
    expect(meshRecords(plan.records)).toEqual([]);
    expect(linkedReasons(plan)).toEqual(["its shape is a mesh that isn't one closed solid: it isn't closed: 3 edges border only one triangle"]);
  });

  it("a mesh wound inside out comes in turned, its volume positive", () => {
    const t = start();
    proxy(t, [0, 0, 0], faceSet(t, PYRAMID.corners, PYRAMID.tris.map(([a, b, c]) => [a, c, b])));
    const plan = importIfc(text(t), opts);
    onlyMeshPart(plan);
    expect(meshFileInfoOf(meshRecords(plan.records)[0])?.volumeMm3).toBeCloseTo(PYRAMID_VOLUME, 3);
  });

  it("copies of one mesh, placed and turned apart, share one type and one mesh file", () => {
    const t = start();
    const shape = faceSet(t, PYRAMID.corners, PYRAMID.tris);
    proxy(t, [0, 0, 0], shape, undefined, undefined, "A");
    proxy(t, [5000, 0, 0], shape, [0, 0, 1], [0, 1, 0], "B");
    proxy(t, [0, 5000, 0], faceSet(t, PYRAMID.corners, PYRAMID.tris), [0, 0, 1], [-1, 0, 0], "C");
    const plan = importIfc(text(t), opts);
    const parts = ofKind(plan.records, "part");
    expect(parts).toHaveLength(3);
    expect(parts.map((p) => p.rotationDeg)).toEqual([0, 90, 180]);
    expect(ofKind(plan.records, "part_type")).toHaveLength(1);
    expect(meshRecords(plan.records)).toHaveLength(1);
    expect(plan.meshFiles?.size).toBe(1);
  });

  it("a mesh tilted in the file keeps its tilt in its triangles, turned 0", () => {
    const t = start();
    const s = Math.SQRT1_2;
    proxy(t, [0, 0, 1000], faceSet(t, PYRAMID.corners, PYRAMID.tris), [s, 0, s], [s, 0, -s]);
    const plan = importIfc(text(t), opts);
    const { part } = onlyMeshPart(plan);
    expect(part.rotationDeg).toBe(0);
    const info = meshFileInfoOf(meshRecords(plan.records)[0]);
    expect(info?.volumeMm3).toBeCloseTo(PYRAMID_VOLUME, 0);
    // Turned 45° about y: the apex leans over, so the box is no longer the upright one.
    expect(info?.bounds.max[2]).not.toBeCloseTo(1200, 0);
  });

  it("an exact simple solid still wins: an upright prism given as a triangulated face set comes in as an extrusion", () => {
    const t = start();
    const box: V[] = [[0, 0, 0], [600, 0, 0], [600, 400, 0], [0, 400, 0], [0, 0, 900], [600, 0, 900], [600, 400, 900], [0, 400, 900]];
    const tris = [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]];
    proxy(t, [0, 0, 0], faceSet(t, box, tris));
    const plan = importIfc(text(t), opts);
    const { type } = onlyMeshPart(plan);
    expect(type.definition.model).toBeUndefined();
    expect(meshRecords(plan.records)).toEqual([]);
    expect(plan.meshFiles).toBeUndefined();
  });

  it("export → import → export writes the same triangles, with the file's own numbers", () => {
    const corners: V[] = PYRAMID.corners.map(([x, y, z]) => [x + 0.123456789, y - 0.000001, z + 1 / 3] as V);
    const t = start();
    proxy(t, [1500, 2500, 0], faceSet(t, corners, PYRAMID.tris), [0, 0, 1], [0, 1, 0]);
    const round = (ifc: string) => {
      const plan = importIfc(ifc, opts);
      for (const [digest, bytes] of plan.meshFiles ?? []) expect(meshFileBodies.add(digest, bytes)).toBeNull();
      const model = withUpgradePolicy(() => true, () => landImport(opts.model, plan.records)).model;
      return { plan, out: exportIfc({ model, project, timeStamp }).text };
    };
    const first = round(text(t));
    const second = round(first.out);
    const faceSets = (ifc: string) => ifc.split("\n").filter((l) => /IFCCARTESIANPOINTLIST3D|IFCTRIANGULATEDFACESET/.test(l)).map((l) => l.replace(/^#\d+=/, "").replace(/#\d+/g, "#"));
    expect(faceSets(first.out)).toHaveLength(2);
    expect(faceSets(second.out)).toEqual(faceSets(first.out));
    // The numbers are the file's, not rounded to 0.01 mm.
    expect(first.out).toContain("0.123456789");
    const digests = (p: typeof first.plan) => meshRecords(p.records).map((r) => meshFileInfoOf(r)?.digest);
    expect(digests(second.plan)).toEqual(digests(first.plan));
  });

  it("exported with its mesh file not loaded, the part is written without a body, never as its box", () => {
    const t = start();
    proxy(t, [0, 0, 0], faceSet(t, PYRAMID.corners, PYRAMID.tris));
    const plan = importIfc(text(t), opts);
    const model = withUpgradePolicy(() => true, () => landImport(opts.model, plan.records)).model;
    const errors = jest.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const out = exportIfc({ model, project, timeStamp }).text;
      expect(out).not.toContain("IFCTRIANGULATEDFACESET");
      expect(out).not.toContain("IFCBLOCK");
      expect(out).not.toMatch(/IFCEXTRUDEDAREASOLID/);
    } finally {
      errors.mockRestore();
    }
  });
});

describe("a mesh file record through edits, undo and branches", () => {
  const actor = { id: "u-mesh", name: "Mesh", kind: "human" as const };
  let seq = 0;
  function commit(head: ModelState, command: unknown, history: readonly Changeset[] = []): { model: ModelState; changeset: Changeset } {
    seq += 1;
    const d = withUpgradePolicy(() => true, () => planCommit(head, [], { idempotencyKey: `mesh-files-${seq}-xxxxxxxxxx`, baseRevision: head.revision, actor, command: commandSchema.parse(command) }, () => "2026-12-19T12:00:00.000Z", history));
    if (!d.ok) throw new Error(`refused: ${d.error.message}`);
    return { model: d.model, changeset: d.changeset };
  }
  function landed(corners: readonly V[] = PYRAMID.corners, copies = 2): ModelState {
    const t = start();
    const shape = faceSet(t, corners, PYRAMID.tris);
    for (let i = 0; i < copies; i++) proxy(t, [3000 * i, 0, 0], shape, undefined, undefined, `P${i}`);
    const plan = importIfc(text(t), opts);
    return withUpgradePolicy(() => true, () => landImport(opts.model, plan.records)).model;
  }
  const ids = (m: ModelState, kind: string) => Object.values(m.elements).filter((e) => String(e.kind) === kind && !(e as { deleted?: boolean }).deleted).map((e) => e.id);
  const run = (m: ModelState, command: unknown) => withUpgradePolicy(() => true, () => executeCommand(m, command as Parameters<typeof executeCommand>[1]));

  it("refuses to delete a mesh file a part type still takes its shape from, whatever the policy; with the type, it goes", () => {
    const model = landed();
    const [file] = ids(model, MESH_FILE_KIND);
    const [type] = ids(model, "part_type");
    for (const policy of ["refuse", "cascade"]) {
      const refused = run(model, { type: "delete_elements", ids: [file], policy });
      expect(refused.ok).toBe(false);
      if (!refused.ok) expect(refused.error.message).toContain("still takes its shape from this mesh file");
    }
    const all = run(model, { type: "delete_elements", ids: [file, type, ...ids(model, "part")], policy: "refuse" });
    expect(all.ok).toBe(true);
  });

  it("a part moved, copied and deleted keeps naming the same file; undo after deleting brings the record back", () => {
    let model = landed(PYRAMID.corners, 1);
    const [part] = ids(model, "part");
    const [file] = ids(model, MESH_FILE_KIND);
    const history: Changeset[] = [];
    const step = (command: unknown) => {
      const c = commit(model, command, history);
      history.push(c.changeset);
      model = c.model;
      return c.changeset;
    };
    step({ type: "move_elements", ids: [part], delta: { x: 500, y: 0 } });
    expect((model.elements[part!] as PartInstance).position.x).toBe(500);
    const gone = step({ type: "delete_elements", ids: [file, ...ids(model, "part_type"), part], policy: "refuse" });
    expect(ids(model, MESH_FILE_KIND)).toEqual([]);
    step({ type: "undo", revision: gone.revision });
    expect(ids(model, MESH_FILE_KIND)).toEqual([file]);
    expect(meshFileInfoOf(model.elements[file!])).not.toBeNull();
    expect(ids(model, "part")).toEqual([part]);
  });

  it("two branches adding different meshes merge with no conflict; the same mesh on both is one record", () => {
    const base = opts.model;
    const main = landed(PYRAMID.corners);
    const branch = landed(PYRAMID.corners.map(([x, y, z]) => [x, y, z * 2] as V));
    const both = new Set<string>([...ids(main, MESH_FILE_KIND), ...ids(branch, MESH_FILE_KIND)]);
    expect(both.size).toBe(2);
    const at = (m: ModelState) => (id: string) => m.elements[id] ?? null;
    const changed = (m: ModelState) => Object.keys(m.elements).filter((id) => !base.elements[id]) as Parameters<typeof threeWayMerge>[3] extends readonly (infer T)[] ? T[] : never;
    const merged = threeWayMerge(at(base) as never, at(main) as never, at(branch) as never, changed(branch), changed(main));
    expect(merged.conflicts.filter((c) => both.has(String(c.elementId)))).toEqual([]);
    expect(merged.writes.map((w) => String(w.record?.kind ?? "")).filter((k) => k === MESH_FILE_KIND)).toHaveLength(1);
    const same = threeWayMerge(at(base) as never, at(main) as never, at(main) as never, changed(main), changed(main));
    expect(same.conflicts).toEqual([]);
  });
});
