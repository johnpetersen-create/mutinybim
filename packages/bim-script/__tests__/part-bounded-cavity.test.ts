/** @jest-environment node */
import { MeshCache, type TriangleMesh } from "@permitzip/bim-geometry";
import {
  builtinPartType, canonicalJson, partBodyMeshes, readModelSnapshot, setPartMeshProvider, validateModel,
  type PartTypeDefinition,
} from "@permitzip/bim-kernel";
import { measure, measureIn, type Measure } from "@permitzip/bim-units";
import { nodeManifoldEngine } from "../../bim-geometry/testing/node-manifold";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { parts, units } from "../src";

const { mm } = units;

beforeAll(async () => {
  setPartMeshProvider(new MeshCache(await nodeManifoldEngine()));
});
afterAll(() => setPartMeshProvider(null));

function vessel(shape: "closed" | "wide" | "open" | "solid" | "island" | "shallow" = "closed") {
  const tank = parts.part("Synthetic storage vessel", { category: "pipe_accessory", type: shape });
  const wide = shape === "wide";
  tank.extrude(parts.rect(mm(wide ? 1200 : 700), mm(wide ? 900 : 700)), {
    id: "outer", on: "plan", from: mm(0), to: mm(wide ? 800 : 600),
  });
  if (shape !== "solid") {
    // Keep even the open cut 400 mm tall. Its top coincides with the exterior.
    const bottom = shape === "open" ? 200 : 100;
    tank.cut(parts.rect(mm(500), mm(500)), {
      id: "cavity", on: "plan", from: mm(bottom), to: mm(bottom + (shape === "shallow" ? 300 : 400)),
    });
  }
  if (shape === "island") {
    tank.extrude(parts.rect(mm(100), mm(100)), { id: "insert", on: "plan", from: mm(200), to: mm(300) });
  }
  return tank.build();
}

// This proof accepts exactly two nested axis-aligned boxes, each with two
// triangles per face. Inspect every triangle of the evaluated solid. In each
// axis the four planes must be outer min, inner min, inner max, outer max.
function cavity({ positions, indices }: TriangleMesh) {
  if (indices.length !== 24 * 3) return null;
  const axes = [0, 1, 2];
  const planes = axes.map(axis => {
    const values = new Set<number>();
    for (const vertex of indices) values.add(positions[3 * vertex + axis]!);
    return [...values].sort((a, b) => a - b);
  });
  if (planes.some(p => p.length !== 4 || !p.every(Number.isFinite))) return null;

  // On each face, the two oriented triangles must traverse the same diagonal
  // in opposite directions. That covers the full rectangle exactly once.
  const diagonals = new Map<string, readonly [string, string]>();
  const complete = new Set<string>();
  let volumeMm3 = 0;
  for (let i = 0; i < indices.length; i += 3) {
    const vertices = indices.subarray(i, i + 3);
    const at = (corner: number, axis: number) => positions[3 * vertices[corner]! + axis]!;
    const axis = axes.find(k => at(0, k) === at(1, k) && at(1, k) === at(2, k));
    if (axis === undefined) return null;
    const plane = planes[axis]!.indexOf(at(0, axis));
    const inside = plane === 1 || plane === 2;
    const u = (axis + 1) % 3, v = (axis + 2) % 3;
    const isCorner = (k: number, value: number) => {
      const p = planes[k]!.indexOf(value);
      return inside ? p === 1 || p === 2 : p === 0 || p === 3;
    };
    if (!axes.every(j => isCorner(u, at(j, u)) && isCorner(v, at(j, v)))) return null;
    const area2 = (at(1, u) - at(0, u)) * (at(2, v) - at(0, v))
      - (at(1, v) - at(0, v)) * (at(2, u) - at(0, u));
    // The exterior normals point out and the cavity normals point in.
    if (Math.sign(area2) !== (plane === 0 || plane === 2 ? -1 : 1)) return null;

    const j = axes.find(k => at(k, u) !== at((k + 1) % 3, u) && at(k, v) !== at((k + 1) % 3, v));
    if (j === undefined) return null;
    const point = (k: number) => [at(k, u), at(k, v)].join(",");
    const a = point(j), b = point((j + 1) % 3);
    const face = axis + ":" + plane;
    if (complete.has(face)) return null;
    const first = diagonals.get(face);
    if (!first) diagonals.set(face, [a, b]);
    else if (first[0] === b && first[1] === a) complete.add(face);
    else return null;

    // Signed horizontal face area times height. The inward top contributes
    // positively and the inward bottom subtracts the part below the cavity.
    if (inside && axis === 2) volumeMm3 -= at(0, axis) * area2 / 2;
  }
  if (complete.size !== 12) return null;
  return { volumeMm3, bounds: planes.map(p => p.slice(1, 3)) };
}

