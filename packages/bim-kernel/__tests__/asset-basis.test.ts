import { compareAssetBases, generateAssetBasis, type AssetDesignBasis, type GeneratedAssetBasis } from "../src/coordination/asset-basis";

const source = `sha256:${"8".repeat(64)}`;
const specified = { state: "specified", basis: source } as const;
const provisional = { state: "provisional", why: "Awaiting equipment dimensions" } as const;
const axes = (x: number[], y: number[]) => ({
  x: x.map((at, i) => ({ id: `x${i}`, label: `X${i}`, at })),
  y: y.map((at, i) => ({ id: `y${i}`, label: `Y${i}`, at })),
});

function grow(): AssetDesignBasis {
  return {
    assetId: "growth-lab", revision: "input-a", name: "Research growing hall", unit: "m", grid: axes([0, 4, 8, 12], [0, 5, 10, 14]),
    datum: { mode: "registered", rotationDeg: 90, originMm: { x: 230000, y: 450000, z: 1000 }, toleranceMm: 0.1, sourceDigest: source,
      controls: [
        { id: "peg-a", local: { x: 0, y: 0, z: 0 }, sharedMm: { x: 230000, y: 450000, z: 1000 } },
        { id: "peg-b", local: { x: 12, y: 0, z: 0.2 }, sharedMm: { x: 230000, y: 462000, z: 1200 } },
        { id: "peg-c", local: { x: 0, y: 10, z: -0.5 }, sharedMm: { x: 220000, y: 450000, z: 500 } },
      ] },
    zones: [
      { id: "hall", label: "Growing hall", x0: "x0", x1: "x3", y0: "y0", y1: "y2", floor: 0, top: 4.4, reference: specified },
      { id: "utility", label: "Utility annex", x0: "x2", x1: "x3", y0: "y2", y1: "y3", floor: 0.1, top: 3.2, reference: provisional },
    ],
    members: [
      { id: "gutter-line", label: "Graded eaves", a: { x: "x0", y: "y2", height: 3 }, b: { x: "x3", y: "y2", height: 2.928 }, section: { width: 0.16, depth: 0.22 }, reference: specified },
      { id: "post", label: "End post", a: { x: "x1", y: "y2", height: 2.976 }, b: { x: "x1", y: "y2", height: -0.4 }, section: { width: 0.2, depth: 0.24 }, reference: specified },
      { id: "service-line", label: "Equipment line", a: { x: "x2", y: "y2", height: 2.8 }, b: { x: "x2", y: "y3", height: 2.8 }, section: { width: 0.2, depth: 0.24 }, reference: provisional },
      { id: "carrier", label: "Carrier axis", a: { x: "x0", y: "y0", height: 1.6 }, b: { x: "x3", y: "y0", height: 1.6 }, reference: specified },
    ],
    sections: [{ id: "first-cut", axis: "x", station: "x1" }],
  };
}

function depot(): AssetDesignBasis {
  return {
    assetId: "loading-depot", revision: "basis-one", name: "Transfer depot", unit: "ft", grid: axes([-8, 12, 42], [0, 24, 41, 52]), datum: { mode: "local" },
    zones: [
      { id: "depot", label: "Transfer depot", x0: "x1", x1: "x2", y0: "y0", y1: "y3", floor: 0, top: 18, reference: specified },
      { id: "annex", label: "West annex", x0: "x0", x1: "x1", y0: "y1", y1: "y2", floor: -0.5, top: 10, reference: specified },
    ],
    members: [
      { id: "loading-line", label: "Sloped loading line", a: { x: "x2", y: "y0", height: 11 }, b: { x: "x2", y: "y3", height: 11.13 }, section: { width: 0.5, depth: 0.75 }, reference: specified },
      { id: "brace", label: "Graded diagonal", a: { x: "x1", y: "y1", height: 6 }, b: { x: "x2", y: "y2", height: 10 }, section: { width: 0.375, depth: 0.5 }, reference: specified },
    ], sections: [{ id: "loading-cut", axis: "y", station: "y1" }],
  };
}

function assertClosedNormalSweep(member: GeneratedAssetBasis["members"][number], width: number, depth: number) {
  const { verticesMm, triangles, lengthMm } = member.geometry!;
  const distance = (a: number, b: number) => {
    const u = verticesMm[a]!, v = verticesMm[b]!;
    return Math.hypot(u.x - v.x, u.y - v.y, u.z - v.z);
  };
  expect(distance(0, 1)).toBeCloseTo(width, 5);
  expect(distance(1, 2)).toBeCloseTo(depth, 5);
  expect(distance(0, 4)).toBeCloseTo(lengthMm, 5);
  const edgeCount = new Map<string, number>();
  for (const [a, b, c] of triangles) for (const [i, j] of [[a, b], [b, c], [c, a]]) {
    const key = [i, j].sort().join("-");
    edgeCount.set(key, (edgeCount.get(key) ?? 0) + 1);
  }
  expect(edgeCount.size).toBe(18);
  expect([...edgeCount.values()].every((count) => count === 2)).toBe(true);
  for (const [start, end] of [[0, 3], [4, 7]] as const) {
    const face = verticesMm.slice(start, end + 1);
    const center = start === 0 ? member.a : member.b;
    for (const k of ["x", "y", "z"] as const) expect(face.reduce((sum, p) => sum + p[k], 0) / 4).toBeCloseTo(center[k], 5);
  }
}

