/** Which mesh files a guest may ask for, what is said to be left out, and reading a file without holding up a page. */
import { MeshFileBodies, asElementId, asRevision, meshFileId, meshFileOf, meshFilePartModel, meshFileRecord, playCopy, updatePlayCopy, type BimElement, type ModelState, type PartTypeDefinition } from "../src/index";

const solid = (size: number) => meshFileOf({ positions: Float64Array.from([0, 0, 0, size, 0, 0, 0, size, 0, 0, 0, size]), indices: Uint32Array.from([0, 2, 1, 0, 1, 3, 1, 2, 3, 0, 3, 2]) });
const boulder = solid(900), planter = solid(700);

const typeOf = (id: string, file: typeof boulder, more: Partial<PartTypeDefinition> = {}) => ({
  id, kind: "part_type", version: 1, authoredRev: {},
  definition: { familyName: id, typeName: id, category: "generic", typeParams: [], typeValues: {}, instanceParams: [], connectors: [], geometry: [], symbol: [], tagFields: [], source: { kind: "builtin", libraryVersion: "1" }, model: meshFilePartModel(file.info), ...more },
}) as unknown as BimElement;
const partOf = (id: string, typeId: string) => ({ id, kind: "part", version: 1, authoredRev: {}, typeId, position: { x: 0, y: 0 }, elevationMm: 0, rotationDeg: 0, values: {}, partition: { level: "Level 1", zone: "Z1", discipline: "general" } }) as unknown as BimElement;
const level = { id: "level-1", kind: "level", version: 1, authoredRev: {}, name: "Level 1", elevationMm: 0 } as unknown as BimElement;
const model = (revision: number, ...elements: BimElement[]): ModelState => ({
  modelId: "m", revision: asRevision(revision), elements: Object.fromEntries([level, ...elements].map((el) => [el.id, el])), connections: [],
  settings: { minStraightMm: 0, tapEndClearanceMm: 0, minTapSpacingMm: 0, connectorToleranceMm: 1 } as unknown as ModelState["settings"],
});
const [B, P] = [boulder.info.digest, planter.info.digest];

test("a guest's copy names the mesh files its own part types use, never one only the model names, and says nothing is missing", () => {
  const copy = playCopy(model(1, meshFileRecord(boulder.info), meshFileRecord(planter.info), typeOf("rock", boulder), partOf("rock-1", "rock"), typeOf("pot", planter)));
  // The pot's type is in the project and stands nowhere.
  expect([...copy.meshFiles]).toEqual([B]);
  expect(copy.leftOut.fileParts).toBe(0);
  expect(Object.keys(copy.model.elements)).not.toContain(meshFileId(B));
});

test("a part still counts as left out when no record of the model names its file, or part of it is another file", () => {
  expect(playCopy(model(1, typeOf("rock", boulder), partOf("rock-1", "rock"))).leftOut.fileParts).toBe(1);
  const asset = { visualAsset: { format: "glb", uri: "/api/files/rock.glb" } } as Partial<PartTypeDefinition>;
  expect(playCopy(model(1, meshFileRecord(boulder.info), typeOf("rock", boulder, asset), partOf("rock-1", "rock"))).leftOut.fileParts).toBe(1);
});

test("edits keep that list: the last part of a type takes its file away, unless another type uses it too", () => {
  const records = [meshFileRecord(boulder.info), meshFileRecord(planter.info)], types = [typeOf("rock", boulder), typeOf("twin", boulder), typeOf("pot", planter)];
  let copy = playCopy(model(1, ...records, ...types, partOf("a", "rock"), partOf("b", "twin")));
  const edit = (revision: number, changed: string, ...parts: BimElement[]) => {
    const next = updatePlayCopy(copy, model(revision, ...records, ...types, ...parts), [changed]);
    if (!next) throw new Error("not followed");
    copy = next.copy;
    return [...copy.meshFiles].sort();
  };
  expect(edit(2, "a", partOf("b", "twin"))).toEqual([B]);
  expect(edit(3, "c", partOf("b", "twin"), partOf("c", "pot"))).toEqual([B, P].sort());
  expect(edit(4, "b", partOf("c", "pot"))).toEqual([P]);
  // The record goes, and what is said to be left out follows, though nothing in the guests' building changed.
  const gone = updatePlayCopy(copy, model(5, records[0]!, ...types, partOf("c", "pot")), [meshFileId(P)]);
  expect(gone).toMatchObject({ change: { put: [], removed: [] }, copy: { leftOut: { fileParts: 1 } } });
  expect(asElementId("c") in gone!.copy.model.elements).toBe(true);
});

/** A closed box whose six sides are grids of n by n squares: 12n² triangles. */
function gridBox(n: number) {
  const at = new Map<string, number>(), positions: number[] = [], indices: number[] = [];
  const corner = (p: readonly number[]) => {
    const key = p.join();
    const known = at.get(key);
    if (known !== undefined) return known;
    at.set(key, positions.length / 3);
    positions.push(...p.map((v) => v * 10));
    return positions.length / 3 - 1;
  };
  for (const axis of [0, 1, 2]) for (const side of [0, n]) for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    const p = (u: number, v: number) => { const out = [0, 0, 0]; out[axis] = side; out[(axis + 1) % 3] = u; out[(axis + 2) % 3] = v; return corner(out); };
    const [a, b, c, d] = [p(i, j), p(i + 1, j), p(i + 1, j + 1), p(i, j + 1)];
    indices.push(...(side ? [a, b, c, a, c, d] : [a, c, b, a, d, c]));
  }
  return meshFileOf({ positions: Float64Array.from(positions), indices: Uint32Array.from(indices) });
}

test("a big file read in slices gives the page its turn many times, and is the same as one read at once", async () => {
  const file = gridBox(60);
  const [whole, sliced] = [new MeshFileBodies(), new MeshFileBodies()];
  expect(whole.add("m", file.info.digest, file.bytes)).toBeNull();
  let turns = 0;
  expect(await sliced.addInSlices("m", file.info.digest, file.bytes, { sliceMs: 0, wanted: () => true, turn: async () => { turns += 1; } })).toBeNull();
  expect(turns).toBeGreaterThan(40);
  expect(sliced.mesh("m", file.info.digest)).toEqual(whole.mesh("m", file.info.digest));
  expect(sliced.mesh("other", file.info.digest)).toBeNull();
  whole.clear();
  sliced.clear();
});

test("read in slices, a wrong or damaged file is refused as ever, and a page that left keeps nothing", async () => {
  const bodies = new MeshFileBodies();
  const options = { sliceMs: 0, wanted: () => true, turn: async () => undefined };
  expect(await bodies.addInSlices("m", B, planter.bytes, options)).toMatch(/doesn't match its digest/);
  let asked = 0;
  expect(await bodies.addInSlices("m", B, boulder.bytes, { ...options, wanted: () => ++asked < 3 })).toMatch(/nobody has this model open/);
  expect(bodies.counts).toEqual({ files: 0, models: 0 });
});
