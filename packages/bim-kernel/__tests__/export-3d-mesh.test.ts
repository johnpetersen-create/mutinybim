/**
 * @jest-environment node
 *
 * High-detail 3D export targets (`glb`, `obj`, `stl`) on `EXPORT_TARGET_POINT`:
 * - Manifold-3D modeled parts export full fine triangle meshes (not boxes) with crease-split normals.
 * - GLB and OBJ outputs round-trip through `@permitzip/bim-geometry` (`readGltf` / `readObj`).
 * - Single-object and `part_type` exports auto-center at origin with base on ground (`z = 0`).
 * - Walls with openings, slabs with holes, runs, and PBR materials export cleanly.
 * - Every target is byte-deterministic for identical inputs.
 */
import { MeshCache, readGltf, readObj } from "@permitzip/bim-geometry";
import {
  DEFAULT_SETTINGS,
  asElementId,
  asRevision,
  exampleRooftopUnit,
  executeCommand,
  partMesh,
  setPartMeshProvider,
  withUpgradePolicy,
  type Command,
  type ModelState,
  type PartInstance,
  type PartTypeElement,
  type Slab,
} from "../src";
import {
  EXPORT_TARGET_POINT,
  GLB_EXPORT_TARGET,
  OBJ_EXPORT_TARGET,
  STL_EXPORT_TARGET,
  exportGlb,
  exportObj,
  exportStl,
  exportTargetDeterminismProblem,
  exportTo,
  extractExportScene,
} from "../src/formats";
import { activePackSet } from "../src/packs";
import { nodeManifoldEngine } from "../../bim-geometry/testing/node-manifold";

const PROJECT = { id: "proj-3d", name: "Sample Building", number: "1001" };
const TIME_STAMP = "2026-12-02T12:00:00";