describe("asset-neutral design basis", () => {
  it("allows contact on a common floor and rejects overlap regardless of zone order", () => {
    const basis = grow();
    const hall = basis.zones[0]!;
    const above = { ...hall, id: "above", label: "Upper hall", floor: hall.top, top: hall.top + 2 };
    expect(generateAssetBasis({ ...basis, zones: [above, ...basis.zones] }).zones).toHaveLength(3);
    expect(() => generateAssetBasis({ ...basis, zones: [{ ...above, floor: hall.top - 0.001 }, ...basis.zones] })).toThrow(/overlap/);
  });

  it("uses supplied eave slope, annex footprint, vertical extents and independent registered controls", () => {
    const r = generateAssetBasis(grow());
    expect(r.grids).toHaveLength(8);
    expect(r.planBounds).toEqual({ min: { x: 0, y: 0, z: 0 }, max: { x: 12000, y: 14000, z: 0 } });
    expect(r.bounds.min.z).toBe(-400);
    expect(r.bounds.max.z).toBe(4400);
    expect(r.zones[1]?.footprint).toEqual([
      { x: 8000, y: 10000, z: 100 }, { x: 12000, y: 10000, z: 100 }, { x: 12000, y: 14000, z: 100 }, { x: 8000, y: 14000, z: 100 },
    ]);
    expect(r.frame.controls.map((c) => c.actualSharedMm)).toEqual([
      { x: 230000, y: 450000, z: 1000 }, { x: 230000, y: 462000, z: 1200 }, { x: 220000, y: 450000, z: 500 },
    ]);
    expect(r.members[0]).toMatchObject({ runMm: 12000, riseMm: -72, slope: -0.006 });
    expect(r.sections[0]?.intersections).toContainEqual({ memberId: "growth-lab-member-gutter-line", points: [{ alongMm: 10000, elevationMm: 2976 }] });
    assertClosedNormalSweep(r.members[0]!, 160, 220);
    assertClosedNormalSweep(r.members[1]!, 200, 240);
  });

  it("uses the same operations on a non-uniform imperial depot and sloped diagonal", () => {
    const r = generateAssetBasis(depot());
    expect(r.frame.registered).toBe(false);
    expect(r.planBounds.min.x).toBe(-2438.4);
    expect(r.zones[1]?.max).toEqual({ x: 3657.6, y: 12496.8, z: 3048 });
    expect(r.members[0]).toMatchObject({ runMm: 15849.6, riseMm: 39.624, slope: 0.0025 });
    expect(r.sections[0]?.intersections).toContainEqual({ memberId: "loading-depot-member-loading-line", points: [{ alongMm: 12801.6, elevationMm: 3371.088 }] });
    assertClosedNormalSweep(r.members[1]!, 114.3, 152.4);
  });

  it("preserves algorithm-tagged source pins without accepting obsolete digests", () => {
    const basis = grow();
    if (basis.datum.mode !== "registered") throw new Error("Fixture required registered basis");
    const sourceDigest = `sha384:${"4".repeat(96)}`;
    basis.datum.sourceDigest = sourceDigest;
    basis.zones[0]!.reference = { state: "specified", basis: `sha512:${"5".repeat(128)}` };
    expect(generateAssetBasis(basis).frame).toMatchObject({ registered: true, sourceDigest });
    basis.datum.sourceDigest = `md5:${"4".repeat(32)}`;
    expect(() => generateAssetBasis(basis)).toThrow();
  });

  it("keeps missing and provisional members as reference axes instead of inventing physical geometry", () => {
    const r = generateAssetBasis(grow());
    expect(r.provisional.map((row) => row.id)).toEqual(["growth-lab-zone-utility", "growth-lab-member-service-line"]);
    expect(r.members[2]).toMatchObject({ body: "reference-line-only", geometry: null });
    expect(r.members[3]).toMatchObject({ body: "reference-line-only", geometry: null });
    expect(r.missingMemberSectionIds).toEqual(["growth-lab-member-carrier"]);
  });

  it("refuses an unaligned transform or unsupported assumptions before a result", () => {
    const basis = grow();
    if (basis.datum.mode !== "registered") throw new Error("Fixture required registered basis");
    basis.datum.controls[2]!.sharedMm.x += 2;
    expect(() => generateAssetBasis(basis)).toThrow("peg-c differs by 0.002 m");
    const collinear = grow();
    if (collinear.datum.mode !== "registered") throw new Error("Fixture required registered basis");
    collinear.datum.controls[2]!.local.y = 0;
    expect(() => generateAssetBasis(collinear)).toThrow("non-collinear");
    expect(() => generateAssetBasis({ ...grow(), estimatedWindLoad: 14 })).toThrow();
    expect(() => generateAssetBasis({ ...grow(), sections: [{ id: "lost", axis: "y", station: "y12" }] })).toThrow("Unrecognized y station y12");
  });

  it("reports only changed objects with stable identities, and does not allow mutation under the same revision", () => {
    const before = grow(), after = grow();
    after.zones[1]!.top += 0.5;
    expect(() => compareAssetBases(before, after)).toThrow("distinct revision ID");
    after.revision = "input-b";
    const compared = compareAssetBases(before, after);
    expect(compared).toMatchObject({ changed: ["growth-lab-zone-utility"], added: [], removed: [], frameChanged: false });
    expect(compared.unchanged).toContain("growth-lab-member-gutter-line");
    expect(compared.previous).not.toBe(compared.revised);
    expect(generateAssetBasis(grow()).sha256).toBe(compared.previous);
    expect(() => compareAssetBases(grow(), depot())).toThrow("same asset");
  });
});

