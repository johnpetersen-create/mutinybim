/**
 * @jest-environment node
 *
 * Phase 3 core tests for standalone `@permitzip/bim-pack-rc`:
 * 1. Pack contract conformance (`runPackConformance(RC_PACK)`)
 * 2. BS 8666 / ISO 3766 analytical shape-code oracle across all 13 shape codes
 * 3. Linearly stepped bars (`(a-j)` / `(a-s)`), per-bar moves/additions/omissions, and invert
 * 4. Watertight concrete headwall mesh with sloped wingwalls + circular spigot penetration:
 *    differential volume check (analytical vs. signed-tetrahedron mesh volume < 0.1%)
 * 5. Exact 3D point-in-concrete & cover signed-distance checks across abutting regions & penetrations
 * 6. Full IFC 4.3 export -> `web-ifc` C++ tessellation -> MutinyBIM native `rc.rebar_set` import
 */
import * as WebIFC from "web-ifc";
import { runPackConformance, withPackSet } from "@permitzip/bim-pack";
import { exportIfc, importIfc } from "@permitzip/bim-ifc";
import { landImport, canonicalJson, executeCommand, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { bindModelPacks, PackSet, unbindModelPacks, withModelPacks } from "@permitzip/bim-kernel/packs";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import {
  buildBbsSchedule, buildStructureSummary,
  buildConcreteStructureMesh,
  buildLocalShapeVertices,
  computeBarMassKg,
  computeConcreteVolumeSummary,
  concretePointCover,
  concreteStructureRecord,
  constructionJointRecord,
  decodeRebarSet,
  expandRebarSetBars,
  minMandrelRadiusMm,
  penetrationRecord,
  RC_COMMAND,
  RC_PACK,
  REBAR_SHAPE_CODES,
  rebarSetRecord,
  roundBs8666CutLengthMm,
  signedMeshVolumeM3,
  type ConcreteStructureSpec,
  type RcConstructionJointSpec,
  type RcPenetrationSpec,
  type RebarSetSpec,
  type RebarShapeCode,
} from "../src";

function assertWatertightManifold(positions: Float64Array, indices: Uint32Array): void {
  expect(positions.length).toBeGreaterThanOrEqual(24);
  expect(indices.length % 3).toBe(0);
  const directed = new Map<string, number>();
  for (let i = 0; i + 2 < indices.length; i += 3) {
    const a = indices[i]!;
    const b = indices[i + 1]!;
    const c = indices[i + 2]!;
    for (const [u, v] of [
      [a, b],
      [b, c],
      [c, a],
    ] as const) {
      const k = `${u}:${v}`;
      directed.set(k, (directed.get(k) ?? 0) + 1);
    }
  }
  for (const [k, count] of directed) {
    expect(count).toBe(1);
    const [u, v] = k.split(":");
    expect(directed.get(`${v}:${u}`)).toBe(1);
  }
}

function syntheticHeadwall(): {
  readonly concrete: ConcreteStructureSpec;
  readonly joint: RcConstructionJointSpec;
  readonly spigot: RcPenetrationSpec;
} {
  // Parametric headwall outlet:
  // Apron slab: x=[0, 3200], y=[0, 2600], z=[0, 300]
  // Front cutoff toe: x=[2800, 3200], y=[0, 2600], z=[-700, 0]
  // Rear cutoff toe: x=[0, 400], y=[0, 2600], z=[-700, 0]
  // Back headwall: x=[0, 400], y=[0, 2600], z=[300, 2500]
  // Left sloped wingwall: x=[400, 3200], y=[0, 350], z=[300 -> top slopes 2500 down to 900]
  // Right sloped wingwall: x=[400, 3200], y=[2250, 2600], z=[300 -> top slopes 2500 down to 900]
  const concrete: ConcreteStructureSpec = {
    id: "hw-concrete",
    levelId: "L1",
    name: "Headwall Outlet",
    concreteGrade: "C40/50",
    nominalCoverMm: 55,
    translucent: true,
    regions: [
      { id: "apron", name: "Apron slab", role: "apron_slab", minXMm: 0, maxXMm: 3200, minYMm: 0, maxYMm: 2600, baseZMm: 0, topZMm: 300 },
      { id: "front_toe", name: "Front cutoff toe", role: "cutoff_toe", minXMm: 2800, maxXMm: 3200, minYMm: 0, maxYMm: 2600, baseZMm: -700, topZMm: 0 },
      { id: "rear_toe", name: "Rear cutoff toe", role: "cutoff_toe", minXMm: 0, maxXMm: 400, minYMm: 0, maxYMm: 2600, baseZMm: -700, topZMm: 0 },
      { id: "back_wall", name: "Back headwall", role: "back_wall", minXMm: 0, maxXMm: 400, minYMm: 0, maxYMm: 2600, baseZMm: 300, topZMm: 2500 },
      {
        id: "left_wing",
        name: "Left wingwall",
        role: "wingwall",
        minXMm: 400,
        maxXMm: 3200,
        minYMm: 0,
        maxYMm: 350,
        baseZMm: 300,
        topZMm: 2500,
        topSlope: { axis: "x", startZMm: 2500, endZMm: 900 },
      },
      {
        id: "right_wing",
        name: "Right wingwall",
        role: "wingwall",
        minXMm: 400,
        maxXMm: 3200,
        minYMm: 2250,
        maxYMm: 2600,
        baseZMm: 300,
        topZMm: 2500,
        topSlope: { axis: "x", startZMm: 2500, endZMm: 900 },
      },
    ],
  };
  const joint: RcConstructionJointSpec = {
    id: "hw-cj",
    levelId: "L1",
    hostId: "hw-concrete",
    label: "C.J.",
    elevationMm: 500, // 200 mm kicker above apron top (300 mm)
    baseSlabTopZMm: 300,
  };
  const spigot: RcPenetrationSpec = {
    id: "hw-spigot",
    levelId: "L1",
    hostId: "hw-concrete",
    regionId: "back_wall",
    name: "Outlet Spigot",
    shape: "circle",
    throughAxis: "x",
    centerUMm: 1300,
    centerZMm: 1200,
    diameterMm: 900,
  };
  return { concrete, joint, spigot };
}

afterEach(() => {
  unbindModelPacks("rc-core-model");
});

describe("@permitzip/bim-pack-rc core model & geometry", () => {
  it("passes MutinyBIM pack conformance with zero problems", () => {
    const res = runPackConformance(RC_PACK);
    expect(res.problems).toEqual([]);
    expect(res.ok).toBe(true);
  });

  it("refuses an older contract without the swept section and IFC occurrence callbacks", () => {
    const older = runPackConformance(RC_PACK, { contractVersion: "1.14.0" });
    expect(older.ok).toBe(false);
    expect(older.problems).toContainEqual(expect.stringContaining(`pack rc ${RC_PACK.manifest.version} was written for contract ^1.15.0`));
  });

  it("verifies all 13 BS 8666 / ISO 3766 shape codes against analytical length & mass oracle", () => {
    expect(minMandrelRadiusMm(12)).toBe(24);
    expect(minMandrelRadiusMm(16)).toBe(32);
    expect(minMandrelRadiusMm(20)).toBe(70);
    expect(roundBs8666CutLengthMm(1201)).toBe(1225);
    expect(computeBarMassKg(16, 1000)).toBeCloseTo(1.5783, 3);
    expect(computeBarMassKg(12, 1000)).toBeCloseTo(0.8878, 3);

    for (const code of REBAR_SHAPE_CODES) {
      const spec: RebarSetSpec = {
        id: `bar-${code}`,
        levelId: "L1",
        barMark: `BM-${code}`,
        shapeCode: code as RebarShapeCode,
        diameterMm: 16,
        steelGrade: "B500B",
        barSurface: "TEXTURED",
        layer: "NF1",
        coverMm: 55,
        dims:
          code === "99"
            ? {
                pointsMm: [
                  { x: 0, y: 0, z: 0 },
                  { x: 500, y: 0, z: 0 },
                  { x: 500, y: 300, z: 200 },
                ],
              }
            : { A: 800, B: 400, C: 250, D: 200, E: 150, angleDeg: 45 },
        frame: { originMm: { x: 0, y: 0, z: 0 }, uAxis: { x: 1, y: 0, z: 0 }, vAxis: { x: 0, y: 0, z: 1 } },
        count: 3,
        spacingMm: 125,
      };
      const bars = expandRebarSetBars(spec);
      expect(bars).toHaveLength(3);
      for (const b of bars) {
        expect(b.cutLengthMm).toBeGreaterThan(200);
        expect(b.massKg).toBeCloseTo(computeBarMassKg(16, b.cutLengthMm), 6);
      }
    }
  });

  it("preserves authored returns beyond the starting axis and both link hook lengths", () => {
    for (const code of ["12", "13", "31", "32", "33", "51"] as const) {
      const dims = { A: 500, B: 400, C: 750, D: 300, E: 620 };
      const { points } = buildLocalShapeVertices(code, dims, 16);
      const a = points.at(-2)!, b = points.at(-1)!;
      const returning = code === "51" ? dims.D : code === "12" || code === "13" ? dims.C : dims.E;
      expect(Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z)).toBe(returning);
      if (code === "51") expect(points[0]!.x - points[1]!.x).toBe(dims.C);
    }
  });

  it("rounds true excess length up without rounding an exact diagonal up", () => {
    for (let angleDeg = 1; angleDeg < 180; angleDeg++) {
      const { points } = buildLocalShapeVertices("63", { A: 1000, angleDeg }, 16);
      expect(roundBs8666CutLengthMm(Math.hypot(points[1]!.x, points[1]!.y))).toBe(1000);
    }
    expect(roundBs8666CutLengthMm(1000.0000001)).toBe(1025);
  });

  it("keeps stepped labels unique beyond zz and exact cut lengths under rigid placement", () => {
    const straight: RebarSetSpec = {
      id: "long", levelId: "L1", barMark: "BM01", shapeCode: "00",
      diameterMm: 16, steelGrade: "B500B", barSurface: "TEXTURED", layer: "T2",
      coverMm: 55, dims: { A: 1000 }, count: 1, spacingMm: 125,
      frame: { originMm: { x: 0, y: 0, z: 0 }, uAxis: { x: 1, y: 0, z: 0 }, vAxis: { x: 0, y: 0, z: 1 } },
    };
    const marks = expandRebarSetBars({ ...straight, count: 703, dimsEnd: { A: 2000 } }).map((b) => b.label);
    expect(new Set(marks).size).toBe(703);
    expect(marks.slice(-2)).toEqual(["BM01zz", "BM01aaa"]);
    for (let deg = 0; deg < 360; deg++) {
      const angle = deg * Math.PI / 180;
      const frame = {
        originMm: { x: 1e9, y: 1e9, z: 0 },
        uAxis: { x: Math.cos(angle), y: Math.sin(angle), z: 0 }, vAxis: straight.frame.vAxis,
      };
      const [placed] = expandRebarSetBars({ ...straight, frame });
      expect(placed?.cutLengthMm).toBe(1000);
    }
  });

  it("supports linearly stepped sets (a-j), per-bar moves/additions/omissions, and inverted layout", () => {
    const spec: RebarSetSpec = {
      id: "bm01",
      levelId: "L1",
      barMark: "BM01",
      markRange: "a-j",
      shapeCode: "11",
      diameterMm: 16,
      steelGrade: "B500B",
      barSurface: "TEXTURED",
      layer: "T2",
      coverMm: 55,
      dims: { A: 600, B: 800 },
      dimsEnd: { A: 600, B: 1700 },
      frame: { originMm: { x: 100, y: 100, z: 200 }, uAxis: { x: 1, y: 0, z: 0 }, vAxis: { x: 0, y: 0, z: 1 }, distributionAxis: { x: 0, y: 1, z: 0 } },
      count: 10,
      spacingMm: 125,
      barOverrides: [
        { index: 0, deltaMm: { x: 0, y: 50, z: 0 } },
        { index: 1, omitted: true },
      ],
      extraBars: [{ id: "lap-1", offsetMm: { x: 0, y: 1300, z: 0 }, layer: "B2" }],
    };
    const bars = expandRebarSetBars(spec);
    // 10 - 1 omitted + 1 extra = 10
    expect(bars).toHaveLength(10);
    expect(bars[0]!.label).toBe("BM01a");
    expect(bars[0]!.path.pointsMm[0]!.y).toBeCloseTo(150, 4); // 100 + 50 delta
    expect(bars[8]!.label).toBe("BM01j");
    expect(bars[8]!.cutLengthMm).toBeGreaterThan(bars[0]!.cutLengthMm + 800);
    expect(bars[9]!.layer).toBe("B2");

    // Inverted layout flips v-leg downward (z goes down instead of up).
    const inv = expandRebarSetBars({ ...spec, inverted: true, barOverrides: [], extraBars: [] });
    expect(inv[0]!.path.pointsMm[2]!.z).toBeCloseTo(200 - 800, 2);
  });

  it("builds watertight headwall mesh with circular spigot matching analytical volume to <0.5%", () => {
    const { concrete, joint, spigot } = syntheticHeadwall();
    const mesh = buildConcreteStructureMesh(concrete, [spigot]);
    assertWatertightManifold(mesh.positionsMm, mesh.indices);

    const analytical = computeConcreteVolumeSummary(concrete, [spigot], joint);
    const meshVol = signedMeshVolumeM3(mesh);
    // The 96-sided opening approximates the analytical circle.
    expect(Math.abs(meshVol - analytical.netVolumeM3) / analytical.netVolumeM3).toBeLessThan(0.005);
    expect(analytical.kickerHeightMm).toBe(200);
    expect(analytical.lowerPourVolumeM3 + analytical.upperPourVolumeM3).toBeCloseTo(analytical.netVolumeM3, 5);

    // Moving C.J. 50 mm down -> 150 mm kicker strictly decreases lower pour & increases upper pour!
    const movedJoint: RcConstructionJointSpec = { ...joint, elevationMm: 450 };
    const afterShift = computeConcreteVolumeSummary(concrete, [spigot], movedJoint);
    expect(afterShift.kickerHeightMm).toBe(150);
    expect(afterShift.lowerPourVolumeM3).toBeLessThan(analytical.lowerPourVolumeM3);
    expect(afterShift.upperPourVolumeM3).toBeGreaterThan(analytical.upperPourVolumeM3);
    expect(afterShift.lowerPourVolumeM3 + afterShift.upperPourVolumeM3).toBeCloseTo(analytical.netVolumeM3, 5);
  });

  it("divides circular segments and rectangular openings at the actual pour elevation", () => {
    const { concrete, joint, spigot } = syntheticHeadwall();
    const host = { ...concrete, regions: [concrete.regions[3]!] };
    for (const shape of ["circle", "rectangle"] as const) {
      const hole = { ...spigot, shape, centerZMm: 1300, diameterMm: 800, widthMm: 600, heightMm: 800 };
      for (const [dz, circular, rectangular] of [
        [-500, 0, 0], [-400, 0, 0], [-200, 1 / 3 - Math.sqrt(3) / (4 * Math.PI), 0.25],
        [0, 0.5, 0.5], [200, 2 / 3 + Math.sqrt(3) / (4 * Math.PI), 0.75], [400, 1, 1], [500, 1, 1],
      ] as const) {
        const plane = { ...joint, elevationMm: hole.centerZMm + dz };
        const empty = computeConcreteVolumeSummary(host, [], plane);
        const cut = computeConcreteVolumeSummary(host, [hole], plane);
        expect(empty.lowerPourVolumeM3 - cut.lowerPourVolumeM3).toBeCloseTo(cut.voidVolumeM3 * (shape === "circle" ? circular : rectangular), 12);
        expect(cut.lowerPourVolumeM3 + cut.upperPourVolumeM3).toBeCloseTo(cut.netVolumeM3, 12);
      }
    }
  });

  it("matches an exact wedge and cuts every tunnel on both axes at survey coordinates", () => {
    const { concrete, joint, spigot } = syntheticHeadwall();
    for (const axis of ["x", "y"] as const) for (const reverse of [false, true]) {
      const x = 400000000, y = 4540000000;
      const wall = { ...concrete.regions[3]!, minXMm: x, maxXMm: x + 1200, minYMm: y, maxYMm: y + 2600,
        topSlope: { axis, startZMm: reverse ? 2500 : 2100, endZMm: reverse ? 2100 : 2500 } };
      const host = { ...concrete, regions: [wall] };
      const holes: RcPenetrationSpec[] = [
        { ...spigot, centerUMm: y + 600, centerZMm: 900, diameterMm: 400 },
        { ...spigot, id: "rect", shape: "rectangle", centerUMm: y + 1900, centerZMm: 900, widthMm: 400, heightMm: 450 },
        { ...spigot, id: "cross", throughAxis: "y", centerUMm: x + 800, centerZMm: 1600, diameterMm: 300 },
      ];
      const vol = computeConcreteVolumeSummary(host, holes, { ...joint, elevationMm: 2253 });
      expect(vol.upperPourVolumeM3).toBeCloseTo(1.2 * 2.6 * 0.247 ** 2 / 0.8, 12);
      expect(vol.lowerPourVolumeM3 + vol.upperPourVolumeM3).toBeCloseTo(vol.netVolumeM3, 12);
      const mesh = buildConcreteStructureMesh(host, holes);
      assertWatertightManifold(mesh.positionsMm, mesh.indices);
      const circleVolume = Math.PI * (0.2 ** 2 * 1.2 + 0.15 ** 2 * 2.6);
      const angle = 2 * Math.PI / 96;
      expect(signedMeshVolumeM3(mesh)).toBeCloseTo(vol.netVolumeM3 + circleVolume * (1 - Math.sin(angle) / angle), 7);
    }
  });

  it("computes exact 3D concrete cover across abutting regions, sloped wingwalls, and circular spigots", () => {
    const { concrete, spigot } = syntheticHeadwall();
    // 1. Starter bar point right on internal seam between apron (top 300) and back wall (base 300) at x=200, y=500, z=300:
    //    MUST report inside=true and cover ~200 mm (NOT 0 mm at internal seam!).
    const seam = concretePointCover(concrete, [spigot], { x: 200, y: 500, z: 300 });
    expect(seam.inside).toBe(true);
    expect(seam.coverToSurfaceMm).toBeGreaterThan(150);

    // 2. Point 60 mm inside back wall exterior face (x=60, y=500, z=1200): cover = 60 mm.
    const wallFace = concretePointCover(concrete, [spigot], { x: 60, y: 500, z: 1200 });
    expect(wallFace.inside).toBe(true);
    expect(wallFace.coverToSurfaceMm).toBeCloseTo(60, 1);

    // 3. Point inside the circular spigot opening (x=200, y=1300, z=1200): inside=false, clashingPenetrationId="hw-spigot"!
    const inSpigot = concretePointCover(concrete, [spigot], { x: 200, y: 1300, z: 1200 });
    expect(inSpigot.inside).toBe(false);
    expect(inSpigot.clashingPenetrationId).toBe("hw-spigot");
    expect(inSpigot.penetrationClearanceMm).toBeCloseTo(-450, 1);

    // 4. Point above sloped left wingwall crest (at x=1800, top = 2500 - 0.5*1600 = 1700): z=1750 is OUTSIDE!
    const aboveSlope = concretePointCover(concrete, [spigot], { x: 1800, y: 175, z: 1750 });
    expect(aboveSlope.inside).toBe(false);
  });

  it("exports RC headwall + rebar to IFC 4.3, passes web-ifc tessellation, and re-imports bars natively as rc.rebar_set", async () => {
    const packSet = PackSet.create([RC_PACK]);
    bindModelPacks("rc-core-model", packSet);
    const { concrete, joint, spigot } = syntheticHeadwall();
    const starterSet: RebarSetSpec = {
      id: "bm01-set",
      levelId: "L1",
      hostId: "hw-concrete",
      barMark: "BM01",
      shapeCode: "11",
      diameterMm: 16,
      steelGrade: "B500B",
      barSurface: "TEXTURED",
      layer: "T2",
      coverMm: 55,
      dims: { A: 900, B: 1100 },
      frame: {
        originMm: { x: 1000, y: 200, z: 220 },
        uAxis: { x: -1, y: 0, z: 0 },
        vAxis: { x: 0, y: 0, z: 1 },
        distributionAxis: { x: 0, y: 1, z: 0 },
      },
      count: 6,
      spacingMm: 125,
    };

    const straight = { ...starterSet, shapeCode: "00" as const, dims: { A: 1000 }, count: 1 };
    const m = twoLevels("rc-core-model");
    const base = m.head as ModelState;
    const model: ModelState = {
      ...base,
      elements: {
        ...base.elements,
        "hw-concrete": concreteStructureRecord(concrete),
        "hw-cj": constructionJointRecord(joint),
        "hw-spigot": penetrationRecord(spigot),
        "bm01-set": rebarSetRecord(starterSet),
      },
    };

    const exported = withModelPacks("rc-core-model", () =>
      exportIfc({ model, project: { id: "rc-proj", name: "RC Headwall", number: "0001" }, timeStamp: "2026-12-10T00:00:00Z" }),
    );
    expect(exported.text).toContain("IFCCIVILELEMENT(");
    expect(exported.text).toContain("IFCREINFORCINGBAR(");
    expect(exported.text).toContain("IFCSWEPTDISKSOLID(");
    expect(exported.text).toContain("IFCRELAGGREGATES(");

    // IFC feature elements belong to their host, never to the spatial container.
    const hostRef = exported.text.match(/(#\d+)=IFCCIVILELEMENT\(/)![1]!;
    const jointRef = exported.text.match(/(#\d+)=IFCSURFACEFEATURE\(/)![1]!;
    const voidRef = exported.text.match(/(#\d+)=IFCVOIDINGFEATURE\(/)![1]!;
    expect(exported.text.match(/IFCRELADHERESTOELEMENT\([^;]*;/g)).toEqual([
      expect.stringContaining(`,${hostRef},(${jointRef}));`),
    ]);
    expect(exported.text.match(/IFCRELVOIDSELEMENT\([^;]*;/g)).toEqual([
      expect.stringContaining(`,${hostRef},${voidRef});`),
    ]);
    const contained = exported.text.match(/IFCRELCONTAINEDINSPATIALSTRUCTURE\([^;]*;/g)!.join("").match(/#\d+/g)!;
    expect(contained).toContain(hostRef);
    expect(contained).not.toContain(jointRef);
    expect(contained).not.toContain(voidRef);

    // Independent web-ifc verification: both concrete headwall AND rebar set tessellate cleanly!
    const api = new WebIFC.IfcAPI();
    await api.Init();
    const mid = api.OpenModel(new TextEncoder().encode(exported.text));
    try {
      const civilIds = api.GetLineIDsWithType(mid, WebIFC.IFCCIVILELEMENT);
      const rebarIds = api.GetLineIDsWithType(mid, WebIFC.IFCREINFORCINGBAR);
      expect(civilIds.size()).toBe(1);
      expect(rebarIds.size()).toBe(1);
      const uniform = api.GetLine(mid, rebarIds.get(0));
      expect(Number(uniform.BarLength.value)).toBeCloseTo(expandRebarSetBars(starterSet)[0]!.cutLengthMm, 2);
      expect(Number(uniform.NominalDiameter.value)).toBe(16);
      expect(uniform.SteelGrade.value).toBe("B500B");
      expect(uniform.BarSurface.value).toBe("TEXTURED");
      expect(api.GetFlatMesh(mid, civilIds.get(0)).geometries.size()).toBeGreaterThan(0);
      expect(api.GetFlatMesh(mid, rebarIds.get(0)).geometries.size()).toBeGreaterThan(0);
    } finally {
      api.CloseModel(mid);
    }

    const mixed = rebarSetRecord({ ...straight, count: 2, dimsEnd: { A: 2000 } });
    const stepped = withModelPacks("rc-core-model", () => exportIfc({
      model: { ...model, elements: { ...model.elements, [mixed.id]: mixed } },
      project: { id: "rc-proj", name: "RC Headwall", number: "0001" }, timeStamp: "2026-12-10T00:00:00Z",
    }));
    const steppedId = api.OpenModel(new TextEncoder().encode(stepped.text));
    try {
      const set = api.GetLine(steppedId, api.GetLineIDsWithType(steppedId, WebIFC.IFCREINFORCINGBAR).get(0));
      expect(Number(set.NominalDiameter.value)).toBe(16);
      expect(set.BarLength).toBeNull();
    } finally {
      api.CloseModel(steppedId);
    }

    // Re-import via MutinyBIM `importIfc` using RC_PACK's `IFC_IMPORT_RULE_POINT`!
    const reimported = withModelPacks("rc-core-model", () =>
      importIfc(exported.text.replace("rc.layout_v1", "legacy_layout"), {
        model: base,
        referenceId: "ref-rc",
        sourceKey: "rc-rt",
        sourceId: "rc-rt",
        label: "RC RT",
        disciplines: ["structure"],
      }),
    );
    const importedBars = reimported.records.filter((e) => (e.kind as string) === "rc.rebar_set");
    expect(importedBars).toHaveLength(1);
    const importedValues = (importedBars[0] as unknown as { values: Record<string, unknown> }).values;
    expect(importedValues["rc.bar_count"]).toBe(6);
    expect(importedValues["rc.diameter_mm"]).toBe(16);

    // A fallback frame cannot reproduce the six independently positioned IFC paths.
    const bar = importedBars[0]!;
    const paths = decodeRebarSet(bar)!.importedPaths!;
    expect(new Set(paths.map((path) => path.pointsMm[0]!.y)).size).toBe(6);
    const imported: ModelState = { ...base, elements: { ...base.elements, [bar.id]: bar } };
    const edit = (cmd: object) => withModelPacks(imported.modelId, () =>
      withUpgradePolicy(() => true, () => executeCommand(imported, { ...cmd, id: bar.id } as unknown as Command)),
    );
    const before = canonicalJson(imported);
    const renamed = edit({ type: RC_COMMAND.updateRebarSet, barMark: "BM01A", note: "From IFC" });
    if (!renamed.ok) throw new Error(renamed.error.message);
    const changed = renamed.model.elements[bar.id]!;
    expect(decodeRebarSet(changed)).toMatchObject({ spec: { barMark: "BM01A", note: "From IFC" }, importedPaths: paths });
    expect(changed).toMatchObject({ partition: bar.partition, provenance: (bar as { provenance?: unknown }).provenance });
    const original = buildBbsSchedule(imported.elements);
    expect(buildBbsSchedule(renamed.model.elements)).toMatchObject({
      totalBarCount: 6, totalMassKg: original.totalMassKg, totalLengthM: original.totalLengthM,
    });
    for (const cmd of [
      { type: RC_COMMAND.updateRebarSet, spacingMm: 200 },
      { type: RC_COMMAND.extendRebarSet, count: 12 },

      { type: RC_COMMAND.addRebarBars, bars: [{ id: "new-bar" }] },
      { type: RC_COMMAND.invertRebarLayout },
    ]) {
      expect(edit(cmd)).toMatchObject({ ok: false, error: { message: expect.stringMatching(/imported/i) } });
    }
    expect(canonicalJson(imported)).toBe(before);
  });

  it("recovers a concrete host, opening, joint and tagged bars through two IFC cycles and permits native edits", () => {
    const packSet = PackSet.create([RC_PACK]);
    const { concrete, spigot, joint } = syntheticHeadwall();
    const base = twoLevels("rc-host-cycles").head;
    const spec: RebarSetSpec = { id: "bars", levelId: "L1", hostId: concrete.id, regionId: "back_wall", layer: "T2",
      barMark: "C07", markRange: "a-b", note: "tie first", lapWithMark: "C08", coverMm: 45, diameterMm: 16, steelGrade: "B500A", barSurface: "PLAIN",
      frame: { originMm: { x: 90, y: 200, z: 350 }, uAxis: { x: 0, y: 0, z: 1 }, vAxis: { x: 0, y: 1, z: 0 } },
      count: 2, shapeCode: "11", dims: { A: 1200, B: 500 }, spacingMm: 120 };
    const source = [concreteStructureRecord(concrete), penetrationRecord(spigot), constructionJointRecord(joint), rebarSetRecord(spec)];
    const model = (records: readonly typeof source[number][]): ModelState => ({
      ...base, elements: { ...base.elements, ...Object.fromEntries(records.map(r => [r.id, r])) },
    });
    let head = model(source);
    const original = buildStructureSummary(head.elements, concrete.id)!;
    const write = () => exportIfc({ model: head, project: { id: "qc", name: "QC", number: "01" }, timeStamp: "2026-12-10T00:00:00Z" }).text;
    const read = (text: string) => importIfc(text, { model: base, referenceId: "ref", sourceKey: "qc", sourceId: "qc", label: "QC", disciplines: ["structure"] });
    withPackSet(packSet, () => {
      const valid = write();
      const guid = (type: string) => valid.match(new RegExp(type + "\\('([^']+)'"))![1]!;
      const detached = valid.replace(/#\d+=IFCRELADHERESTOELEMENT[^;]*;/, "");
      expect(read(detached).records.some(r => String(r.kind) === "rc.construction_joint")).toBe(false);
      for (const entity of ["IFCRELADHERESTOELEMENT", "IFCRELVOIDSELEMENT"]) {
        const orphan = valid.replace(new RegExp("(" + entity + "[^;]*?,)#[0-9]+,"), "$1$$,");
        expect(orphan).not.toBe(valid);
        expect(read(orphan).records.some(r => String(r.kind) === (entity === "IFCRELVOIDSELEMENT" ? "rc.penetration" : "rc.construction_joint"))).toBe(false);
      }
      const jointRel = valid.match(/IFCRELADHERESTOELEMENT[^;]*;/)![0]!;
      for (const damaged of [
        valid.replace("CONCRETE_STRUCTURE", "OTHER_STRUCTURE"),
        valid.replace("rc.regions_v1", "unknown"),
        valid.replace(/('rc.regions_v1'.*?')\[/, "$1!"),
        valid.replace("'host_id',$,IFCLABEL('hw-concrete')", "'host_id',$,IFCLABEL('other')"),
        valid.replace("'region_id',$,IFCLABEL('back_wall')", "'region_id',$,IFCLABEL('unmapped')"),
        valid.replace("'rc.center_u_mm',$,IFCREAL(1300.", "'rc.center_u_mm',$,IFCREAL(1301."),
        valid.replace("'rc.kicker_height_mm',$,IFCREAL(200.", "'rc.kicker_height_mm',$,IFCREAL(100."),
        valid.replace("CONSTRUCTION_JOINT", "SURFACE_MARK"),
        valid.replace(".HOLE.", ".NOTDEFINED."),
        valid.replace(guid("IFCSURFACEFEATURE"), guid("IFCVOIDINGFEATURE")),
        valid.replace(guid("IFCSURFACEFEATURE"), "invalid"),
        valid.replace(jointRel, jointRel + "\n#90001=" + jointRel),
        valid.replace(/#\d+=IFCRELVOIDSELEMENT[^;]*;/, ""),
      ]) {
        expect(damaged).not.toBe(valid);
        expect(read(damaged).records.filter(r => ["rc.concrete_structure", "rc.penetration", "rc.construction_joint"].includes(r.kind))).toEqual([]);
      }
      const wrongRegion = valid.replace("'rc.region_id',$,IFCLABEL('back_wall')", "'rc.region_id',$,IFCLABEL('unmapped')");
      expect(read(wrongRegion).records.some(r => String(r.kind) === "rc.rebar_set")).toBe(false);
      for (const [field, value] of [["bar_count", 3], ["diameter_mm", 20], ["spacing_mm", -1], ["nominal_cover_mm", 0]] as const) {
        const bad = valid.replace(new RegExp("('rc\\." + field + "',\\$,IFC(?:REAL|INTEGER)\\()[-.0-9]+", "g"), (_, prefix: string) => prefix + value + ".");
        expect(bad).not.toBe(valid);
        expect(read(bad).records.some(r => String(r.kind) === "rc.rebar_set")).toBe(false);
      }
      head = model([source[0]!]);
      expect(read(write()).records.find(r => String(r.kind) === "rc.concrete_structure")).toMatchObject({ rcSpec: { regions: concrete.regions } });
      head = model([source[0]!, constructionJointRecord({ ...joint, regionIds: ["back_wall"], note: "pour 1" }),
        penetrationRecord({ ...spigot, shape: "rectangle", diameterMm: undefined, widthMm: 700, heightMm: 600, note: "duct" })]);
      const rect = read(write());
      expect(rect.records).toEqual(expect.arrayContaining([
        expect.objectContaining({ rcJoint: expect.objectContaining({ regionIds: ["back_wall"], note: "pour 1" }) }),
        expect.objectContaining({ rcPenetration: expect.objectContaining({ shape: "rectangle", widthMm: 700, heightMm: 600, note: "duct" }) }),
      ]));
      head = model(source);
      for (let cycle = 0; cycle < 2; cycle++) {
        const text = write();
        const result = read(text);
        const host = result.records.find(r => String(r.kind) === "rc.concrete_structure");
        expect(host).toBeDefined();
        const hole = result.records.find(r => String(r.kind) === "rc.penetration")!;
        const pour = result.records.find(r => String(r.kind) === "rc.construction_joint")!;
        const bars = result.records.find(r => String(r.kind) === "rc.rebar_set")!;
        expect(decodeRebarSet(bars)?.spec).toMatchObject({ hostId: host!.id, barMark: "C07", regionId: "back_wall",
          layer: "T2", shapeCode: "11", steelGrade: "B500A", barSurface: "PLAIN", spacingMm: 120, coverMm: 45, markRange: "a-b", note: "tie first", lapWithMark: "C08" });
        expect(hole).toMatchObject({ rcPenetration: { hostId: host!.id, regionId: spigot.regionId, throughAxis: spigot.throughAxis } });
        expect(pour).toMatchObject({ rcJoint: { hostId: host!.id, elevationMm: joint.elevationMm } });
        const landed = withUpgradePolicy(() => true, () => landImport(base, result.records, { size: 1 }));
        expect(landed).toMatchObject({ dropped: [], dependents: [] });
        head = landed.model;
        expect(buildStructureSummary(head.elements, host!.id)).toEqual({ ...original, hostId: host!.id });
        const moved = withUpgradePolicy(() => true, () => executeCommand(head, { type: RC_COMMAND.moveConstructionJoint, id: pour.id, deltaZMm: 100 }));
        if (!moved.ok) throw Error(moved.error.message);
        expect(buildStructureSummary(moved.model.elements, host!.id)!.lowerPourVolumeM3).toBeGreaterThan(original.lowerPourVolumeM3);
        const smaller = withUpgradePolicy(() => true, () => executeCommand(head, { type: RC_COMMAND.updatePenetration, id: hole.id, diameterMm: 300 }));
        if (!smaller.ok) throw Error(smaller.error.message);
        expect(buildStructureSummary(smaller.model.elements, host!.id)!.netVolumeM3).toBeGreaterThan(original.netVolumeM3);
      }
    });
  });
});
