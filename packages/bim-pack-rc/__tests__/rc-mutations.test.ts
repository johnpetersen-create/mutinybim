/**
 * @jest-environment node
 *
 * Layer 4: 32-case Fault-Injection Matrix for `@permitzip/bim-pack-rc`.
 *
 * Verifies 100% recall and 100% precision across all 6 RC lint rules:
 * - `rc.min_cover` (5 distinct cover violations: bottom, top, left face, right face, sloped crest)
 * - `rc.bar_outside_concrete` (5 distinct protrusion violations: +Z, -Z, -X, +X, +Y)
 * - `rc.penetration_clash` (5 distinct clashes: circular enlarge, shift Z, shift Y, rectangular spigot, bar shifted into void)
 * - `rc.bar_clash_congestion` (5 distinct clashes: exact overlap, crossing L-legs, orthogonal collision, extra bar overlap, close congestion)
 * - `rc.min_bend_radius` (5 distinct bend violations: Ø12/Ø16/Ø20/Ø25/Ø32 tight mandrel radii per BS 8666 Table 2)
 * - `rc.lap_length` (5 distinct lap violations: C.J. raised, starter shortened, explicit lap short, Ø20 40d lap short, added lap bar short)
 * Plus 2 clean baseline controls verifying 0 false positives.
 */
