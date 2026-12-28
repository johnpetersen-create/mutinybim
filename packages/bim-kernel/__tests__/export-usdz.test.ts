/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { asElementId, asRevision, DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type Command, type ModelState, type PartTypeDefinition } from "../src";
import { exportTo, exportTargets, USDZ_EXPORT_TARGET, writeUsdz, extractExportScene } from "../src/formats";
import { MATERIAL_POINT } from "../src/materials";
import { PackSet, contribute, definePack, withPackSet } from "../src/packs";
import { storedZip } from "../src/export/stored-zip";

function fixture(): ModelState {
  let model: ModelState = { modelId: "synthetic-ar", revision: asRevision(0), settings: DEFAULT_SETTINGS, elements: {}, connections: [] };
  const add = (command: Command) => {
    const result = withUpgradePolicy(() => true, () => executeCommand(model, command));
    if (!result.ok) throw new Error(result.error.message);
    model = result.model;
  };
  add({ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 2500 });
  const box: PartTypeDefinition = {
    familyName: "Box", typeName: "Box", category: "generic", typeParams: [], typeValues: {}, instanceParams: [],
    connectors: [], symbol: [{ kind: "rect", center: [0, 0], size: [2000, 1000] }], tagFields: [], source: { kind: "builtin", libraryVersion: "1" },
    geometry: [{ kind: "box", center: [0, 0, 500], size: [2000, 1000, 1000] }],
  };
  add({ type: "place_part", partId: "box", typeId: "type-box", partType: box, levelId: "L1", position: { x: -500_000_000, y: -4_000_000_000 }, rotationDeg: 0, values: { "material.id": "artest.red" } });
  add({ type: "place_part", partId: "glass", typeId: "type-glass", partType: { ...box, typeName: "Glass" }, levelId: "L1", position: { x: -499_997_000, y: -4_000_000_000 }, rotationDeg: 0, values: { "material.id": "artest.glass" } });
  return model;
}
const colors = definePack({ id: "artest", name: "AR Test", version: "1.0.0", kernel: "^1.11.0" }, [
  contribute(MATERIAL_POINT, [
    { id: "artest.red", name: "Red", color: "#ff0000", metalness: 0.25, roughness: 0.4 },
    { id: "artest.glass", name: "Glass", color: "#00ff00", opacity: 0.35, emissive: "#0000ff", emissiveIntensity: 2 },
  ]),
]);
const scope = { kind: "elements" as const, ids: ["box", "glass"].map(asElementId) };

function readEntry(bytes: Uint8Array, localAt = 0) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  expect(view.getUint32(localAt, true)).toBe(0x04034b50);
  expect(view.getUint16(localAt + 8, true)).toBe(0); // stored
  expect(view.getUint16(localAt + 6, true) & 1).toBe(0); // not encrypted
  const nameLength = view.getUint16(localAt + 26, true);
  const at = localAt + 30 + nameLength + view.getUint16(localAt + 28, true);
  const name = new TextDecoder().decode(bytes.subarray(localAt + 30, localAt + 30 + nameLength));
  const data = bytes.subarray(at, at + view.getUint32(localAt + 18, true));
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
  }
  expect((crc ^ 0xffffffff) >>> 0).toBe(view.getUint32(localAt + 14, true));
  expect(data.length).toBe(view.getUint32(localAt + 22, true));
  return { at, name, data, end: at + data.length };
}