function assess(def: PartTypeDefinition, fill: Measure) {
  const declaredL = measureIn(fill, "L");
  const source = { family: def.familyName, type: def.typeName, declaredL };
  const bodies = def.model ? partBodyMeshes(def, {}, "fine") : [];
  const body = bodies.length === 1 ? bodies[0] : undefined;
  const inner = body && cavity(body.mesh);
  if (!body || !inner) {
    return { status: "Not assessed", receipt: { ...source, reason: "No single closed rectangular cavity verified" } };
  }
  const boundL = inner.volumeMm3 / 1_000_000; // 1 L = (100 mm)³
  const receipt = { ...source, bodyId: body.id, method: "inward box faces", boundsMm: inner.bounds, boundL };
  return declaredL > boundL
    ? { status: "Exceeds bound", exceedsByL: declaredL - boundL, receipt }
    : { status: "Within bound", receipt };
}

// Independent calculation: 500 × 500 × 400 = 100,000,000 mm³ = 100 L.
// The declared fill is separate from the geometry. No operating capacity is inferred.
test("the closed cut bounds 90 L and 100 L, while 120 L exceeds it by 20 L", () => {
  const def = vessel();
  for (const litres of [90, 100, 120]) {
    const result = assess(def, measure("volume", litres, "L"));
    expect(result.receipt).toEqual({
      family: "Synthetic storage vessel", type: "closed", bodyId: "ground", method: "inward box faces",
      boundsMm: [[-250, 250], [-250, 250], [100, 500]], boundL: 100, declaredL: litres,
    });
    expect(result.status).toBe(litres === 120 ? "Exceeds bound" : "Within bound");
    if (litres === 120) expect(result).toMatchObject({ exceedsByL: 20 });
  }
});

test("reducing only the cut depth to 300 mm drops the bound to 75 L", () => {
  expect(assess(vessel("shallow"), measure("volume", 90, "L"))).toMatchObject({
    status: "Exceeds bound", exceedsByL: 15, receipt: { boundL: 75 },
  });
});

test("changing the exterior from 294 L to 864 L leaves the same cavity after reopening", async () => {
  const m = twoLevels("synthetic-storage");
  for (const shape of ["closed", "wide"] as const) {
    m.ok({
      type: "place_part", partId: shape, typeId: shape + "-type", partType: vessel(shape),
      levelId: "L1", position: { x: shape === "closed" ? 0 : 3000, y: 0 },
    });
  }
  const saved = canonicalJson(m.head);
  const reopened = readModelSnapshot(saved, "synthetic storage");
  expect(validateModel(reopened)).toEqual([]);
  for (const model of [m.head, reopened]) {
    // Re-evaluate the solid from the stored definition without reusing a cached mesh.
    setPartMeshProvider(new MeshCache(await nodeManifoldEngine()));
    for (const shape of ["closed", "wide"] as const) {
      const type = model.elements[shape + "-type"];
      if (type?.kind !== "part_type") throw new Error("Missing " + shape + " vessel type");
      const [body] = partBodyMeshes(type.definition);
      expect(body?.mesh.bounds.min).toEqual(shape === "closed" ? [-350, -350, 0] : [-600, -450, 0]);
      expect(body?.mesh.bounds.max).toEqual(shape === "closed" ? [350, 350, 600] : [600, 450, 800]);
      expect(assess(type.definition, measure("volume", 120, "L"))).toMatchObject({
        status: "Exceeds bound", exceedsByL: 20, receipt: { type: shape, boundL: 100 },
      });
    }
  }
});

test.each(["open", "solid", "island"] as const)("%s geometry cannot establish this bound", shape => {
  expect(assess(vessel(shape), measure("volume", 90, "L")).status).toBe("Not assessed");
});

test("the same bounds and triangle count do not prove closure or winding", () => {
  const [body] = partBodyMeshes(vessel());
  if (!body) throw new Error("Expected a modeled vessel");
  const { mesh } = body;
  const reversed = mesh.indices.slice();
  [reversed[0], reversed[1]] = [reversed[1]!, reversed[0]!];
  expect(cavity({ ...mesh, indices: reversed })).toBeNull();
  // Cover one triangle twice and leave another missing.
  const duplicate = mesh.indices.slice();
  duplicate.copyWithin(0, 3, 6);
  expect(cavity({ ...mesh, indices: duplicate })).toBeNull();
});

test("the catalog buffer tank declares gallons but supplies only exterior primitives", () => {
  const def = builtinPartType("builtin:plumbing-buffer-tank@1")?.definition;
  if (!def || typeof def.typeValues.capacity_gal !== "number") throw new Error("Expected the buffer tank's storage volume");
  expect(def.model).toBeUndefined();
  expect(def.geometry.length).toBeGreaterThan(0);
  expect(assess(def, measure("volume", def.typeValues.capacity_gal, "gal")).status).toBe("Not assessed");
});
