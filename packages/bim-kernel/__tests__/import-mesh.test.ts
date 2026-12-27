import { solidCylinder, type ImportGeometry, singlePrismMesh, type ImportProduct, isMeshOnlyBody, mergeImportMeshes, MESH_GEOMETRY, type ImportIndexedMesh } from "../src/import";

const triangle = { positionsMm: [0, 0, 0, 1, 0, 0, 0, 1, 0], indices: [0, 1, 2] };

describe("import mesh assembly", () => {
  it("keeps a single buffer and rebases the second item's local indices", () => {
    expect(mergeImportMeshes([])).toBeUndefined();
    expect(mergeImportMeshes([triangle])?.positionsMm).toBe(triangle.positionsMm);
    const other = { positionsMm: new Float64Array(triangle.positionsMm), indices: new Uint32Array([2, 1, 0]) };
    expect(mergeImportMeshes([triangle, other])?.indices).toEqual(new Uint32Array([0, 1, 2, 5, 4, 3]));
  });

  const broken: ImportIndexedMesh[] = [
    { ...triangle, indices: [] },
    { ...triangle, indices: new Array<number>(3) },
    { ...triangle, indices: [0, 1, 2, 0] },
    { ...triangle, indices: [0, 1, 3] },
    { ...triangle, indices: [-1, 1, 2] },
    { ...triangle, indices: [0, 1.5, 2] },
    { ...triangle, positionsMm: [...triangle.positionsMm, 2] },
    { ...triangle, positionsMm: [NaN, ...triangle.positionsMm.slice(1)] },
  ];
  it.each(broken)("does not drop or reindex malformed component %#", (bad) => {
    expect(mergeImportMeshes([bad])).toBeUndefined();
    expect(mergeImportMeshes([triangle, bad])).toBeUndefined();
    expect(mergeImportMeshes([bad, triangle])).toBeUndefined();
  });

  it("distinguishes visible surfaces from evidence for a complete product", () => {
    const geometry = { meshes: [triangle], bounds: null, extrusions: [], unread: MESH_GEOMETRY };
    expect(isMeshOnlyBody({ geometry })).toBe(true);
    expect(isMeshOnlyBody({ geometry, openings: 1 })).toBe(false);
    expect(isMeshOnlyBody({ geometry: { ...geometry, meshes: [] } })).toBe(false);
    expect(isMeshOnlyBody({ geometry: { ...geometry, unread: "an incomplete mesh" } })).toBe(false);
  });
});

it("keeps coordinates and rebased indices through JSON snapshots of single and composite records", () => {
  const mesh = { positionsMm: Float64Array.from(triangle.positionsMm), indices: Uint32Array.from(triangle.indices) };
  for (const count of [1, 2, 5]) {
    const stored = mergeImportMeshes(Array(count).fill(mesh), "record");
    expect(JSON.parse(JSON.stringify(stored))).toEqual({
      positionsMm: Array(count).fill(triangle.positionsMm).flat(),
      indices: Array.from({ length: 3 * count }, (_, i) => i),
    });
  }
});

it("only reconstructs a complete, planar, perpendicular prism from its own profile", () => {
  const a = { x: 700000000, y: -4300000000, z: 1800 };
  const b = { ...a, x: a.x + 200 };
  const c = { ...a, y: a.y + 250 };
  const along = { x: 0, y: 0, z: 300 };
  const read = (section: object, extra: object = {}) => singlePrismMesh({
    geometry: { extrusions: [{ base: [a, b, c], along, ...section }], unread: null, ...extra },
  } as unknown as ImportProduct);
  expect(read({})?.indices).toHaveLength(24);
  for (const section of [
    { base: [a, a, b] }, { along: { ...along, z: 0 } }, { along: { x: 1, y: 0, z: 0 } },
    { base: [a, b, { ...c, z: c.z + 1 }] }, { base: [a, b, { ...b, x: b.x + 50 }] },
    { holes: [[a, b, c]] }, { topCuts: [{}] }, { footCuts: [{}] }, { outerBound: true }, { circle: {} },
  ]) expect(read(section)).toBeUndefined();
  for (const extra of [{ meshes: [triangle] }, { sweptDisks: [{}] }, { unread: "partial" }, { extrusions: [] }]) {
    expect(read({}, extra)).toBeUndefined();
  }
  expect(isMeshOnlyBody({ geometry: { meshes: [triangle], sweptDisks: [{}], extrusions: [], unread: null } } as unknown as ImportProduct)).toBe(false);
});

it("rejects oversized coordinate and index allocations without iterating the claimed entries", () => {
  for (const field of ["positionsMm", "indices"]) {
    const oversized = { ...triangle, [field]: { length: 4294967295 } } as unknown as ImportIndexedMesh;
    expect(mergeImportMeshes([triangle, oversized])).toBeUndefined();
  }
});

it("cylinder takeoffs exclude mixed, curved, cut, hollow and collapsed supports", () => {
  const centre = { x: 0, y: 0, z: 0 }, along = { ...centre, z: 3000 };
  const base = [{ ...centre, x: 50 }, { ...centre, y: 50 }, { ...centre, x: -50 }, { ...centre, y: -50 }];
  const prism = { base, circle: { centre, radius: 50 }, along };
  const cylinder = (props: object) => solidCylinder({ bounds: null, unread: null, extrusions: [], ...props } as ImportGeometry);
  expect(cylinder({ extrusions: [prism] })).toMatchObject({ diameter: 100 });
  for (const cut of [{ holes: [base] }, { topCuts: [{}] }, { footCuts: [{}] }, { along: centre }, { circle: { centre, radius: 0 } }]) {
    expect(cylinder({ extrusions: [{ ...prism, ...cut }] })).toBeNull();
  }
  expect(cylinder({ extrusions: [prism], meshes: [triangle] })).toBeNull();
  expect(cylinder({ sweptDisks: [{ radiusMm: 50, pointsMm: [centre, along], arcs: [{}] }] })).toBeNull();
});