it("exports a native, deterministic USDZ with correct real/table size and no survey origin offset", () => {
  const model = fixture(), before = JSON.stringify(model);
  const input = { model, project: { id: "test", name: "Synthetic boxes" }, timeStamp: "2026-12-27T00:00:00Z", scope };
  withPackSet(PackSet.create([colors]), () => {
    expect(exportTargets()).toContain(USDZ_EXPORT_TARGET);
    for (const scaleDenominator of [1, 10, 20, 30, 50] as const) {
      const options = { scaleDenominator };
      const artifact = exportTo("usdz", { ...input, options });
      expect(artifact.bytes).toEqual(exportTo("usdz", { ...input, options }).bytes);
      expect(artifact.row.warnings.join(" ")).not.toMatch(/source millimetre precision/);
      expect(artifact.row).toMatchObject({ mediaType: "model/vnd.usdz+zip", counts: { triangles: 24 },
        meshManifest: { unit: "m", upAxis: "y", scaleDenominator, centered: true, originMm: [-499998500, -4000000000, 2500] } });
      const entry = readEntry(artifact.bytes);
      expect(entry.at % 64).toBe(0);
      expect(entry.name).toBe("model.usda");
      const layer = new TextDecoder().decode(entry.data);
      expect(layer).toContain('defaultPrim = "Model"');
      expect(layer).toContain('metersPerUnit = 1');
      expect(layer).toContain('upAxis = "Y"');
      expect(layer).toContain('diffuseColor = (1, 0, 0)');
      expect(layer).toContain('emissiveColor = (0, 0, 2)');
      expect(layer).toContain('inputs:metallic = 0.25');
      expect(layer).toMatch(/inputs:roughness = 0\.400/);
      expect(layer).toMatch(/inputs:opacity = 0\.349/);
      const points = [...layer.matchAll(/point3f\[\] points = \[([\s\S]*?)\]/g)].flatMap(m =>
        [...(m[1] ?? "").matchAll(/\(([^,)]+),\s*([^,)]+),\s*([^,)]+)\)/g)].map(p => p.slice(1).map(Number)));
      const extent = (axis: number) => {
        const values = points.map(p => p[axis] ?? NaN);
        return [Math.min(...values), Math.max(...values)] as const;
      };
      const [x0, x1] = extent(0), [y0, y1] = extent(1), [z0, z1] = extent(2);
      expect(x1 - x0).toBeCloseTo(5 / scaleDenominator, 6);
      expect(y0).toBe(0);
      expect(y1).toBeCloseTo(1 / scaleDenominator, 6);
      expect(z1 - z0).toBeCloseTo(1 / scaleDenominator, 6);
      expect(x0 + x1).toBeCloseTo(0, 6);
      expect(z0 + z1).toBeCloseTo(0, 6);
    }
    expect(() => exportTo("usdz", { ...input, scope: { kind: "elements", ids: [] } })).toThrow(/nonempty/);
    expect(() => exportTo("usdz", { ...input, options: { scaleDenominator: 2 } })).toThrow(/denominator/);
    expect(() => exportTo("usdz", { ...input, options: { centerAtOrigin: false } })).toThrow(/centered/);
    expect(() => exportTo("usdz", { ...input, options: { unit: "in" } })).toThrow(/metres/);
    const scene = extractExportScene(model, scope, { centerAtOrigin: true, doublePrecision: true, separatePartMaterials: true });
    const node = scene.nodes[0];
    expect(node).toBeDefined();
    if (!node) throw new Error("missing node");
    expect(() => writeUsdz({ ...scene, nodes: [{ ...node, indices: new Uint32Array([0, 1, 123456]) }] })).toThrow(/index/);
  });
  expect(JSON.stringify(model)).toBe(before);
});