function buildModel(): ModelState {
  let m: ModelState = {
    modelId: "export-3d-test",
    revision: asRevision(0),
    elements: {},
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
  const run = (command: Command) => {
    const res = withUpgradePolicy(() => true, () => executeCommand(m, command));
    if (!res.ok) throw new Error(res.error.message);
    m = res.model;
  };
  run({ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  run({ type: "create_level", levelId: "roof", name: "Roof", elevationMm: 4000 });
  run({
    type: "add_architecture",
    levelId: "L1",
    walls: [
      {
        wallId: "w-1",
        start: { x: 0, y: 0 },
        end: { x: 6000, y: 0 },
        thicknessMm: 200,
        heightMm: 3500,
        wallType: "Exterior Wall",
      },
    ],
    openings: [
      {
        openingId: "d-1",
        wallId: "w-1",
        kind: "door",
        offsetMm: 2500,
        widthMm: 1000,
        mark: "D-1",
      },
    ],
    rooms: [],
    casework: [],
  });
  // Add a slab with an interior stairwell hole directly to test hole-bridge triangulation
  const slab: Slab = {
    id: asElementId("slab-1"),
    kind: "slab",
    version: 1,
    authoredRev: {},
    partition: { level: "Level 1", zone: "*", discipline: "architecture" },
    thickness: 200,
    outline: [
      { x: 0, y: 0 },
      { x: 6000, y: 0 },
      { x: 6000, y: 5000 },
      { x: 0, y: 5000 },
    ],
    placement: {
      kind: "area",
      levelId: asElementId("L1"),
      outline: [
        { x: 0, y: 0 },
        { x: 6000, y: 0 },
        { x: 6000, y: 5000 },
        { x: 0, y: 5000 },
      ],
      offsetMm: 0,
      vertical: "top",
      holes: [
        [
          { x: 2000, y: 1500 },
          { x: 3500, y: 1500 },
          { x: 3500, y: 3000 },
          { x: 2000, y: 3000 },
        ],
      ],
    },
  };
  m = { ...m, elements: { ...m.elements, [slab.id]: slab } };
  run({
    type: "place_part",
    partId: "rtu-1",
    typeId: "type-rtu",
    partType: exampleRooftopUnit(),
    levelId: "roof",
    position: { x: 8000, y: 6000 },
    mark: "RTU-1",
  });
  run({
    type: "route_run",
    idPrefix: "r1",
    levelId: "L1",
    domain: "duct",
    elevationMm: 2800,
    system: { id: "sys-sa", kind: "supply_air", name: "Supply Air" },
    size: { shape: "round", diameter: 300 },
    points: [
      { x: 1000, y: 1000 },
      { x: 4000, y: 1000 },
    ],
  });
  return m;
}

function parseGlbJson(bytes: Uint8Array): { json: Record<string, unknown>; bin: Uint8Array } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  expect(view.getUint32(0, true)).toBe(0x46546c67); // "glTF"
  expect(view.getUint32(4, true)).toBe(2);
  expect(view.getUint32(8, true)).toBe(bytes.byteLength);
  const jsonLen = view.getUint32(12, true);
  expect(view.getUint32(16, true)).toBe(0x4e4f534a); // "JSON"
  const jsonText = new TextDecoder().decode(bytes.subarray(20, 20 + jsonLen));
  const json = JSON.parse(jsonText) as Record<string, unknown>;
  const binStart = 20 + jsonLen;
  let bin: Uint8Array = new Uint8Array(0);
  if (binStart < bytes.byteLength) {
    const binLen = view.getUint32(binStart, true);
    expect(view.getUint32(binStart + 4, true)).toBe(0x004e4942); // "BIN\0"
    bin = bytes.subarray(binStart + 8, binStart + 8 + binLen);
  }
  return { json, bin };
}

describe("3D mesh export targets (glb, obj, stl)", () => {
  afterEach(() => setPartMeshProvider(null));

  it("keeps isolated closed ducts watertight and outward under a rigid move", () => {
    type Point = readonly [number, number, number];
    const sub = (a: Point, b: Point): Point => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
    const cross = (a: Point, b: Point): Point => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    const dot = (a: Point, b: Point): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const model = buildModel();
    const original = Object.values(model.elements).find((element) => element.kind === "run_segment");
    if (original?.kind !== "run_segment") throw new Error("Missing swept duct fixture");
    const native = [
      original,
      { ...original, size: { shape: "rect", width: 400, height: 200 } as const, end: { ...original.end, z: original.end.z + 3000 } },
      // Several consecutive rim samples lie on the same straight edge.
      { ...original, size: { shape: "oval", width: 1400, height: 200 } as const },
    ];
    const move = ({ x, y, z }: { x: number; y: number; z: number }) => ({ x: 9000 - y, y: -4000 + x, z: 500 + z });
    const inverse = ([x, y, z]: Point): Point => [y + 4000, 9000 - x, z - 500];
    for (const run of native) {
      const read = (specimen: typeof run) => {
        const fixture = { ...model, elements: { ...model.elements, [run.id]: specimen } };
        const { bytes, scene } = exportGlb(fixture, { kind: "elements", ids: [run.id] }, { centerAtOrigin: false });
        expect(scene.nodes.map(({ id }) => id)).toEqual([run.id]);
        const mesh = readGltf(bytes, { mmPerUnit: 1000, upAxis: "y" });
        const centre: Point = [(specimen.start.x + specimen.end.x) / 2,
          (specimen.start.y + specimen.end.y) / 2, (specimen.start.z + specimen.end.z) / 2];
        const vertices: Point[] = [];
        for (let i = 0; i < mesh.positions.length; i += 3) vertices.push([
          mesh.positions[i]!, mesh.positions[i + 1]!, mesh.positions[i + 2]!,
        ]);
        const edges = new Map<string, { count: number; balance: number }>();
        expect(mesh.indices.length).toBeGreaterThan(0);
        expect(mesh.indices.length % 3).toBe(0);
        for (let i = 0; i < mesh.indices.length; i += 3) {
          const a = vertices[mesh.indices[i]!]!, b = vertices[mesh.indices[i + 1]!]!, c = vertices[mesh.indices[i + 2]!]!;
          const normal = cross(sub(b, a), sub(c, a));
          expect(Math.hypot(...normal)).toBeGreaterThan(1);
          expect(dot(normal, sub(a, centre))).toBeGreaterThan(0);
          for (const [start, end] of [[a, b], [b, c], [c, a]] as const) {
            // The writer splits vertices at creases. Use geometric edges,
            // with opposite traversal on the two faces incident to each edge.
            const s = start.join(","), e = end.join(",");
            const key = [s, e].sort().join("/");
            const tally = edges.get(key) ?? { count: 0, balance: 0 };
            tally.count++;
            tally.balance += s < e ? 1 : -1;
            edges.set(key, tally);
          }
        }
        expect(edges.size).toBeGreaterThan(0);
        for (const tally of edges.values()) expect(tally).toEqual({ count: 2, balance: 0 });
        return { vertices, triangles: mesh.indices.length / 3 };
      };
      const base = read(run);
      const moved = read({ ...run, start: move(run.start), end: move(run.end) });
      expect(moved.triangles).toBe(base.triangles);
      const movedPoints = moved.vertices.map(inverse);
      for (const point of base.vertices) {
        const match = movedPoints.findIndex((other) => Math.hypot(...sub(point, other)) < 0.005);
        expect(match).toBeGreaterThanOrEqual(0);
        movedPoints.splice(match, 1);
      }
      expect(movedPoints).toEqual([]);
    }
  });

  it("registers glb, obj, and stl on EXPORT_TARGET_POINT with model, level, and elements scopes", () => {
    const items = activePackSet().items(EXPORT_TARGET_POINT);
    expect(items).toContain(GLB_EXPORT_TARGET);
    expect(items).toContain(OBJ_EXPORT_TARGET);
    expect(items).toContain(STL_EXPORT_TARGET);
    expect(GLB_EXPORT_TARGET.scopes).toEqual(["model", "level", "elements"]);
    expect(OBJ_EXPORT_TARGET.scopes).toEqual(["model", "level", "elements"]);
    expect(STL_EXPORT_TARGET.scopes).toEqual(["model", "level", "elements"]);
  });

  it("reports the exact GLB nodes, in-scope exclusions, and effective origin without changing the model", () => {
    const model = buildModel();
    const ids = ["w-1", "w-1", "L1", "d-1", "missing"].map(asElementId);
    const input = {
      model, project: PROJECT, timeStamp: TIME_STAMP, scope: { kind: "elements" as const, ids },
    };
    const artifact = exportTo("glb", { ...input, options: { unit: "ft", upAxis: "z", detail: "coarse", centerAtOrigin: true } });
    const { json } = parseGlbJson(artifact.bytes);
    const emittedIds = (json.nodes as Array<{ extras: { mutinybimId: string } }>).map((node) => node.extras.mutinybimId);
    expect(emittedIds).toEqual(["d-1", "w-1"]);
    expect(artifact.row).toMatchObject({ modelId: model.modelId, revision: model.revision, scope: input.scope });
    expect(artifact.row.meshManifest).toEqual({
      version: 1, unit: "m", upAxis: "y", handedness: "right", detail: "coarse",
      centered: true, sourceFrame: "model", originMm: expect.any(Array),
      included: { count: 2, ids: emittedIds },
      excluded: [
        { reason: "missing", count: 1, ids: ["missing"] },
        { reason: "non-physical", count: 1, ids: ["L1"] },
      ],
    });
    const withoutCentering = exportTo("glb", { ...input, options: { detail: "coarse", centerAtOrigin: false } });
    const parse = (bytes: Uint8Array) => readGltf(bytes, { mmPerUnit: 1000, upAxis: "y" });
    const emitted = parse(artifact.bytes);
    const unshifted = parse(withoutCentering.bytes);
    const origin = artifact.row.meshManifest?.originMm;
    if (!origin) throw new Error("expected the source origin of the centered mesh");
    expect(origin[0]).toBe(3000);
    for (const axis of [0, 1, 2] as const) {
      expect(emitted.bounds.min[axis] + origin[axis]).toBeCloseTo(unshifted.bounds.min[axis]);
    }
    expect(withoutCentering.row.meshManifest).toMatchObject({ centered: false, originMm: [0, 0, 0] });
  });

  it("matches the other writers' units and axes, and keeps only bounded exclusion samples", () => {
    const model = buildModel();
    const missing = Array.from({ length: 14 }, (_, i) => `not-found-${String(i).padStart(2, "0")}`);
    const longId = "not-found-".repeat(12);
    const input = {
      model, project: PROJECT, timeStamp: TIME_STAMP,
      scope: { kind: "elements" as const, ids: ["w-1", ...missing, longId].map(asElementId) },
    };
    const obj = exportTo("obj", { ...input, options: { unit: "in", upAxis: "z", centerAtOrigin: false } });
    const decoded = new TextDecoder().decode(obj.bytes);
    expect(decoded).toContain("# Units: inches\n# Up-axis: Z");
    expect(obj.row.meshManifest).toMatchObject({
      unit: "in", upAxis: "z", centered: false, originMm: [0, 0, 0],
      included: { count: 1, ids: ["w-1"] },
      excluded: [{ reason: "missing", count: missing.length + 1, ids: missing.slice(0, 8) }],
    });
    const stl = exportTo("stl", { ...input, options: { unit: "bad-unit", upAxis: "y" } });
    expect(stl.row.meshManifest).toMatchObject({ unit: "mm", upAxis: "z" });
    expect(stl.bytes.length).toBe(84 + 50 * stl.row.counts.triangles!);
  });

  it("exports a Manifold-3D modeled part at full fine detail to GLB, OBJ, and STL and round-trips through bim-geometry readers", async () => {
    setPartMeshProvider(new MeshCache(await nodeManifoldEngine()));
    const model = buildModel();
    const partType = model.elements["type-rtu"];
    if (partType?.kind !== "part_type") throw new Error("expected part_type");
    const rawMesh = partMesh(partType.definition, {}, "fine");
    let nonDegenerateTris = 0;
    for (let t = 0; t < rawMesh.triangleCount; t++) {
      const i0 = rawMesh.indices[t * 3] ?? 0;
      const i1 = rawMesh.indices[t * 3 + 1] ?? 0;
      const i2 = rawMesh.indices[t * 3 + 2] ?? 0;
      const ax = rawMesh.positions[i0 * 3] ?? 0;
      const ay = rawMesh.positions[i0 * 3 + 1] ?? 0;
      const az = rawMesh.positions[i0 * 3 + 2] ?? 0;
      const ux = (rawMesh.positions[i1 * 3] ?? 0) - ax;
      const uy = (rawMesh.positions[i1 * 3 + 1] ?? 0) - ay;
      const uz = (rawMesh.positions[i1 * 3 + 2] ?? 0) - az;
      const vx = (rawMesh.positions[i2 * 3] ?? 0) - ax;
      const vy = (rawMesh.positions[i2 * 3 + 1] ?? 0) - ay;
      const vz = (rawMesh.positions[i2 * 3 + 2] ?? 0) - az;
      if (Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) >= 1e-12) nonDegenerateTris++;
    }
    expect(nonDegenerateTris).toBeGreaterThan(24);

    // 1. Export single placed part -> GLB (auto-centered at origin, resting on z=0)
    const glbArt = exportTo("glb", {
      model,
      project: PROJECT,
      timeStamp: TIME_STAMP,
      scope: { kind: "elements", ids: [asElementId("rtu-1")] },
    });
    expect(glbArt.row.fileName.endsWith(".glb")).toBe(true);
    expect(glbArt.row.mediaType).toBe("model/gltf-binary");
    expect(glbArt.row.counts.objects).toBe(1);
    expect(glbArt.row.counts.triangles).toBeGreaterThanOrEqual(nonDegenerateTris);

    const { json } = parseGlbJson(glbArt.bytes);
    expect(json.asset).toEqual({ version: "2.0", generator: "MutinyBIM" });
    expect((json.nodes as Array<{ name: string }>)[0]?.name).toContain("RTU-1");
    expect((json.materials as unknown[]).length).toBeGreaterThanOrEqual(1);

    // Round-trip through MutinyBIM's own glTF importer!
    const importedGlb = readGltf(glbArt.bytes, { mmPerUnit: 1000, upAxis: "y" });
    expect(importedGlb.triangleCount).toBe(glbArt.row.counts.triangles);
    // Centered at origin: horizontal center near (0, 0) and bottom resting at z = 0
    expect(Math.abs((importedGlb.bounds.min[0] + importedGlb.bounds.max[0]) / 2)).toBeLessThan(1);
    expect(Math.abs((importedGlb.bounds.min[1] + importedGlb.bounds.max[1]) / 2)).toBeLessThan(1);
    expect(importedGlb.bounds.min[2]).toBeCloseTo(0, 1);

    // 2. Export to OBJ and round-trip through readObj
    const objArt = exportTo("obj", {
      model,
      project: PROJECT,
      timeStamp: TIME_STAMP,
      scope: { kind: "elements", ids: [asElementId("rtu-1")] },
    });
    expect(objArt.row.mediaType).toBe("model/obj");
    const objText = new TextDecoder().decode(objArt.bytes);
    expect(objText).toContain("# Units: meters");
    expect(objText).toContain("o RTU-1");
    expect(objText).toContain("vn ");
    const importedObj = readObj(objText, { mmPerUnit: 1000, upAxis: "y" });
    expect(importedObj.triangleCount).toBe(objArt.row.counts.triangles);

    // 3. Export to Binary STL
    const stlArt = exportTo("stl", {
      model,
      project: PROJECT,
      timeStamp: TIME_STAMP,
      scope: { kind: "elements", ids: [asElementId("rtu-1")] },
    });
    expect(stlArt.row.mediaType).toBe("model/stl");
    const stlView = new DataView(stlArt.bytes.buffer, stlArt.bytes.byteOffset, stlArt.bytes.byteLength);
    const stlTris = stlView.getUint32(80, true);
    expect(stlTris).toBe(stlArt.row.counts.triangles);
    expect(stlArt.bytes.byteLength).toBe(84 + stlTris * 50);
  });

  it("exports a part_type directly by its typeId even without selecting a placed instance", async () => {
    setPartMeshProvider(new MeshCache(await nodeManifoldEngine()));
    const model = buildModel();
    const { bytes, scene } = exportGlb(model, { kind: "elements", ids: [asElementId("type-rtu")] });
    expect(scene.nodes).toHaveLength(1);
    expect(scene.centered).toBe(true);
    expect(scene.triangleCount).toBeGreaterThan(24);
    const { json } = parseGlbJson(bytes);
    expect((json.meshes as unknown[]).length).toBe(1);
  });

  it("exports full model with walls (door opening cut out), slab with hole, high-detail round runs, and respects detail levels", async () => {
    setPartMeshProvider(new MeshCache(await nodeManifoldEngine()));
    const model = buildModel();
    const fine = extractExportScene(model, { kind: "model" }, { detail: "fine" });
    const coarse = extractExportScene(model, { kind: "model" }, { detail: "coarse" });

    // Fine radial segments (32) produce substantially more triangles on round runs than coarse (12)
    expect(fine.nodes.length).toBeGreaterThanOrEqual(4);
    expect(fine.triangleCount).toBeGreaterThan(coarse.triangleCount);
    expect(fine.centered).toBe(false);

    // The round duct runs along +x. Both caps must cover the full regular
    // polygon, with opposite winding and no loss of circumferential detail.
    for (const [scene, sides] of [[fine, 32], [coarse, 12]] as const) {
      const duct = scene.nodes.find((node) => node.kind === "run_segment")!;
      const { positions, indices } = duct;
      expect(indices.length / 3).toBe(2 * sides + 2 * (sides - 2));
      const area = sides * 150 ** 2 * Math.sin(2 * Math.PI / sides) / 2;
      for (const [x, sign] of [[1000, -1], [4000, 1]] as const) {
        let sum = 0, count = 0;
        for (let i = 0; i < indices.length; i += 3) {
          const a = 3 * indices[i]!, b = 3 * indices[i + 1]!, c = 3 * indices[i + 2]!;
          if (positions[a] !== x || positions[b] !== x || positions[c] !== x) continue;
          const dy = (j: number) => positions[j + 1]! - positions[a + 1]!;
          const dz = (j: number) => positions[j + 2]! - positions[a + 2]!;
          const signed = (dy(b) * dz(c) - dy(c) * dz(b)) / 2;
          expect(signed * sign).toBeGreaterThan(0);
          sum += signed;
          count++;
        }
        expect(count).toBe(sides - 2);
        expect(sum / area).toBeCloseTo(sign, 5);
      }
    }

    // Slab with hole should have more triangles than a plain 12-triangle box (4 outer + 4 inner walls + bridged caps)
    const slabNode = fine.nodes.find((n) => n.id === "slab-1");
    expect(slabNode).toBeDefined();
    expect((slabNode?.indices.length ?? 0) / 3).toBeGreaterThan(24);

    // Adjacent cap triangles share their corners. The side at the same
    // coordinate still needs its own normal to preserve the crease.
    const slab = fine.nodes.find((n) => n.id === "slab-1")!;
    const positions = new Set<string>();
    const corners = new Set<string>();
    for (let i = 0; i < slab.positions.length; i += 3) {
      const position = slab.positions.subarray(i, i + 3).join(",");
      positions.add(position);
      corners.add(position + ":" + slab.normals.subarray(i, i + 3).join(","));
    }
    expect(corners.size).toBe(slab.positions.length / 3);
    expect(corners.size).toBeGreaterThan(positions.size);
    expect(Math.max(...slab.indices)).toBeLessThan(corners.size);

    // Every emitted vertex normal must be finite and unit length
    for (const node of fine.nodes) {
      for (let i = 0; i < node.normals.length; i += 3) {
        const len = Math.hypot(node.normals[i] ?? 0, node.normals[i + 1] ?? 0, node.normals[i + 2] ?? 0);
        expect(len).toBeCloseTo(1, 3);
      }
    }

    // Level scope exports only L1 elements (excludes roof RTU)
    const l1 = extractExportScene(model, { kind: "level", levelId: asElementId("L1") });
    expect(l1.nodes.some((n) => n.id === "w-1")).toBe(true);
    expect(l1.nodes.some((n) => n.id === "rtu-1")).toBe(false);
  });

  it("produces byte-identical deterministic outputs for glb, obj, and stl", async () => {
    setPartMeshProvider(new MeshCache(await nodeManifoldEngine()));
    const model = buildModel();
    for (const target of ["glb", "obj", "stl"] as const) {
      expect(
        exportTargetDeterminismProblem(target, {
          model,
          project: PROJECT,
          timeStamp: TIME_STAMP,
          scope: { kind: "model" },
        }),
      ).toBeNull();
    }
    const objInches = exportObj(model, { kind: "elements", ids: [asElementId("rtu-1")] }, { unit: "in" });
    expect(new TextDecoder().decode(objInches.bytes)).toContain("# Units: inches");
    const stlFeet = exportStl(model, { kind: "elements", ids: [asElementId("rtu-1")] }, { unit: "ft" });
    expect(new TextDecoder().decode(stlFeet.bytes.subarray(0, 40))).toContain("feet");
  });

  it("reports skipped element counts by reason (planned, no_geometry, no_provider) and warns on unregistered add-on kinds", async () => {
    setPartMeshProvider(new MeshCache(await nodeManifoldEngine()));
    const base = buildModel();
    const emptyType: PartTypeElement = {
      id: asElementId("pt-empty"),
      kind: "part_type",
      version: 1,
      authoredRev: {},
      partition: { level: "*", zone: "*", discipline: "mechanical" },
      definition: {
        familyName: "Placeholder",
        typeName: "Empty Geometry Device",
        category: "mechanical_equipment",
        typeParams: [],
        typeValues: {},
        instanceParams: [],
        connectors: [],
        geometry: [],
        symbol: [],
        tagFields: ["mark"],
        source: { kind: "builtin", libraryVersion: "1.0.0" },
      },
    };
    const emptyPart: PartInstance = {
      id: asElementId("part-empty-1"),
      kind: "part",
      version: 1,
      authoredRev: {},
      partition: { level: "Level 1", zone: "*", discipline: "mechanical" },
      typeId: asElementId("pt-empty"),
      levelId: asElementId("L1"),
      position: { x: 1000, y: 1000 },
      offsetMm: 0,
      rotationDeg: 0,
      mark: "EMP-1",
      values: {},
    };
    const plannedPart: PartInstance = {
      ...emptyPart,
      id: asElementId("part-planned-1"),
      typeId: asElementId("pt-rtu"),
      mark: "RTU-PLANNED",
      planned: { note: "Future phase" },
    };
    const unknownAddonEl = {
      id: asElementId("addon-custom-1"),
      kind: "zz.unregistered_solid",
      version: 1,
      authoredRev: {},
      partition: { level: "Level 1", zone: "*", discipline: "architecture" },
    } as unknown as ModelState["elements"][string];

    const model: ModelState = {
      ...base,
      elements: {
        ...base.elements,
        "pt-empty": emptyType,
        "part-empty-1": emptyPart,
        "part-planned-1": plannedPart,
        "addon-custom-1": unknownAddonEl,
      },
    };

    const artifact = exportTo("glb", {
      model,
      project: PROJECT,
      timeStamp: TIME_STAMP,
      scope: { kind: "model" },
    });

    // Levels and bare wall openings (already subtracted from host wall) must not be miscounted as missing.
    expect(artifact.row.counts.skipped_planned).toBe(1);
    expect(artifact.row.counts.skipped_no_geometry).toBe(1);
    expect(artifact.row.counts.skipped_no_provider).toBe(1);
    expect(artifact.row.summary).toContain("skipped 1 planned, 1 no geometry, 1 no provider");
    expect(artifact.row.warnings.some((w) => w.includes("zz.unregistered_solid") && w.includes("no 3D geometry provider"))).toBe(true);
    expect(artifact.row.meshManifest?.excluded).toEqual([
      { reason: "no-geometry", count: 1, ids: ["part-empty-1"] },
      { reason: "no-provider", count: 1, ids: ["addon-custom-1"] },
      { reason: "planned", count: 1, ids: ["part-planned-1"] },
    ]);

    const scene = extractExportScene(model, { kind: "model" });
    expect(scene.skipped).toEqual({
      planned: 1,
      noGeometry: 1,
      noProvider: 1,
      noProviderKinds: ["zz.unregistered_solid"],
    });
  });
});