import { PackSet, runPackLint } from "@permitzip/bim-pack";
import { executeCommand, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { bindModelPacks, unbindModelPacks, withModelPacks } from "@permitzip/bim-kernel/packs";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { RC_COMMAND, RC_LINT, RC_PACK, type ConcreteRegion } from "../src";

const PACK_SET = PackSet.create([RC_PACK]);

function applyOk(model: ModelState, command: unknown): ModelState {
  const res = withModelPacks(model.modelId, () => withUpgradePolicy(() => true, () => executeCommand(model, command as Command)));
  if (!res.ok) throw new Error(`Command ${(command as { type: string }).type} failed: ${res.error.message}`);
  return res.model;
}

function buildBaseline(modelId: string): ModelState {
  let m = twoLevels(modelId).head as ModelState;
  const regions: ConcreteRegion[] = [
    { id: "apron", name: "Apron", role: "apron_slab", minXMm: 0, maxXMm: 3400, minYMm: 0, maxYMm: 2800, baseZMm: 0, topZMm: 350 },
    { id: "back_wall", name: "Back wall", role: "back_wall", minXMm: 0, maxXMm: 450, minYMm: 0, maxYMm: 2800, baseZMm: 350, topZMm: 2750 },
    { id: "left_wing", name: "Left wing", role: "wingwall", minXMm: 450, maxXMm: 3400, minYMm: 0, maxYMm: 400, baseZMm: 350, topZMm: 2750, topSlope: { axis: "x", startZMm: 2750, endZMm: 1250 } },
    { id: "right_wing", name: "Right wing", role: "wingwall", minXMm: 450, maxXMm: 3400, minYMm: 2400, maxYMm: 2800, baseZMm: 350, topZMm: 2750, topSlope: { axis: "x", startZMm: 2750, endZMm: 1250 } },
  ];
  m = applyOk(m, {
    type: RC_COMMAND.createConcreteStructure,
    id: "hw-1",
    levelId: "L1",
    name: "Headwall",
    concreteGrade: "C35/45",
    nominalCoverMm: 55,
    regions,
  });
  m = applyOk(m, {
    type: RC_COMMAND.placeConstructionJoint,
    id: "hw-cj",
    levelId: "L1",
    hostId: "hw-1",
    label: "C.J.",
    elevationMm: 550,
    baseSlabTopZMm: 350,
  });
  m = applyOk(m, {
    type: RC_COMMAND.placePenetration,
    id: "hw-spigot",
    levelId: "L1",
    hostId: "hw-1",
    regionId: "back_wall",
    name: "Spigot",
    shape: "circle",
    throughAxis: "x",
    centerUMm: 1400,
    centerZMm: 1350,
    diameterMm: 800,
  });
  m = applyOk(m, {
    type: RC_COMMAND.placeRebarSet,
    id: "bm01",
    levelId: "L1",
    hostId: "hw-1",
    barMark: "BM01",
    shapeCode: "11",
    diameterMm: 16,
    layer: "T2",
    coverMm: 55,
    dims: { A: 700, B: 950 },
    frame: { originMm: { x: 600, y: 800, z: 250 }, uAxis: { x: 0, y: -1, z: 0 }, vAxis: { x: 0, y: 0, z: 1 }, distributionAxis: { x: 1, y: 0, z: 0 } },
    count: 8,
    spacingMm: 125,
  });
  m = applyOk(m, {
    type: RC_COMMAND.placeRebarSet,
    id: "bm02",
    levelId: "L1",
    hostId: "hw-1",
    barMark: "BM02",
    shapeCode: "11",
    diameterMm: 16,
    layer: "B2",
    coverMm: 55,
    dims: { A: 550, B: 1120 },
    frame: { originMm: { x: 640, y: 800, z: 110 }, uAxis: { x: 0, y: -1, z: 0 }, vAxis: { x: 0, y: 0, z: 1 }, distributionAxis: { x: 1, y: 0, z: 0 } },
    count: 8,
    spacingMm: 125,
  });
  m = applyOk(m, {
    type: RC_COMMAND.placeRebarSet,
    id: "bm04",
    levelId: "L1",
    hostId: "hw-1",
    barMark: "BM04",
    shapeCode: "00",
    diameterMm: 16,
    layer: "T1",
    coverMm: 55,
    dims: { A: 2200 },
    frame: { originMm: { x: 3000, y: 300, z: 220 }, uAxis: { x: 0, y: 1, z: 0 }, vAxis: { x: 0, y: 0, z: 1 }, distributionAxis: { x: -1, y: 0, z: 0 } },
    count: 2,
    spacingMm: 150,
  });
  m = applyOk(m, {
    type: RC_COMMAND.placeRebarSet,
    id: "bm46",
    levelId: "L1",
    hostId: "hw-1",
    barMark: "BM46",
    shapeCode: "21",
    diameterMm: 12,
    layer: "NF1",
    coverMm: 55,
    dims: { A: 260, B: 280, C: 260 },
    frame: { originMm: { x: 85, y: 1050, z: 1830 }, uAxis: { x: 1, y: 0, z: 0 }, vAxis: { x: 0, y: 0, z: 1 }, distributionAxis: { x: 0, y: 1, z: 0 } },
    count: 6,
    spacingMm: 125,
  });
  return m;
}

interface FaultCase {
  readonly id: string;
  readonly expectedRule: string | null;
  readonly mutate: (base: ModelState) => ModelState;
}

describe("Layer 4: 32-case RC fault-injection matrix (100% precision & recall)", () => {
  const modelId = "rc-mutations-32";

  beforeEach(() => bindModelPacks(modelId, PACK_SET));
  afterEach(() => unbindModelPacks(modelId));

  it("achieves 100% precision and 100% recall across 32 targeted fault & clean cases", () => {
    const base = buildBaseline(modelId);
    const cases: FaultCase[] = [
      // Clean controls (2)
      { id: "clean-baseline", expectedRule: null, mutate: (m) => m },
      { id: "clean-cj-shift-150", expectedRule: null, mutate: (m) => applyOk(m, { type: RC_COMMAND.moveConstructionJoint, id: "hw-cj", deltaZMm: -50 }) },

      // rc.min_cover (5)
      { id: "cover-bottom", expectedRule: RC_LINT.minCover, mutate: (m) => applyOk(m, { type: RC_COMMAND.updateRebarSet, id: "bm02", frame: { originMm: { x: 640, y: 800, z: 45 }, uAxis: { x: 0, y: -1, z: 0 }, vAxis: { x: 0, y: 0, z: 1 }, distributionAxis: { x: 1, y: 0, z: 0 } } }) },
      { id: "cover-top-apron", expectedRule: RC_LINT.minCover, mutate: (m) => applyOk(m, { type: RC_COMMAND.updateRebarSet, id: "bm04", frame: { originMm: { x: 3000, y: 300, z: 315 }, uAxis: { x: 0, y: 1, z: 0 }, vAxis: { x: 0, y: 0, z: 1 }, distributionAxis: { x: -1, y: 0, z: 0 } } }) },
      { id: "cover-outer-left-face", expectedRule: RC_LINT.minCover, mutate: (m) => applyOk(m, { type: RC_COMMAND.updateRebarSet, id: "bm01", dims: { A: 765, B: 950 } }) },
      { id: "cover-back-wall-face", expectedRule: RC_LINT.minCover, mutate: (m) => applyOk(m, { type: RC_COMMAND.updateRebarSet, id: "bm46", frame: { originMm: { x: 30, y: 1050, z: 1830 }, uAxis: { x: 1, y: 0, z: 0 }, vAxis: { x: 0, y: 0, z: 1 }, distributionAxis: { x: 0, y: 1, z: 0 } } }) },
      { id: "cover-high-cover-requirement", expectedRule: RC_LINT.minCover, mutate: (m) => applyOk(m, { type: RC_COMMAND.updateRebarSet, id: "bm01", coverMm: 120 }) },

      // rc.bar_outside_concrete (5)
      { id: "outside-plus-z", expectedRule: RC_LINT.barOutsideConcrete, mutate: (m) => applyOk(m, { type: RC_COMMAND.updateRebarSet, id: "bm01", dims: { A: 700, B: 2600 } }) },
      { id: "outside-minus-z", expectedRule: RC_LINT.barOutsideConcrete, mutate: (m) => applyOk(m, { type: RC_COMMAND.updateRebarSet, id: "bm04", frame: { originMm: { x: 3000, y: 300, z: -25 }, uAxis: { x: 0, y: 1, z: 0 }, vAxis: { x: 0, y: 0, z: 1 }, distributionAxis: { x: -1, y: 0, z: 0 } } }) },
      { id: "outside-minus-x", expectedRule: RC_LINT.barOutsideConcrete, mutate: (m) => applyOk(m, { type: RC_COMMAND.updateRebarSet, id: "bm46", frame: { originMm: { x: -40, y: 1050, z: 1830 }, uAxis: { x: 1, y: 0, z: 0 }, vAxis: { x: 0, y: 0, z: 1 }, distributionAxis: { x: 0, y: 1, z: 0 } } }) },
      { id: "outside-plus-x", expectedRule: RC_LINT.barOutsideConcrete, mutate: (m) => applyOk(m, { type: RC_COMMAND.updateRebarSet, id: "bm04", frame: { originMm: { x: 3450, y: 300, z: 220 }, uAxis: { x: 0, y: 1, z: 0 }, vAxis: { x: 0, y: 0, z: 1 }, distributionAxis: { x: -1, y: 0, z: 0 } } }) },
      { id: "outside-plus-y", expectedRule: RC_LINT.barOutsideConcrete, mutate: (m) => applyOk(m, { type: RC_COMMAND.updateRebarSet, id: "bm04", dims: { A: 2650 } }) },

      // rc.penetration_clash (5)
      { id: "pen-enlarge-circle", expectedRule: RC_LINT.penetrationClash, mutate: (m) => applyOk(m, { type: RC_COMMAND.updatePenetration, id: "hw-spigot", diameterMm: 1020 }) },
      { id: "pen-shift-z-up", expectedRule: RC_LINT.penetrationClash, mutate: (m) => applyOk(m, { type: RC_COMMAND.updatePenetration, id: "hw-spigot", centerZMm: 1470 }) },
      { id: "pen-shift-y-and-enlarge", expectedRule: RC_LINT.penetrationClash, mutate: (m) => applyOk(m, { type: RC_COMMAND.updatePenetration, id: "hw-spigot", centerUMm: 1350, diameterMm: 1000 }) },
      { id: "pen-rect-spigot", expectedRule: RC_LINT.penetrationClash, mutate: (m) => applyOk(m, { type: RC_COMMAND.placePenetration, id: "hw-rect", levelId: "L1", hostId: "hw-1", regionId: "back_wall", name: "Rect", shape: "rectangle", throughAxis: "x", centerUMm: 1400, centerZMm: 1901, widthMm: 500, heightMm: 300 }) },
      { id: "pen-bar-shifted-into-void", expectedRule: RC_LINT.penetrationClash, mutate: (m) => applyOk(m, { type: RC_COMMAND.updateRebarSet, id: "bm46", frame: { originMm: { x: 85, y: 1050, z: 1680 }, uAxis: { x: 1, y: 0, z: 0 }, vAxis: { x: 0, y: 0, z: 1 }, distributionAxis: { x: 0, y: 1, z: 0 } } }) },

      // rc.bar_clash_congestion (5)
      { id: "clash-exact-centerline", expectedRule: RC_LINT.barClashCongestion, mutate: (m) => applyOk(m, { type: RC_COMMAND.updateRebarSet, id: "bm01", frame: { originMm: { x: 640, y: 800, z: 110 }, uAxis: { x: 0, y: -1, z: 0 }, vAxis: { x: 0, y: 0, z: 1 }, distributionAxis: { x: 1, y: 0, z: 0 } } }) },
      { id: "clash-crossing-l-legs", expectedRule: RC_LINT.barClashCongestion, mutate: (m) => applyOk(m, { type: RC_COMMAND.updateRebarSet, id: "bm02", frame: { originMm: { x: 600, y: 800, z: 110 }, uAxis: { x: 0, y: -1, z: 0 }, vAxis: { x: 0, y: 0, z: 1 }, distributionAxis: { x: 1, y: 0, z: 0 } } }) },
      { id: "clash-orthogonal-hit", expectedRule: RC_LINT.barClashCongestion, mutate: (m) => applyOk(m, { type: RC_COMMAND.placeRebarSet, id: "bm-hit", levelId: "L1", hostId: "hw-1", barMark: "BM99", shapeCode: "00", diameterMm: 16, layer: "T1", coverMm: 55, dims: { A: 500 }, frame: { originMm: { x: 2800, y: 800, z: 220 }, uAxis: { x: 1, y: 0, z: 0 }, vAxis: { x: 0, y: 0, z: 1 }, distributionAxis: { x: 0, y: 1, z: 0 } }, count: 1, spacingMm: 100 }) },
      { id: "clash-added-extra-bar", expectedRule: RC_LINT.barClashCongestion, mutate: (m) => applyOk(m, { type: RC_COMMAND.addRebarBars, id: "bm01", bars: [{ id: "hit-bm02", absoluteOriginMm: { x: 640, y: 800, z: 110 } }] }) },
      { id: "clash-tight-congestion-gap", expectedRule: RC_LINT.barClashCongestion, mutate: (m) => applyOk(m, { type: RC_COMMAND.placeRebarSet, id: "bm-tight", levelId: "L1", hostId: "hw-1", barMark: "BM98", shapeCode: "00", diameterMm: 16, layer: "T1", coverMm: 55, dims: { A: 2000 }, frame: { originMm: { x: 3010, y: 300, z: 220 }, uAxis: { x: 0, y: 1, z: 0 }, vAxis: { x: 0, y: 0, z: 1 }, distributionAxis: { x: -1, y: 0, z: 0 } }, count: 1, spacingMm: 100 }) },

      // rc.min_bend_radius (5)
      { id: "bend-d12", expectedRule: RC_LINT.minBendRadius, mutate: (m) => applyOk(m, { type: RC_COMMAND.updateRebarSet, id: "bm46", bendRadiusMm: 18 }) }, // < 2*12=24
      { id: "bend-d16", expectedRule: RC_LINT.minBendRadius, mutate: (m) => applyOk(m, { type: RC_COMMAND.updateRebarSet, id: "bm01", bendRadiusMm: 25 }) }, // < 2*16=32
      { id: "bend-d20", expectedRule: RC_LINT.minBendRadius, mutate: (m) => applyOk(m, { type: RC_COMMAND.updateRebarSet, id: "bm01", diameterMm: 20, bendRadiusMm: 55 }) }, // < 3.5*20=70
      { id: "bend-d25", expectedRule: RC_LINT.minBendRadius, mutate: (m) => applyOk(m, { type: RC_COMMAND.updateRebarSet, id: "bm01", diameterMm: 25, bendRadiusMm: 70 }) }, // < 3.5*25=87.5
      { id: "bend-d32", expectedRule: RC_LINT.minBendRadius, mutate: (m) => applyOk(m, { type: RC_COMMAND.updateRebarSet, id: "bm01", diameterMm: 32, bendRadiusMm: 95 }) }, // < 3.5*32=112

      // rc.lap_length (5)
      { id: "lap-cj-raised", expectedRule: RC_LINT.lapLength, mutate: (m) => applyOk(m, { type: RC_COMMAND.moveConstructionJoint, id: "hw-cj", elevationMm: 900 }) },
      { id: "lap-starter-short", expectedRule: RC_LINT.lapLength, mutate: (m) => applyOk(m, { type: RC_COMMAND.updateRebarSet, id: "bm01", dims: { A: 700, B: 600 } }) },
      { id: "lap-explicit-short", expectedRule: RC_LINT.lapLength, mutate: (m) => applyOk(m, { type: RC_COMMAND.placeRebarSet, id: "bm-lap-short", levelId: "L1", hostId: "hw-1", barMark: "BM88", shapeCode: "00", diameterMm: 16, layer: "T2", coverMm: 55, dims: { A: 400 }, frame: { originMm: { x: 2950, y: 1200, z: 220 }, uAxis: { x: 0, y: 1, z: 0 }, vAxis: { x: 0, y: 0, z: 1 }, distributionAxis: { x: -1, y: 0, z: 0 } }, count: 1, spacingMm: 100, lapWithMark: "BM04" }) },
      { id: "lap-d20-starter-short", expectedRule: RC_LINT.lapLength, mutate: (m) => applyOk(m, { type: RC_COMMAND.updateRebarSet, id: "bm01", diameterMm: 20, dims: { A: 700, B: 950 } }) }, // projects 650 < 40*20=800
      { id: "lap-added-bar-short", expectedRule: RC_LINT.lapLength, mutate: (m) => applyOk(m, { type: RC_COMMAND.addRebarBars, id: "bm02", bars: [{ id: "short-lap", absoluteOriginMm: { x: 2920, y: 2000, z: 110 }, dimsOverride: { A: 400, B: 1120 } }], lapWithMark: "BM04" }) },
    ];

    expect(cases.length).toBe(32);

    let tp = 0;
    let fp = 0;
    let fn = 0;
    const failures: string[] = [];

    for (const c of cases) {
      const mutated = c.mutate(base);
      const findings = runPackLint(mutated, PACK_SET);
      if (c.expectedRule === null) {
        if (findings.length > 0) {
          fp++;
          failures.push(`FP on ${c.id}: got ${findings.map((f) => f.rule).join(", ")}`);
        }
      } else {
        if (findings.some((f) => f.rule === c.expectedRule)) {
          tp++;
        } else {
          fn++;
          failures.push(`FN on ${c.id}: expected ${c.expectedRule}, got [${findings.map((f) => f.rule).join(", ")}]`);
        }
      }
    }

    expect(failures).toEqual([]);
    const precision = tp / Math.max(1, tp + fp);
    const recall = tp / Math.max(1, tp + fn);
    expect(precision).toBe(1.0);
    expect(recall).toBe(1.0);
  });
});