it.each([[1, 16_384_001], [1, 16_500_001], [10, 10_240_002], [20, 16_000_002]] as const)("warns of a collapsed 1 mm edge at scale 1:%i and x=%i mm", (scaleDenominator, x) => {
  let model: ModelState = { modelId: "ar-precision", revision: asRevision(0), settings: DEFAULT_SETTINGS, elements: {}, connections: [] };
  const add = (command: Command) => {
    const result = withUpgradePolicy(() => true, () => executeCommand(model, command));
    if (!result.ok) throw new Error(result.error.message);
    model = result.model;
  };
  add({ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  for (const sign of [-1, 1]) {
    const box: PartTypeDefinition = {
      familyName: "Thin box", typeName: "PRIVATE-TYPE-CANARY", category: "generic", typeParams: [], typeValues: {}, instanceParams: [],
      connectors: [], symbol: [{ kind: "rect", center: [0, 0], size: [1, 100] }], tagFields: [], source: { kind: "builtin", libraryVersion: "1" },
      geometry: [{ kind: "box", center: [sign / 2, 0, 50], size: [1, 100, 100] }],
    };
    add({ type: "place_part", partId: `canary-${sign}`, typeId: `thin-${sign}`, partType: box, mark: "PRIVATE-MARK-CANARY", levelId: "L1",
      position: { x: sign * x, y: 0 }, rotationDeg: 0, values: { "material.id": "arprivate.canary" } });
  }
  const privateMaterial = definePack({ id: "arprivate", name: "AR private test", version: "1.0.0", kernel: "^1.11.0" }, [
    contribute(MATERIAL_POINT, [{ id: "arprivate.canary", name: "PRIVATE-MATERIAL-CANARY", color: "#ff0000" }]),
  ]);
  withPackSet(PackSet.create([privateMaterial]), () => {
    const scope = { kind: "elements" as const, ids: ["canary--1", "canary-1"].map(asElementId) };
    const artifact = exportTo("usdz", { model, project: { id: "test", name: "Synthetic precision boxes" }, timeStamp: "2026-12-27T00:00:00Z", scope, options: { scaleDenominator } });
    const layer = new TextDecoder().decode(readEntry(artifact.bytes).data);
    const points = [...layer.matchAll(/point3f\[\] points = \[([\s\S]*?)\]/g)].flatMap(m =>
      [...(m[1] ?? "").matchAll(/\(([^,)]+),\s*([^,)]+),\s*([^,)]+)\)/g)].map(p => Math.fround(Number(p[1])))).filter(n => n > 0);
    expect(Math.max(...points) - Math.min(...points)).toBe(0);
    expect(layer).toContain("PRIVATE-TYPE-CANARY");
    expect(layer).toContain("PRIVATE-MARK-CANARY");
    expect(layer).toContain("PRIVATE-MATERIAL-CANARY");
    expect(artifact.row.warnings.join(" ")).toMatch(/labels.*marks.*IDs/);
    expect(artifact.row.warnings.join(" ")).toMatch(/source millimetre precision/);
  });
});

it("keeps split material triangles and reindexes each group's points", () => {
  const model = fixture();
  withPackSet(PackSet.create([colors]), () => {
    const scene = extractExportScene(model, scope, { centerAtOrigin: true, doublePrecision: true, separatePartMaterials: true });
    const a = scene.nodes[0], b = scene.nodes[1];
    if (!a || !b) throw new Error("missing scene nodes");
    const countA = a.positions.length / 3, countB = b.positions.length / 3;
    const combined = {
      ...a, positions: new Float64Array([...a.positions, ...b.positions]),
      normals: new Float32Array([...a.normals, ...b.normals]),
      indices: new Uint32Array([...a.indices, ...Array.from(b.indices, i => i + countA)]),
      materialGroups: [
        { materialIndex: a.materialIndex, vertexStart: 0, vertexCount: countA, indexStart: 0, indexCount: a.indices.length },
        { materialIndex: b.materialIndex, vertexStart: countA, vertexCount: countB, indexStart: a.indices.length, indexCount: b.indices.length },
      ],
    };
    const layer = new TextDecoder().decode(readEntry(writeUsdz({ ...scene, nodes: [combined] })).data);
    expect(layer).toContain('rel material:binding = </Model/Materials/M0>');
    expect(layer).toContain('rel material:binding = </Model/Materials/M1>');
    const indices = [...layer.matchAll(/int\[\] faceVertexIndices = \[([\s\S]*?)\]/g)].map(m => (m[1] ?? "").trim().split(/\s*,\s*/).map(Number));
    expect(indices.map(g => g.length)).toEqual([a.indices.length, b.indices.length]);
    expect(indices[0]).toEqual(Array.from(a.indices));
    expect(indices[1]).toEqual(Array.from(b.indices));
  });
});

it("uses valid aligned ZIP extra fields even when 1–3 bytes would suffice, and preserves ordinary ZIP behavior", () => {
  const files = [{ name: "a".repeat(31), data: Uint8Array.of(1, 2, 3) }, { name: "b".repeat(32), data: Uint8Array.of(4, 5) }];
  const aligned = storedZip(files, { dataAlignment: 64 });
  const first = readEntry(aligned), second = readEntry(aligned, first.end);
  expect(first.at % 64).toBe(0);
  expect(second.at % 64).toBe(0);
  expect(first.at).toBe(128); // 61-byte header -> 67-byte valid extra field
  expect(second.data).toEqual(files[1]?.data);
  expect(readEntry(storedZip(files)).at).toBe(61);
});
