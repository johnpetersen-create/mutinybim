// SPDX-License-Identifier: Apache-2.0
import { MeshCache, type RiggedBody } from "@permitzip/bim-geometry";
import { nodeManifoldEngine } from "../../bim-geometry/testing/node-manifold";
import {
  DEFAULT_SETTINGS, asElementId, asRevision, executeCommand, meshFileBodies, meshFileDigestsIn, meshFileDigestsOf, meshFileId, meshFileInfoOf, meshFileRecord, paintPart, partPictures, partWithoutPictures, partBodyMaterials, partBodyMeshes, partDrawnSkins, partFinishes, partTypeDefinitionSchema,
  partTypeProtocolFeatures, readSkinFile, setPartMeshProvider, skinFileInfoOf, skinPicture, skinPictureDigests, withModelInForce, writeSkinFile, type BimElement, type ModelState, type PartInstance, type PartTypeDefinition, type PartTypeElement, type SkinFile,
} from "../src";
import { travelObstacles, unloadedMeshBoundsMm } from "../src/part-model/travel-obstacles";
import { hasOutsideFile, playPartType } from "../src/play/part-type";

/** A PNG's first bytes: enough to say it is one, 2 by 2. */
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 2, 0, 0, 0, 2]);
const SOURCE = { title: "Reed", author: "The tests", license: "CC0-1.0" };

/** A square tube 1 m tall of `rows` rings, following three bones up it: root at the ground, knee half way up, tip near the top. */
function tube(rows = 21, change: Partial<RiggedBody> = {}): RiggedBody {
  const positions: number[] = [], normals: number[] = [], uvs: number[] = [], boneIndex: number[] = [], boneWeight: number[] = [], indices: number[] = [];
  for (let r = 0; r < rows; r++) for (let j = 0; j <= 4; j++) {
    const [turn, up] = [(j % 4) * (Math.PI / 2), r / (rows - 1)];
    positions.push(Math.cos(turn) * 50, Math.sin(turn) * 50, up * 1000);
    normals.push(Math.cos(turn), Math.sin(turn), 0);
    uvs.push(j / 4, up);
    const above = up < 0.4 ? 0 : up > 0.6 ? 1 : (up - 0.4) / 0.2;
    boneIndex.push(up > 0.9 ? 2 : 1, 0, 0, 0);
    boneWeight.push(above, 1 - above, 0, 0);
    if (r > 0 && j > 0) indices.push((r - 1) * 5 + j - 1, (r - 1) * 5 + j, r * 5 + j, (r - 1) * 5 + j - 1, r * 5 + j, r * 5 + j - 1);
  }
  return {
    bones: [{ name: "Root", parent: -1, at: [0, 0, 0] }, { name: "Knee", parent: 0, at: [0, 0, 500] }, { name: "Tip", parent: 1, at: [0, 0, 900] }],
    positions: Float32Array.from(positions), normals: Float32Array.from(normals), uvs: Float32Array.from(uvs), boneIndex: Uint16Array.from(boneIndex), boneWeight: Float32Array.from(boneWeight), indices: Uint32Array.from(indices),
    pieces: [{ material: 0, from: 0, count: indices.length }], materials: [{ name: "Reed", color: "#336633", metalness: 0, roughness: 0.7, bothSides: false, picture: 0 }], pictures: [{ type: "image/png", bytes: PNG }], moves: [], notes: [], ...change,
  };
}
const made = (rig = tube()): SkinFile => {
  const file = writeSkinFile(rig, SOURCE);
  if (typeof file === "string") throw new Error(file);
  return file;
};

const bend = { kind: "revolute", id: "bend", name: "Bend", parent: "ground", child: "top", axis: { at: { x: 0, y: 0, z: 500 }, along: "y" }, value: { formula: "bend" } };
const reed = (file: SkinFile, surface: object = {}): PartTypeDefinition => partTypeDefinitionSchema.parse({
  familyName: "Reed", typeName: "1 m", category: "generic", typeParams: [], typeValues: {}, connectors: [], geometry: [], symbol: [], tagFields: ["mark"], source: { kind: "script" },
  instanceParams: [{ name: "bend", label: "Bend", kind: "angle", default: 0, min: 0, max: 90 }],
  model: {
    schema: 3, id: "reed", planDisplay: "model", referencePlanes: [], sketches: [], profiles: [], symbols: [], types: [], closures: [],
    features: [{ kind: "skin", id: "skin", name: "Reed", operation: "join", patches: [], surface: { fileId: meshFileId(file.info.digest), contentHash: file.info.digest, bones: ["ground", "top", "top"], materials: ["#445544"], ...surface } }],
    bodies: [{ id: "top", name: "Top", features: [] }], joints: [bend],
  },
});
const at = <T,>(work: () => T, model = "m-1"): T => withModelInForce(model, work);
afterEach(() => meshFileBodies.clear());