describe("floors and covers from grid-station outlines", () => {
  type Envelopes = NonNullable<AssetDesignBasis["envelopes"]>;
  const corners = (...pairs: [string, string][]) => pairs.map(([x, y]) => ({ x, y }));
  const notched = corners(["x0", "y0"], ["x3", "y0"], ["x3", "y3"], ["x2", "y3"], ["x2", "y2"], ["x0", "y2"]);
  function withEnvelopes(envelopes: Envelopes): AssetDesignBasis {
    return { ...depot(), assetId: "covered-hall", unit: "m", grid: axes([0, 4, 8, 12], [0, 5, 10, 14]), zones: [
      { id: "hall", label: "Hall", x0: "x0", x1: "x3", y0: "y0", y1: "y3", floor: 0, top: 4.4, reference: specified },
    ], members: [], sections: [{ id: "cut", axis: "x", station: "x1" }, { id: "east", axis: "x", station: "x3" }], envelopes };
  }
  const floor = { id: "deck", label: "Notched hall floor", surface: "floor", top: 0.1, thickness: 0.15, reference: specified, outline: notched } as const;
  const shed = { id: "south", label: "Shed roof", surface: "shed_cover", underside: 4, thickness: 0.2, reference: specified,
    grade: { axis: "x", toward: "positive", rise: 0.05 }, outline: corners(["x0", "y0"], ["x3", "y0"], ["x3", "y2"]) } as const;

  it("keeps a notched floor as drawn and grades a shed cover along its stated axis", () => {
    const r = generateAssetBasis(withEnvelopes([floor, shed]));
    const [deck, south] = r.envelopes!;
    expect(deck).toMatchObject({ id: "covered-hall-envelope-deck", surface: "floor", referenceOnly: null,
      body: { kind: "floor", topMm: 100, thicknessMm: 150 }, planAreaMm2: 12000 * 10000 + 4000 * 4000 });
    expect(deck!.outlineMm).toEqual([{ x: 0, y: 0 }, { x: 12000, y: 0 }, { x: 12000, y: 14000 }, { x: 8000, y: 14000 }, { x: 8000, y: 10000 }, { x: 0, y: 10000 }]);
    expect(south).toMatchObject({ referenceOnly: null, body: { kind: "cover", undersideMm: 4000, thicknessMm: 200,
      grade: { axis: "x", toward: "positive", rise: 0.05, lowMm: 0 } } });
    // 12 m run at 5 % lifts the east end 600 mm, which sets the top of the bounds.
    expect(r.bounds.max.z).toBe(4800);
    expect(r.bounds.min.z).toBe(-50);
    const cut = r.sections[0]!.envelopeCuts!;
    expect(cut).toEqual([
      { envelopeId: "covered-hall-envelope-deck", referenceOnly: null,
        from: { alongMm: 0, height: { bottomMm: -50, topMm: 100 } }, to: { alongMm: 10000, height: { bottomMm: -50, topMm: 100 } } },
      { envelopeId: "covered-hall-envelope-south", referenceOnly: null,
        from: { alongMm: 0, height: { bottomMm: 4200, topMm: 4400 } }, to: { alongMm: 4000 * 10 / 12, height: { bottomMm: 4200, topMm: 4400 } } },
    ].map((row) => ({ ...row, to: { ...row.to, alongMm: Number(row.to.alongMm.toFixed(7)) } })));
    // The east cut runs the whole notched floor edge, past the notch to the north end.
    expect(r.sections[1]!.envelopeCuts!.find((row) => row.envelopeId.endsWith("deck"))).toMatchObject({ from: { alongMm: 0 }, to: { alongMm: 14000 } });
  });

  it("falls toward the negative end when asked, measuring the underside from the high-numbered edge", () => {
    const r = generateAssetBasis(withEnvelopes([{ ...shed, grade: { axis: "y", toward: "negative", rise: 0.1 } }]));
    const body = r.envelopes![0]!.body;
    expect(body).toMatchObject({ kind: "cover", grade: { lowMm: 10000 } });
    expect(r.sections[0]!.envelopeCuts![0]).toMatchObject({ from: { alongMm: 0, height: { bottomMm: 5000 } } });
  });

  it("keeps a concave cover and a provisional entry as reference only, with the reason", () => {
    const r = generateAssetBasis(withEnvelopes([
      { id: "notched-roof", label: "Notched roof", surface: "flat_cover", underside: 4, thickness: 0.2, reference: specified, outline: notched },
      { ...floor, id: "future", reference: provisional },
    ]));
    expect(r.envelopes!.map((row) => [row.id, row.body, row.referenceOnly?.reason])).toEqual([
      ["covered-hall-envelope-notched-roof", null, "concave_cover"], ["covered-hall-envelope-future", null, "provisional"],
    ]);
    expect(r.provisional.map((row) => row.id)).toEqual(["covered-hall-envelope-future"]);
    expect(r.sections[0]!.envelopeCuts!.every((row) => row.from.height === null)).toBe(true);
  });

  it("refuses a repeated, unknown or self-crossing corner list", () => {
    expect(() => generateAssetBasis(withEnvelopes([{ ...floor, outline: [...notched, { x: "x0", y: "y0" }] }]))).toThrow("repeats the grid corner x0, y0");
    expect(() => generateAssetBasis(withEnvelopes([{ ...floor, outline: corners(["x0", "y0"], ["x9", "y0"], ["x3", "y3"]) }]))).toThrow("Unrecognized x station x9");
    expect(() => generateAssetBasis(withEnvelopes([{ ...floor, outline: corners(["x0", "y0"], ["x3", "y3"], ["x3", "y0"], ["x0", "y1"]) }]))).toThrow(/crosses or touches itself/);
    expect(() => generateAssetBasis(withEnvelopes([floor, floor]))).toThrow("repeats envelope deck");
  });

  it("counts height, thickness and grade revisions on reference-only envelopes without placing them", () => {
    const future = { ...floor, reference: provisional };
    const notch = { ...shed, outline: notched };
    for (const [before, after] of [
      [future, { ...future, top: 2.1 }], [future, { ...future, thickness: 0.3 }],
      [notch, { ...notch, underside: 3.9 }], [notch, { ...notch, thickness: 0.25 }],
      [notch, { ...notch, grade: { ...notch.grade, rise: 0.15 } }],
    ] as const) {
      const revised = { ...withEnvelopes([after]), revision: "revised" };
      expect(generateAssetBasis(revised).envelopes?.[0]?.body).toBeNull();
      expect(compareAssetBases(withEnvelopes([before]), revised).changed).toContain(`covered-hall-envelope-${before.id}`);
    }
  });

  describe("multi-plane covers from declared planes", () => {
    const rect = corners(["x0", "y0"], ["x3", "y0"], ["x3", "y2"], ["x0", "y2"]);
    const up = (axis: "x" | "y", rise: number) => ({ axis, toward: "positive" as const, rise });
    const down = (axis: "x" | "y", rise: number) => ({ axis, toward: "negative" as const, rise });
    type Planes = Extract<Envelopes[number], { surface: "multi_plane_cover" }>;
    const gable: Planes = { id: "gable", label: "Gable roof", surface: "multi_plane_cover", underside: 4, thickness: 0.2, reference: specified, outline: rect,
      planes: [
        { id: "south", outline: corners(["x0", "y0"], ["x3", "y0"], ["x3", "y1"], ["x0", "y1"]), grade: up("y", 0.1) },
        { id: "north", outline: corners(["x0", "y1"], ["x3", "y1"], ["x3", "y2"], ["x0", "y2"]), grade: down("y", 0.1) },
      ] };
    // A hip on the 12 × 10 m hall: the ridge runs from x1 to x2 along y1, so the ends rise 4 m and the sides 5 m to 500 mm.
    const hip: Planes = { ...gable, id: "hip", label: "Hip roof", planes: [
      { id: "south", outline: corners(["x0", "y0"], ["x3", "y0"], ["x2", "y1"], ["x1", "y1"]), grade: up("y", 0.1) },
      { id: "east", outline: corners(["x3", "y0"], ["x3", "y2"], ["x2", "y1"]), grade: down("x", 0.125) },
      { id: "north", outline: corners(["x3", "y2"], ["x0", "y2"], ["x1", "y1"], ["x2", "y1"]), grade: down("y", 0.1) },
      { id: "west", outline: corners(["x0", "y2"], ["x0", "y0"], ["x1", "y1"]), grade: up("x", 0.125) },
    ] };

    it("grades each plane of a gable from the shared underside and cuts the section at the ridge", () => {
      const r = generateAssetBasis(withEnvelopes([gable]));
      const row = r.envelopes![0]!;
      expect(row).toMatchObject({ id: "covered-hall-envelope-gable", surface: "multi_plane_cover", referenceOnly: null, planAreaMm2: 12000 * 10000,
        body: { kind: "planes", undersideMm: 4000, thicknessMm: 200, planes: [
          { id: "south", grade: { axis: "y", toward: "positive", rise: 0.1, lowMm: 0 } },
          { id: "north", grade: { axis: "y", toward: "negative", rise: 0.1, lowMm: 10000 } },
        ] } });
      // Five metres at 10 % lifts the ridge 500 mm; its top sets the top of the bounds.
      expect(r.bounds.max.z).toBe(4700);
      expect(r.sections[0]!.envelopeCuts).toEqual([
        { envelopeId: "covered-hall-envelope-gable", planeId: "south", referenceOnly: null,
          from: { alongMm: 0, height: { bottomMm: 4000, topMm: 4200 } }, to: { alongMm: 5000, height: { bottomMm: 4500, topMm: 4700 } } },
        { envelopeId: "covered-hall-envelope-gable", planeId: "north", referenceOnly: null,
          from: { alongMm: 5000, height: { bottomMm: 4500, topMm: 4700 } }, to: { alongMm: 10000, height: { bottomMm: 4000, topMm: 4200 } } },
      ]);
    });

    it("includes both plane heights in the bounds when a ridge is within the join tolerance", () => {
      // The north side rises 0.4 mm higher at the shared ridge, within the 0.5 mm tolerance.
      const south = gable.planes[0]!, north = { ...gable.planes[1]!, grade: down("y", 0.10008) };
      for (const planes of [[south, north], [north, south]]) {
        const result = generateAssetBasis(withEnvelopes([{ ...gable, planes }]));
        expect(result.bounds.max.z).toBeCloseTo(4700.4);
        expect(result.sections[0]?.envelopeCuts?.find((cut) => cut.planeId === "north")?.from.height?.topMm).toBeCloseTo(4700.4);
      }
    });

    it("places a four-plane hip whose hips and ridge meet at one height", () => {
      const r = generateAssetBasis(withEnvelopes([hip]));
      const body = r.envelopes![0]!.body;
      expect(body?.kind === "planes" ? body.planes.map((plane) => [plane.id, plane.outlineMm.length]) : []).toEqual([["south", 4], ["east", 3], ["north", 4], ["west", 3]]);
      expect(r.bounds.max.z).toBe(4700);
      // The X1 cut meets the ridge end, where the west, south and north planes meet.
      const cut = r.sections[0]!.envelopeCuts!;
      expect(cut.map((c) => [c.planeId, c.from.alongMm, c.to.alongMm, c.to.height?.bottomMm])).toEqual([["south", 0, 5000, 4500], ["north", 5000, 10000, 4000]]);
    });

    it("keeps planes that meet at a step, or a notched plane, as reference only", () => {
      const step: Planes = { ...gable, planes: [gable.planes[0]!, { ...gable.planes[1]!, grade: down("y", 0.08) }] };
      const lShape = corners(["x0", "y0"], ["x3", "y0"], ["x3", "y2"], ["x1", "y2"], ["x1", "y1"], ["x0", "y1"]);
      const notchedPlane: Planes = { ...gable, id: "notched", outline: lShape, planes: [
        { id: "l", outline: lShape }, { id: "never", outline: corners(["x0", "y1"], ["x1", "y1"], ["x1", "y2"], ["x0", "y2"]) },
      ] };
      const r = generateAssetBasis(withEnvelopes([step, notchedPlane]));
      expect(r.envelopes!.map((row) => [row.body, row.referenceOnly?.reason])).toEqual([[null, "plane_step"], [null, "concave_plane"]]);
      expect(r.envelopes![0]!.referenceOnly!.detail).toMatch(/Planes south and north meet at different heights at grid corner x3, y1/);
      expect(r.envelopes![0]!.referenceOnly!.dimensions).toMatchObject({ kind: "planes" });
      expect(r.sections[0]!.envelopeCuts!.every((row) => row.from.height === null && row.planeId === undefined)).toBe(true);
    });

    it("refuses planes that leave a gap, overlap, reach outside the outline or repeat an id", () => {
      const [south, north] = gable.planes as [Planes["planes"][number], Planes["planes"][number]];
      const run = (planes: readonly unknown[]) => () => generateAssetBasis(withEnvelopes([{ ...gable, planes } as never]));
      expect(run([south, { ...north, outline: corners(["x0", "y1"], ["x2", "y1"], ["x2", "y2"], ["x0", "y2"]) }])).toThrow("planes cover 100 m² of its 120 m² outline");
      expect(run([{ ...south, outline: rect }, north])).toThrow("planes south and north overlap");
      expect(run([south, { ...north, outline: corners(["x0", "y1"], ["x3", "y1"], ["x3", "y3"], ["x0", "y3"]) }])).toThrow("plane north reaches outside the cover outline");
      expect(run([south, { ...north, id: "south" }])).toThrow("repeats plane south");
      expect(run([south, { ...north, outline: [...north.outline, { x: "x0", y: "y1" }] }])).toThrow("plane north repeats the grid corner x0, y1");
    });

    it("counts a revised plane grade as a change to the cover", () => {
      const steeper: Planes = { ...gable, planes: [{ ...gable.planes[0]!, grade: up("y", 0.12) }, { ...gable.planes[1]!, grade: down("y", 0.12) }] };
      const diff = compareAssetBases(withEnvelopes([gable]), { ...withEnvelopes([steeper]), revision: "steeper" });
      expect(diff.changed).toContain("covered-hall-envelope-gable");
      expect(diff.unchanged).toContain("covered-hall-zone-hall");
    });
  });

  it("keeps a basis without envelopes byte-identical and lists envelope changes by id", () => {
    expect(generateAssetBasis(depot())).not.toHaveProperty("envelopes");
    expect(generateAssetBasis(depot()).sections[0]).not.toHaveProperty("envelopeCuts");
    expect(generateAssetBasis(depot())).not.toHaveProperty("envelopeWalls");
    expect(generateAssetBasis(depot()).sections[0]).not.toHaveProperty("envelopeWallCuts");
    const before = withEnvelopes([floor, shed]);
    const after = { ...withEnvelopes([floor, { ...shed, grade: { ...shed.grade, rise: 0.04 } }]), revision: "flatter" };
    expect(compareAssetBases(before, after)).toMatchObject({ added: [], removed: [],
      changed: ["covered-hall-envelope-south", "covered-hall-section-cut", "covered-hall-section-east"] });
  });

  describe("walls along envelope edges", () => {
    type EnvelopeWalls = NonNullable<AssetDesignBasis["envelopeWalls"]>;
    const rect = corners(["x0", "y0"], ["x3", "y0"], ["x3", "y2"], ["x0", "y2"]);
    const rectFloor = { id: "deck", label: "Hall floor", surface: "floor", top: 0.1, thickness: 0.15, reference: specified, outline: rect } as const;
    const flatCover = { id: "flat", label: "Flat roof", surface: "flat_cover", underside: 4, thickness: 0.2, reference: specified, outline: rect } as const;
    const rectShed = { id: "shed", label: "Shed roof", surface: "shed_cover", underside: 3.6, thickness: 0.2, reference: specified,
      grade: { axis: "x", toward: "positive", rise: 0.05 }, outline: rect } as const;
    const gable: Extract<Envelopes[number], { surface: "multi_plane_cover" }> = {
      id: "gable", label: "Gable roof", surface: "multi_plane_cover", underside: 3.4, thickness: 0.2, reference: specified, outline: rect,
      planes: [
        { id: "south", outline: corners(["x0", "y0"], ["x3", "y0"], ["x3", "y1"], ["x0", "y1"]), grade: { axis: "y", toward: "positive", rise: 0.15 } },
        { id: "north", outline: corners(["x0", "y1"], ["x3", "y1"], ["x3", "y2"], ["x0", "y2"]), grade: { axis: "y", toward: "negative", rise: 0.15 } },
      ],
    };
    function withWalls(envelopes: Envelopes, envelopeWalls: EnvelopeWalls, revision = "basis-one"): AssetDesignBasis {
      return { ...withEnvelopes(envelopes), revision, envelopeWalls };
    }

    it("derives perimeter walls from a floor outline and explicit height or top elevation, preserving backward compatibility when omitted", () => {
      const withoutWalls = generateAssetBasis(withEnvelopes([rectFloor]));
      expect(withoutWalls).not.toHaveProperty("envelopeWalls");
      expect(withoutWalls.sections[0]).not.toHaveProperty("envelopeWallCuts");

      const r = generateAssetBasis(withWalls([rectFloor], [
        { id: "perimeter", label: "Hall perimeter", envelope: "deck", edges: "all", thickness: 0.2, height: 3.5, reference: specified },
      ]));
      const wall = r.envelopeWalls![0]!;
      expect(wall).toMatchObject({ id: "covered-hall-wall-perimeter", envelopeId: "covered-hall-envelope-deck", referenceOnly: null });
      expect(wall.body).toMatchObject({ thicknessMm: 200, baseMm: 100, typeId: null, material: null });
      expect(wall.body!.segments).toHaveLength(4);
      expect(wall.body!.segments.map((s) => [s.elementId, s.edgeIndex, s.lengthMm, s.minHeightMm, s.maxHeightMm, s.slopedTop])).toEqual([
        ["covered-hall-wall-perimeter-edge-0", 0, 12000, 3500, 3500, false],
        ["covered-hall-wall-perimeter-edge-1", 1, 10000, 3500, 3500, false],
        ["covered-hall-wall-perimeter-edge-2", 2, 12000, 3500, 3500, false],
        ["covered-hall-wall-perimeter-edge-3", 3, 10000, 3500, 3500, false],
      ]);
      // Lateral wall half-thickness (100 mm) widens plan extents cleanly beyond the 0..12000 × 0..10000 grid.
      expect(r.bounds.min.x).toBe(-100);
      expect(r.bounds.min.y).toBe(-100);
      expect(r.bounds.max.x).toBe(12100);
      // Section at x1 crosses the south (y=0) and north (y=10000) walls.
      expect(r.sections[0]!.envelopeWallCuts).toEqual([
        { wallId: "covered-hall-wall-perimeter", elementId: "covered-hall-wall-perimeter-edge-0", edgeIndex: 0, referenceOnly: null, thicknessMm: 200,
          from: { alongMm: 0, height: { bottomMm: 100, topMm: 3600 } }, to: { alongMm: 0, height: { bottomMm: 100, topMm: 3600 } } },
        { wallId: "covered-hall-wall-perimeter", elementId: "covered-hall-wall-perimeter-edge-2", edgeIndex: 2, referenceOnly: null, thicknessMm: 200,
          from: { alongMm: 10000, height: { bottomMm: 100, topMm: 3600 } }, to: { alongMm: 10000, height: { bottomMm: 100, topMm: 3600 } } },
      ]);
      // Section at x3 runs along the east wall (edge 1) and meets the south/north wall ends.
      expect(r.sections[1]!.envelopeWallCuts).toContainEqual({
        wallId: "covered-hall-wall-perimeter", elementId: "covered-hall-wall-perimeter-edge-1", edgeIndex: 1, referenceOnly: null, thicknessMm: 200,
        from: { alongMm: 0, height: { bottomMm: 100, topMm: 3600 } }, to: { alongMm: 10000, height: { bottomMm: 100, topMm: 3600 } },
      });
    });

    it("supports selected edge indices, grid-station edge pairs (forward or reversed), explicit base/top, typeId and material", () => {
      const r = generateAssetBasis(withWalls([rectFloor], [
        { id: "selected", label: "Selected walls", envelope: "deck",
          edges: [0, { from: { x: "x3", y: "y2" }, to: { x: "x3", y: "y0" } }],
          thickness: 0.25, base: { envelope: "deck", offset: 0.05 }, top: 4.15,
          typeId: "wall-type-ext", material: "concrete.cast_in_place", reference: specified },
      ]));
      const body = r.envelopeWalls![0]!.body!;
      expect(body).toMatchObject({ thicknessMm: 250, baseMm: 150, typeId: "wall-type-ext", material: "concrete.cast_in_place" });
      expect(body.segments.map((s) => [s.edgeIndex, s.startMm, s.endMm, s.minHeightMm])).toEqual([
        [0, { x: 0, y: 0 }, { x: 12000, y: 0 }, 4000],
        [1, { x: 12000, y: 10000 }, { x: 12000, y: 0 }, 4000],
      ]);
    });

    it("matches sloped shed cover and peaked multi-plane gable cover undersides cleanly in profiles and section cuts", () => {
      const shedRes = generateAssetBasis(withWalls([rectFloor, rectShed], [
        { id: "shed-shell", label: "Shed shell", envelope: "shed", edges: "all", thickness: 0.2,
          base: { envelope: "deck" }, top: { cover: "shed", offset: -0.05 }, reference: specified },
      ]));
      const shedSegs = shedRes.envelopeWalls![0]!.body!.segments;
      // Edge 0 (south, x=0..12000): underside rises 3600 -> 4200, minus 50 mm offset -> 3550 -> 4150.
      expect(shedSegs[0]).toMatchObject({
        slopedTop: true, minHeightMm: 3450, maxHeightMm: 4050,
        profileMm: [{ alongMm: 0, baseMm: 100, topMm: 3550 }, { alongMm: 12000, baseMm: 100, topMm: 4150 }],
        coverBinding: { coverEnvelopeId: "covered-hall-envelope-shed", roofElementId: "covered-hall-envelope-shed", offsetMm: -50 },
      });
      // Edge 3 (west eave, x=0): constant top 3550 mm.
      expect(shedSegs[3]).toMatchObject({ slopedTop: false, minHeightMm: 3450, maxHeightMm: 3450 });
      // Cut at x1 (x=4000): shed underside is 3800, minus 50 mm offset = 3750 mm.
      expect(shedRes.sections[0]!.envelopeWallCuts![0]!.from.height).toEqual({ bottomMm: 100, topMm: 3750 });

      // Multi-plane gable: east wall (edge 1) spans both planes and peaks at the y1 ridge (5000 mm -> 4150 mm).
      const gableRes = generateAssetBasis(withWalls([rectFloor, gable], [
        { id: "gable-shell", label: "Gable shell", envelope: "gable", edges: "all", thickness: 0.2,
          base: { envelope: "deck" }, top: { cover: "gable" }, reference: specified },
      ]));
      const gableSegs = gableRes.envelopeWalls![0]!.body!.segments;
      // Edge 0 (south eave): lies wholly on south plane -> pinned to plane-south.
      expect(gableSegs[0]).toMatchObject({
        slopedTop: false, minHeightMm: 3300, maxHeightMm: 3300,
        coverBinding: { coverEnvelopeId: "covered-hall-envelope-gable", roofElementId: "covered-hall-envelope-gable-plane-south", offsetMm: 0 },
      });
      // Edge 1 (east gable end): spans south + north planes -> 3-station peaked profile, roofElementId null.
      expect(gableSegs[1]).toMatchObject({
        slopedTop: true, minHeightMm: 3300, maxHeightMm: 4050,
        profileMm: [
          { alongMm: 0, baseMm: 100, topMm: 3400 },
          { alongMm: 5000, baseMm: 100, topMm: 4150 },
          { alongMm: 10000, baseMm: 100, topMm: 3400 },
        ],
        coverBinding: { coverEnvelopeId: "covered-hall-envelope-gable", roofElementId: null, offsetMm: 0 },
      });
      // Section along east gable wall (x3) produces two sloped runs meeting at the ridge (alongMm=5000, topMm=4150).
      const eastWallCuts = gableRes.sections[1]!.envelopeWallCuts!.filter((c) => c.edgeIndex === 1);
      expect(eastWallCuts).toEqual([
        { wallId: "covered-hall-wall-gable-shell", elementId: "covered-hall-wall-gable-shell-edge-1", edgeIndex: 1, referenceOnly: null, thicknessMm: 200,
          from: { alongMm: 0, height: { bottomMm: 100, topMm: 3400 } }, to: { alongMm: 5000, height: { bottomMm: 100, topMm: 4150 } } },
        { wallId: "covered-hall-wall-gable-shell", elementId: "covered-hall-wall-gable-shell-edge-1", edgeIndex: 1, referenceOnly: null, thicknessMm: 200,
          from: { alongMm: 5000, height: { bottomMm: 100, topMm: 4150 } }, to: { alongMm: 10000, height: { bottomMm: 100, topMm: 3400 } } },
      ]);
    });

    it("tracks provisional and reference-only host walls, and diffs added/removed/changed envelope walls cleanly", () => {
      const futureFloor = { ...rectFloor, id: "future-deck", reference: provisional };
      const notchedCover = { ...flatCover, id: "notched-cover", outline: notched };
      const r = generateAssetBasis(withWalls([rectFloor, futureFloor, notchedCover], [
        { id: "prov-wall", label: "Provisional wall", envelope: "deck", edges: [0], thickness: 0.2, height: 3, reference: provisional },
        { id: "on-future-floor", label: "Wall on future floor", envelope: "future-deck", edges: [0], thickness: 0.2, height: 3, reference: specified },
        { id: "under-notched", label: "Wall under notched cover", envelope: "deck", edges: [0], thickness: 0.2, top: { cover: "notched-cover" }, reference: specified },
      ]));
      expect(r.envelopeWalls!.map((w) => [w.id, w.body, w.referenceOnly?.reason])).toEqual([
        ["covered-hall-wall-prov-wall", null, "provisional"],
        ["covered-hall-wall-on-future-floor", null, "reference_only_floor"],
        ["covered-hall-wall-under-notched", null, "reference_only_cover"],
      ]);
      expect(r.provisional.map((p) => p.id)).toEqual(["covered-hall-envelope-future-deck", "covered-hall-wall-prov-wall"]);
      expect(r.sections[0]!.envelopeWallCuts!.every((c) => c.from.height === null)).toBe(true);

      // compareAssetBases reports added, removed and changed envelope walls by stable ID.
      const before = withWalls([rectFloor, flatCover], [
        { id: "keep", label: "Keep wall", envelope: "deck", edges: [0], thickness: 0.2, height: 3.5, reference: specified },
        { id: "drop", label: "Drop wall", envelope: "deck", edges: [1], thickness: 0.2, height: 3.5, reference: specified },
        { id: "thicken", label: "Thicken wall", envelope: "deck", edges: [2], thickness: 0.2, top: { cover: "flat" }, reference: specified },
      ], "r1");
      const after = withWalls([rectFloor, flatCover], [
        { id: "keep", label: "Keep wall", envelope: "deck", edges: [0], thickness: 0.2, height: 3.5, reference: specified },
        { id: "thicken", label: "Thicken wall", envelope: "deck", edges: [2], thickness: 0.3, top: { cover: "flat" }, reference: specified },
        { id: "added", label: "Added wall", envelope: "deck", edges: [3], thickness: 0.2, height: 3.5, reference: specified },
      ], "r2");
      const diff = compareAssetBases(before, after);
      expect(diff.added).toEqual(["covered-hall-wall-added"]);
      expect(diff.removed).toEqual(["covered-hall-wall-drop"]);
      expect(diff.changed).toContain("covered-hall-wall-thicken");
      expect(diff.unchanged).toContain("covered-hall-wall-keep");
    });

    it("refuses unknown envelopes, invalid edges, bad heights/bases, uncovered edges, and duplicate wall IDs fail-closed", () => {
      const run = (envelopes: Envelopes, walls: unknown) => () =>
        generateAssetBasis({ ...withEnvelopes(envelopes), envelopeWalls: walls as EnvelopeWalls });
      const baseWall = { id: "w1", label: "Wall", envelope: "deck", edges: [0], thickness: 0.2, height: 3, reference: specified };
      expect(run([rectFloor], [{ ...baseWall, envelope: "missing" }])).toThrow("unknown envelope missing");
      expect(run([rectFloor], [{ ...baseWall, edges: [4] }])).toThrow("edge index 4 is out of range");
      expect(run([rectFloor], [{ ...baseWall, edges: [0, 0] }])).toThrow("repeats edge 0");
      expect(run([rectFloor], [{ ...baseWall, edges: [{ from: { x: "x0", y: "y0" }, to: { x: "x0", y: "y0" } }] }])).toThrow("zero-length edge");
      expect(run([rectFloor], [{ ...baseWall, edges: [{ from: { x: "x0", y: "y0" }, to: { x: "x3", y: "y2" } }] }])).toThrow("is not an edge of envelope deck");
      expect(run([rectFloor], [{ ...baseWall, thickness: 0 }])).toThrow();
      expect(run([rectFloor], [{ ...baseWall, height: -1 }])).toThrow();
      expect(run([rectFloor], [{ ...baseWall, height: 3, top: 4 }])).toThrow("either height or top");
      expect(run([rectFloor], [{ id: "w1", label: "Wall", envelope: "deck", thickness: 0.2, reference: specified }])).toThrow("either height or top");
      expect(run([rectFloor], [{ id: "w1", label: "Wall", envelope: "deck", thickness: 0.2, top: 0.05, reference: specified }])).toThrow("top must be above its base");
      expect(run([flatCover], [{ id: "w1", label: "Wall", envelope: "flat", thickness: 0.2, height: 3, reference: specified }])).toThrow("needs an explicit base elevation");
      expect(run([rectFloor, flatCover], [{ ...baseWall, base: { envelope: "flat" } }])).toThrow("base must reference a floor envelope");
      expect(run([rectFloor], [{ ...baseWall, height: undefined, top: { cover: "deck" } }])).toThrow("top must reference a cover envelope");
      expect(run([rectFloor], [baseWall, baseWall])).toThrow("repeats envelope wall w1");
      // Notched floor extends to y3 (14 m) while flatCover ends at y2 (10 m): edge 1 of notched floor extends outside flatCover.
      expect(run([floor, flatCover], [{ id: "w1", label: "Wall", envelope: "deck", edges: [1], thickness: 0.2, top: { cover: "flat" }, reference: specified }]))
        .toThrow("extends outside cover covered-hall-envelope-flat");
    });
  });
});