describe("the file of a surface that bends", () => {
  it("reads back as it was written, with what the model keeps about it", () => {
    const file = made();
    const back = readSkinFile(file.info.digest, file.bytes);
    expect(back).toEqual(file);
    expect(file.info).toMatchObject({ format: "mbskin", vertices: 105, triangles: 160, bones: [{ name: "Root", parent: -1 }, { name: "Knee", parent: 0, at: [0, 0, 500] }, { name: "Tip" }], source: SOURCE, pictures: [{ type: "image/png", width: 2, height: 2 }] });
    const record = meshFileRecord(file.info);
    expect(skinFileInfoOf(record)).toEqual(file.info);
    // It is no solid, so nothing measures or exports it as one.
    expect(meshFileInfoOf(record)).toBeNull();
    expect(meshFileDigestsOf({ [record.id]: record })).toEqual([file.info.digest]);
  });

  it("says what to do about pictures too large to keep", () => {
    const big = new Uint8Array(16_000_000);
    big.set(PNG);
    expect(writeSkinFile(tube(21, { pictures: [{ type: "image/png", bytes: big }] }), SOURCE)).toMatch(/comes to 17 MB with its pictures; at most 15. Save its pictures as JPEG/);
  });

  it.each([
    ["cut short", (b: Uint8Array) => b.subarray(0, b.length - 1), /length doesn't match/],
    ["with more points than it may have", (b: Uint8Array) => { new DataView(b.buffer).setUint32(8, 2_000_000, true); return b; }, /at most 120000/],
    ["with a triangle to nowhere", (b: Uint8Array) => { new DataView(b.buffer).setUint32(b.length - PNG.length - 4, 999, true); return b; }, /names a point that isn't in it/],
    ["that says nothing of itself", (b: Uint8Array) => { b[20] = 0; return b; }, /can't be read/],
    ["whose picture isn't one", (b: Uint8Array) => { b[b.length - PNG.length] = 0; return b; }, /picture 1 can't be used/],
  ])("refuses one %s", (_, spoil, why) => {
    const { info, bytes } = made();
    expect(readSkinFile(info.digest, spoil(Uint8Array.from(bytes)))).toMatch(why);
  });

  it.each([
    ["a bone that hangs from a later one", { bones: [{ name: "Root", parent: 0, at: [0, 0, 0] as const }] }, /listed after it|doesn't have/],
    ["a point that follows nothing", { boneWeight: new Float32Array(420) }, /follows no bone/],
    ["a point that isn't a number", { positions: new Float32Array(315).fill(NaN) }, /isn't a number/],
  ])("isn't written with %s", (_, change, why) => {
    expect(writeSkinFile(tube(21, change as Partial<RiggedBody>), SOURCE)).toMatch(why);
  });
});

describe("a skin that takes its surface from a file", () => {
  beforeAll(async () => setPartMeshProvider(new MeshCache(await nodeManifoldEngine())));
  afterAll(() => setPartMeshProvider(null));

  it("is drawn from the file, and bends with the bodies its bones go with", () => {
    const file = made();
    const type = reed(file);
    expect(meshFileBodies.add("m-1", file.info.digest, file.bytes)).toBeNull();
    const [skin] = at(() => partDrawnSkins(type));
    expect(skin?.bodies).toEqual(["ground", "top"]);
    expect(skin?.surface.parts.map((p) => [p.material, p.indices.length])).toEqual([["#445544", 480]]);
    // One width of the picture goes round the tube once: four sides of 70.7 mm, 1 m tall.
    expect((skin?.surface.uvs[1 * 2] ?? 0) * 1500).toBeCloseTo(0.25 * Math.sqrt(282.8 * 1000), -1);
    const bent = at(() => partBodyMeshes(type, { bend: 90 })).find((b) => b.id === "skin");
    expect(bent?.mesh.bounds.max[0]).toBeCloseTo(500, 0);
    expect(bent?.mesh.bounds.max[2]).toBeLessThan(560);
  });

  it("isn't drawn as anything else before its file is here, or for a model that doesn't have it", () => {
    const file = made();
    const type = reed(file);
    expect(() => at(() => partDrawnSkins(type))).toThrow(/isn't loaded here/);
    meshFileBodies.add("m-1", file.info.digest, file.bytes);
    expect(at(() => partDrawnSkins(type))).toHaveLength(1);
    expect(() => at(() => partDrawnSkins(type), "m-2")).toThrow(/isn't loaded here/);
    expect(meshFileBodies.file("m-1", file.info.digest)).toEqual(file.bytes);
    expect(meshFileBodies.file("m-2", file.info.digest)).toBeNull();
  });

  it("says where it is before its file is here, so a check only leaves out what is near it", () => {
    const file = made();
    const type = { id: "reed-type", kind: "part_type", definition: reed(file) } as unknown as PartTypeElement;
    const part = { id: "reed-1", kind: "part", typeId: type.id, levelId: "l", position: { x: 5000, y: 0 }, rotationDeg: 0, offsetMm: 0, values: {} } as unknown as PartInstance;
    const level = { id: "l", kind: "level", name: "L", elevationMm: 3000 } as unknown as BimElement;
    const span = (values: PartInstance["values"], kept: readonly BimElement[] = [meshFileRecord(file.info)]) =>
      unloadedMeshBoundsMm({ modelId: "m-1", revision: asRevision(1), settings: DEFAULT_SETTINGS, elements: Object.fromEntries([type, level, ...kept].map((el) => [el.id, el])), connections: [] }, { ...part, values });
    const straight = span({});
    expect(straight?.min.z).toBeCloseTo(3000, 0);
    expect(straight?.max.z).toBeCloseTo(4000, 0);
    expect(straight?.max.x).toBeLessThan(5200);
    // Bent over, it reaches out as far as it was tall above the bend.
    expect(span({ bend: 90 })?.max.x).toBeGreaterThan(5450);
    expect(span({}, [])).toBeNull();
    const { info } = file, solid = { ...meshFileRecord(info), mesh: { ...info, format: "mbmesh" } } as unknown as BimElement;
    expect(span({}, [solid])).toBeNull();
  });

  it("is in the way where its record says it reaches before its file is here, as it is bent", () => {
    const file = made();
    const type = { id: "reed-type", kind: "part_type", definition: reed(file) } as unknown as PartTypeElement;
    const part = { id: "reed-1", kind: "part", typeId: type.id, levelId: "l", position: { x: 0, y: 0 }, rotationDeg: 0, offsetMm: 0, values: {} } as unknown as PartInstance;
    const level = { id: "l", kind: "level", name: "L", elevationMm: 0 } as unknown as BimElement;
    const met = (x: number, values: PartInstance["values"], kept: readonly BimElement[] = [meshFileRecord(file.info)]) => {
      const elements = Object.fromEntries([type, { ...part, values }, level, ...kept].map((el) => [el.id, el]));
      const model: ModelState = { modelId: "m-1", revision: asRevision(1), settings: DEFAULT_SETTINGS, elements, connections: [] };
      return travelObstacles(model, { ...part, id: asElementId("mover") }, { min: [x, -50, 400], max: [x + 50, 50, 600] });
    };
    expect(met(0, {})).toEqual([{ id: "reed-1" }]);
    expect(met(300, {})).toEqual([]);
    expect(met(300, { bend: 90 })).toEqual([{ id: "reed-1" }]);
    expect(met(9000, { bend: 90 })).toEqual([]);
    // With no record to say how big it is, it could be anywhere.
    expect(met(9000, {}, [])).toEqual([{ id: "reed-1" }]);
  });

  it("has fewer points from further off, with no gap where its picture's edges meet", () => {
    const file = made(tube(1201));
    meshFileBodies.add("m-1", file.info.digest, file.bytes);
    const [fine, medium, coarse] = (["fine", "medium", "coarse"] as const).map((detail) => at(() => partDrawnSkins(reed(file), {}, detail))[0]?.surface);
    const points = [fine, medium, coarse].map((s) => (s?.positions.length ?? 0) / 3);
    expect(points[1]).toBeLessThan((points[0] ?? 0) / 2);
    expect(points[2]).toBeLessThan(points[1] ?? 0);
    // Every edge of the tube but those at its two open ends is between two triangles, by where its points stand.
    const s = coarse;
    const edges = new Map<string, number>();
    const spot = (v: number) => [0, 1, 2].map((k) => s?.positions[v * 3 + k]).join();
    for (const { indices } of s?.parts ?? []) for (let i = 0; i < indices.length; i += 3) for (let k = 0; k < 3; k++) {
      const key = [spot(indices[i + k] ?? 0), spot(indices[i + ((k + 1) % 3)] ?? 0)].sort().join("|");
      edges.set(key, (edges.get(key) ?? 0) + 1);
    }
    expect([...edges.values()].filter((n) => n % 2 === 1).length).toBeLessThanOrEqual(8);
  });

  it("keeps the shape of one with few triangles, whose edges are long", () => {
    const file = made(tube(401));
    meshFileBodies.add("m-1", file.info.digest, file.bytes);
    const [fine, medium, coarse] = (["fine", "medium", "coarse"] as const).map((detail) => at(() => partDrawnSkins(reed(file), {}, detail))[0]?.surface.positions ?? new Float32Array());
    // The farthest any point of the file is from one still drawn. It is a metre long.
    const farthest = (level: Float32Array | undefined) => {
      let most = 0;
      for (let v = 0; v < (fine?.length ?? 0); v += 3) {
        let near = Infinity;
        for (let i = 0; i < (level?.length ?? 0); i += 3) near = Math.min(near, Math.hypot((level?.[i] ?? 0) - (fine?.[v] ?? 0), (level?.[i + 1] ?? 0) - (fine?.[v + 1] ?? 0), (level?.[i + 2] ?? 0) - (fine?.[v + 2] ?? 0)));
        most = Math.max(most, near);
      }
      return most;
    };
    expect(farthest(medium)).toBeLessThan(7);
    expect(farthest(coarse)).toBeLessThan(20);
  });

  it("draws both sides of a material that has two", () => {
    const thin = tube();
    const file = made({ ...thin, materials: thin.materials.map((m) => ({ ...m, bothSides: true })) });
    meshFileBodies.add("m-1", file.info.digest, file.bytes);
    const surface = at(() => partDrawnSkins(reed(file)))[0]?.surface;
    expect(surface?.parts[0]?.indices.length).toBe(960);
    expect(surface?.normals[105 * 3]).toBeCloseTo(-(surface?.normals[0] ?? 0));
  });

  it("brings its pictures, by the id a paint names them by", () => {
    const file = made();
    meshFileBodies.add("m-1", file.info.digest, file.bytes);
    const ref = skinPicture(file.info, 0);
    expect(meshFileBodies.picture("m-1", ref?.fileId ?? "")).toEqual(PNG);
    for (const [model, id] of [["m-2", ref?.fileId ?? ""], ["m-1", `${file.info.digest}#9`], ["m-1", "a-project-file"]] as const) expect(meshFileBodies.picture(model, id)).toBeNull();
  });

  it.each([
    [{ bones: ["ground", "top"] }, /2 bones go with; its file has 3/],
    [{ bones: ["ground", "top", "nobody"] }, /follows nobody/],
    [{ materials: ["#445544", "#000000"] }, /2 materials for its surface; its file has 1/],
  ])("says what is wrong with %j", (surface, why) => {
    const file = made();
    meshFileBodies.add("m-1", file.info.digest, file.bytes);
    expect(() => at(() => partDrawnSkins(reed(file, surface)))).toThrow(why);
  });

  it("wears its materials like any other surface", () => {
    const type = reed(made());
    expect(partBodyMaterials(type)).toEqual(["#445544"]);
    expect(partFinishes(type)).toEqual(["#445544"]);
    const painted = paintPart(type, { id: "part.gold", name: "Gold", color: "#ffcc00" }, { replaces: "#445544" });
    expect(painted && partBodyMaterials(painted)).toEqual(["part.gold"]);
  });

  it("needs a peer that reads it, and only a server may bring its record", () => {
    const file = made();
    expect(partTypeProtocolFeatures(reed(file))).toEqual(expect.arrayContaining(["geometry:part_skin_1", "geometry:part_skin_2"]));
    const model: ModelState = { modelId: "m-1", revision: asRevision(1), settings: DEFAULT_SETTINGS, elements: {}, connections: [] };
    const record = meshFileRecord(file.info);
    const command = { type: "import_elements", sourceId: "reed", label: "Bring in Reed", chunk: 1, of: 1 } as const;
    expect(executeCommand(model, command)).toMatchObject({ ok: false, error: { code: "forbidden" } });
    const landed = executeCommand(model, command, { importLanding: { records: [record] } });
    expect(landed.ok && skinFileInfoOf(landed.model.elements[record.id])).toEqual(file.info);
  });

  it("reads the same while a page goes on drawing, its pictures' digests worked out beside it", async () => {
    const file = made();
    expect(await skinPictureDigests(file.bytes)).toEqual(file.info.pictures.map((p) => p.digest));
    expect(await skinPictureDigests(file.bytes.slice(0, 40))).toBeNull();
    expect(await meshFileBodies.addInSlices("m-1", file.info.digest, file.bytes, { turn: async () => undefined, wanted: () => true })).toBeNull();
    expect(meshFileBodies.skin("m-1", file.info.digest)).toEqual(file);
  });

  it("goes to a guest when the model's own record names its file, and is counted as left out when none does", () => {
    const file = made();
    expect(meshFileDigestsIn(reed(file))).toEqual([file.info.digest]);
    expect(hasOutsideFile(reed(file), (digest) => digest === file.info.digest)).toBe(false);
    expect(hasOutsideFile(reed(file), () => false)).toBe(true);
    const sent = JSON.stringify(playPartType(reed(file), new Set()).definition);
    expect(sent).toContain(file.info.digest);
    expect(sent).not.toContain(meshFileId(file.info.digest));
  });

  it("brings its own pictures wherever the part type goes, and leaves the project's behind", () => {
    const file = made();
    const [own, others] = [skinPicture(file.info, 0), { fileId: "file-1", contentHash: `sha384:${"0".repeat(96)}` }];
    const paint = (picture: object | null) => ({ id: "part.reed", name: "Reed", category: "generic", color: "#445544", roughness: 0.7, metalness: 0, textures: { fit: "wrap", paint: { color: { width: 64, height: 64, marks: [{ kind: "picture", x: 0, y: 0, width: 64, height: 64, picture }] } } } });
    const def = partTypeDefinitionSchema.parse({ ...reed(file), materials: [paint(own), { ...paint(others), id: "part.sign" }] });
    const kept = partWithoutPictures(def);
    expect(kept.pictures).toBe(1);
    expect(partPictures(kept.definition)).toEqual([]);
    expect(partPictures(def)).toEqual([others]);
    for (const { materials } of [kept.definition, playPartType(def, new Set()).definition]) {
      expect(JSON.stringify(materials?.[0])).toContain(own?.fileId);
      expect(JSON.stringify(materials?.[1])).not.toContain("file-1");
    }
  });

  it("keeps which of its pictures are bumps, shine and an outline, and refuses one it doesn't have", () => {
    const [cloth] = tube().materials;
    if (!cloth) throw new Error("no material");
    const file = made(tube(21, { materials: [{ ...cloth, normal: 0, normalScale: 0.5, shine: 0, cutout: 0.4 }] }));
    expect(file.info.materials[0]).toMatchObject({ picture: 0, normal: 0, normalScale: 0.5, shine: 0, cutout: 0.4 });
    expect(writeSkinFile(tube(21, { materials: [{ ...cloth, shine: 3 }] }), SOURCE)).toMatch(/picture it doesn't have/);
  });
});

describe("materials with pictures from another program", () => {
  const sheet = (side: number) => ({ width: side, height: side, marks: [{ kind: "rect" as const, x: 0, y: 0, width: side, height: side, fill: "#808080" }] });
  const withMaterials = (materials: readonly object[]) => partTypeDefinitionSchema.safeParse({ ...reed(made()), materials });
  const seat = { id: "part.seat", name: "Seat", color: "#ffffff" };

  it("need a peer that reads them", () => {
    const needs = (textures: object) => { const read = withMaterials([{ ...seat, textures }]); if (!read.success) throw read.error; return partTypeProtocolFeatures(read.data).includes("materials:paint_2"); };
    expect(needs({ paint: { color: sheet(8), roughness: sheet(8) }, fit: "once" })).toBe(false);
    for (const textures of [{ paint: { normal: sheet(8) } }, { paint: { shine: sheet(8) } }, { paint: { color: sheet(8) }, cutout: 0.5 }, { paint: { color: sheet(8) }, fit: "wrap" }]) expect(needs(textures)).toBe(true);
  });

  it.each([
    ["two ways of saying how it is raised", { paint: { relief: sheet(8), normal: sheet(8) } }, /relief or normal/],
    ["two ways of saying how it shines", { paint: { roughness: sheet(8), shine: sheet(8) } }, /roughness or shine/],
    ["an outline with nothing to cut by", { paint: { normal: sheet(8) }, cutout: 0.5 }, /paint.color/],
  ])("refuse %s", (_, textures, why) => {
    const read = withMaterials([{ ...seat, textures }]);
    expect(read.success ? "" : read.error.message).toMatch(why);
  });

  it("count a painting several of them show once, as it is drawn", () => {
    const shared = Array.from({ length: 6 }, (_, i) => ({ ...seat, id: `part.seat_${i}`, textures: { paint: { color: sheet(2048), normal: sheet(2048), shine: sheet(2048) }, fit: "wrap" } }));
    expect(withMaterials(shared).success).toBe(true);
    expect(withMaterials(shared.map((m, i) => ({ ...m, color: `#00000${i}` }))).success).toBe(false);
  });
});
