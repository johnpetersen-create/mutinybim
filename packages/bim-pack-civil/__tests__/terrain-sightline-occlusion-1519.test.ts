/** @jest-environment node */
import {
  asElementId,
  buildViewScene,
  DEFAULT_SETTINGS,
  elementsAabb,
  executeCommand,
  SIGHTLINE_EYE_HEIGHT_MM,
  sightlineSectionCommands,
  sightlineTableCommand,
  sightlineVisibility,
  withUpgradePolicy,
  type Command,
  type ModelState,
  type Revision,
} from "@permitzip/bim-kernel";
import { PackSet, withPackSet } from "@permitzip/bim-pack";
import { qty } from "@permitzip/bim-units";
import { CIVIL_PACK } from "../src/pack";
import { gradingSurfaceRecord, type GradingSurface, type SurfaceRole } from "../src/surfaces";

/**
 * Issue #1519: terrain (`civil.grading_surface`) blocks sightlines and is named
 * as the blocker, while placed parts continue to occlude normally.
 */

const M = 1000;
const lengthM = (m: number) => qty("length", m, "m");
const civilPackSet = PackSet.create([CIVIL_PACK]);

function runCmds(initial: ModelState, commands: readonly Command[]): ModelState {
  return withUpgradePolicy(() => true, () => {
    let cur = initial;
    for (const cmd of commands) {
      const res = executeCommand(cur, cmd);
      if (!res.ok) throw new Error(`${cmd.type} failed: ${res.error.code} — ${res.error.message}`);
      cur = { ...res.model, revision: (cur.revision + 1) as Revision };
    }
    return cur;
  });
}

function boxPartDef(name: string, widthMm: number, depthMm: number, heightMm: number) {
  return {
    familyName: "Equipment",
    typeName: name,
    source: { kind: "script" as const },
    category: "mechanical_equipment" as const,
    typeParams: [],
    instanceParams: [],
    typeValues: {},
    connectors: [],
    tagFields: [],
    symbol: [{
      kind: "rect" as const,
      center: [0, 0] as [number, number],
      size: [widthMm, depthMm] as [number, number],
    }],
    geometry: [{
      kind: "box" as const,
      center: [0, 0, heightMm / 2] as [number, number, number],
      size: [widthMm, depthMm, heightMm] as [number, number, number],
    }],
  };
}

function siteModel(): ModelState {
  const initial: ModelState = {
    modelId: "terrain-sightline-1519",
    revision: 0 as Revision,
    elements: {},
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
  return runCmds(initial, [
    { type: "create_level", levelId: "L1", name: "Grade", elevationMm: 0 },
    { type: "save_part_types", types: [{ typeId: "test:rtu", definition: boxPartDef("Test RTU", 2000, 2000, 2000) }] },
    { type: "place_part", partId: "rtu-1", typeId: "test:rtu", levelId: "L1", position: { x: 0, y: 20 * M }, offsetMm: 0, mark: "RTU-1" },
  ]);
}

function addSurface(
  model: ModelState,
  id: string,
  name: string,
  role: SurfaceRole,
  points: readonly { readonly id: string; readonly xM: number; readonly yM: number; readonly zM: number }[],
  faces: readonly { readonly a: number; readonly b: number; readonly c: number }[],
): ModelState {
  const surface: GradingSurface = {
    id,
    name,
    role,
    linearUnit: "m",
    sourceLinearUnit: "meter",
    points: points.map((p) => ({ id: p.id, easting: lengthM(p.xM), northing: lengthM(p.yM), elevation: lengthM(p.zM) })),
    faces,
  };
  const record = gradingSurfaceRecord(asElementId(id), surface, { levelId: "L1", levelName: "Grade" });
  return { ...model, elements: { ...model.elements, [record.id]: record } };
}

/** 3x3 TIN over x in [-10, 10] m, y in [5, 15] m; center ridge at y = 10 m raised to `ridgeM`, edges at `baseM`. */
function bermModel(ridgeM: number, baseM = 0, id = "gs-berm", name = "Site Berm", role: SurfaceRole = "proposed"): ModelState {
  const xs = [-10, 0, 10];
  const ys = [5, 10, 15];
  const points = ys.flatMap((yM, iy) => xs.map((xM, ix) => ({ id: `p${iy}-${ix}`, xM, yM, zM: iy === 1 ? ridgeM : baseM })));
  const idx = (ix: number, iy: number) => iy * 3 + ix;
  const faces = [0, 1].flatMap((iy) =>
    [0, 1].flatMap((ix) => {
      const a = idx(ix, iy);
      const b = idx(ix + 1, iy);
      const c = idx(ix + 1, iy + 1);
      const d = idx(ix, iy + 1);
      return [{ a, b, c }, { a, b: c, c: d }];
    }),
  );
  return addSurface(siteModel(), id, name, role, points, faces);
}

const EYE = { x: 0, y: 0, z: SIGHTLINE_EYE_HEIGHT_MM };

describe("terrain sightline occlusion (#1519)", () => {
  it("keeps sightlines visible over flat terrain at grade", () => {
    withPackSet(civilPackSet, () => {
      const model = bermModel(0, 0, "gs-flat", "Flat Grade");
      const report = sightlineVisibility(model, { eye: EYE, groundMm: 0, targets: ["rtu-1"] });
      expect(report.verdict).toBe("visible");
      expect(report.targets).toHaveLength(1);
      const target = report.targets[0]!;
      expect(target.verdict).toBe("visible");
      expect(target.visibleSamples).toBe(target.samples);
      expect(target.blockers).toEqual([]);
    });
  });

  it("hides a unit behind a 5 m high terrain berm and names the grading surface with hand-worked grazing and clearance", () => {
    withPackSet(civilPackSet, () => {
      const model = bermModel(5, 0, "gs-berm", "North Berm");
      const box = elementsAabb(model, ["rtu-1"], { solidOnly: true })!;
      const report = sightlineVisibility(model, { eye: EYE, groundMm: 0, targets: ["rtu-1"] });
      expect(report.verdict).toBe("hidden");
      const target = report.targets[0]!;
      expect(target.verdict).toBe("hidden");
      expect(target.visibleSamples).toBe(0);
      expect(target.blockers).toEqual([{ id: "gs-berm", samples: target.samples }]);

      const c = target.critical;
      expect(c.occluderId).toBe("gs-berm");
      expect(c.occluderLabel).toBe("North Berm");
      expect(c.grazing).not.toBeNull();
      expect(Math.abs(c.grazing!.y - 10 * M)).toBeLessThan(3);
      expect(Math.abs(c.grazing!.z - 5 * M)).toBeLessThan(3);
      // Hand-worked similar triangles from eye (y=0, z=1676.4) over ridge crest (y=10000, z=5000) to unit near edge (y=19000, z=2000).
      const expectedLineAtTarget = EYE.z + ((5 * M - EYE.z) * (box.min.y - EYE.y)) / (10 * M - EYE.y);
      const expectedClearance = expectedLineAtTarget - box.max.z;
      expect(c.clearanceMm!).toBeGreaterThan(0);
      expect(Math.abs(c.clearanceMm! - expectedClearance)).toBeLessThan(4);
    });
  });

  it("hides a unit behind a 5 m flat grading plateau without side skirts", () => {
    withPackSet(civilPackSet, () => {
      const model = addSurface(
        siteModel(),
        "gs-plateau",
        "Elevated Pad",
        "proposed",
        [
          { id: "p0", xM: -10, yM: 5, zM: 5 },
          { id: "p1", xM: 10, yM: 5, zM: 5 },
          { id: "p2", xM: 10, yM: 15, zM: 5 },
          { id: "p3", xM: -10, yM: 15, zM: 5 },
        ],
        [{ a: 0, b: 1, c: 2 }, { a: 0, b: 2, c: 3 }],
      );
      const box = elementsAabb(model, ["rtu-1"], { solidOnly: true })!;
      const report = sightlineVisibility(model, { eye: EYE, groundMm: 0, targets: ["rtu-1"] });
      expect(report.verdict).toBe("hidden");
      const target = report.targets[0]!;
      expect(target.blockers[0]?.id).toBe("gs-plateau");
      expect(target.critical.occluderId).toBe("gs-plateau");
      expect(target.critical.occluderLabel).toBe("Elevated Pad");
      expect(Math.abs(target.critical.grazing!.y - 5 * M)).toBeLessThan(3);
      expect(Math.abs(target.critical.grazing!.z - 5 * M)).toBeLessThan(1);
      const expectedLineAtTarget = EYE.z + ((5 * M - EYE.z) * (box.min.y - EYE.y)) / (5 * M - EYE.y);
      expect(Math.abs(target.critical.clearanceMm! - (expectedLineAtTarget - box.max.z))).toBeLessThan(4);
    });
  });

  it("reports partly_visible when a lower ridge screens only part of the target", () => {
    withPackSet(civilPackSet, () => {
      const model = bermModel(1.4, 0, "gs-ridge", "Low Ridge");
      const report = sightlineVisibility(model, { eye: EYE, groundMm: 0, targets: ["rtu-1"] });
      expect(report.verdict).toBe("partly_visible");
      const target = report.targets[0]!;
      expect(target.verdict).toBe("partly_visible");
      expect(target.visibleSamples).toBeGreaterThan(0);
      expect(target.visibleSamples).toBeLessThan(target.samples);
      expect(target.blockers[0]?.id).toBe("gs-ridge");
      expect(target.critical.occluderId).toBe("gs-ridge");
      expect(target.critical.occluderLabel).toBe("Low Ridge");
      expect(target.critical.clearanceMm!).toBeLessThan(0);
    });
  });

  it("restores visibility when the terrain surface is excluded via ignore", () => {
    withPackSet(civilPackSet, () => {
      const model = bermModel(5, 0, "gs-berm", "North Berm");
      const report = sightlineVisibility(model, { eye: EYE, groundMm: 0, targets: ["rtu-1"], ignore: ["gs-berm"] });
      expect(report.verdict).toBe("visible");
      expect(report.targets[0]!.blockers).toEqual([]);
      expect(report.targets[0]!.critical.occluderId).toBeNull();
    });
  });

  it("still blocks sightlines with placed parts and names the blocking part (regression check)", () => {
    withPackSet(civilPackSet, () => {
      const base = bermModel(0, 0, "gs-flat", "Flat Grade");
      const model = runCmds(base, [
        { type: "save_part_types", types: [{ typeId: "test:screen-unit", definition: boxPartDef("Screen Unit", 6000, 1500, 4000) }] },
        { type: "place_part", partId: "screen-1", typeId: "test:screen-unit", levelId: "L1", position: { x: 0, y: 10 * M }, offsetMm: 0, mark: "EQ-2" },
      ]);
      const report = sightlineVisibility(model, { eye: EYE, groundMm: 0, targets: ["rtu-1"] });
      expect(report.verdict).toBe("hidden");
      const target = report.targets[0]!;
      expect(target.blockers[0]?.id).toBe("screen-1");
      expect(target.critical.occluderId).toBe("screen-1");
      expect(target.critical.occluderLabel).toBe("Part EQ-2");
    });
  });

  it("measures a grading surface when it is itself a sightline target", () => {
    withPackSet(civilPackSet, () => {
      const model = bermModel(5, 0, "gs-berm", "North Berm");
      const report = sightlineVisibility(model, { eye: EYE, groundMm: 0, targets: ["gs-berm"] });
      expect(report.unmeasured).toEqual([]);
      expect(report.verdict).toBe("visible");
      expect(report.targets[0]?.id).toBe("gs-berm");
    });
  });

  it("ignores an existing hill where proposed grading cuts it flat in the completed phase", () => {
    withPackSet(civilPackSet, () => {
      const existingHill = bermModel(5, 0, "gs-existing", "Existing Hill", "existing");
      const proposedFlat = addSurface(
        existingHill,
        "gs-proposed",
        "Proposed Flat",
        "proposed",
        [
          { id: "p0", xM: -12, yM: 4, zM: 0 },
          { id: "p1", xM: 12, yM: 4, zM: 0 },
          { id: "p2", xM: 12, yM: 16, zM: 0 },
          { id: "p3", xM: -12, yM: 16, zM: 0 },
        ],
        [{ a: 0, b: 1, c: 2 }, { a: 0, b: 2, c: 3 }],
      );
      const report = sightlineVisibility(proposedFlat, { eye: EYE, groundMm: 0, targets: ["rtu-1"] });
      expect(report.verdict).toBe("visible");
      expect(report.targets[0]!.blockers).toEqual([]);
    });
  });

  it("cuts a sightline section and verdict table naming the blocking grading surface", () => {
    withPackSet(civilPackSet, () => {
      const model = bermModel(5, 0, "gs-berm", "North Berm");
      const report = sightlineVisibility(model, { eye: EYE, groundMm: 0, targets: ["rtu-1"] });
      const target = report.targets[0]!;
      const sectionCmds = sightlineSectionCommands(report, target, { viewId: "sec-berm", name: "Berm Sightline", label: "VP-1", targetLabel: "RTU-1", units: "metric" });
      const tableCmd = sightlineTableCommand("tbl-berm", "Terrain sightlines", [{ viewpoint: "VP-1", target: "RTU-1", result: target, groundMm: 0 }], "metric");
      const after = runCmds(model, [...sectionCmds, tableCmd]);
      const scene = buildViewScene(after, "sec-berm").scene;
      const notes = (scene.textBlocks ?? []).map((b) => b.itemId);
      expect(notes).toContain("sec-berm-grazing-label");
      const grazingNote = after.elements["sec-berm-grazing-label"];
      expect(grazingNote?.kind === "drawing_item" ? grazingNote.text : "").toContain("NORTH BERM");
      const rows = (after.elements["tbl-berm"] as { props?: { scheduleV2?: { source?: { rows?: Array<Record<string, unknown>> } } } }).props?.scheduleV2?.source?.rows;
      expect(rows?.[0]).toMatchObject({ verdict: "HIDDEN", screen: expect.objectContaining({ prefix: "North Berm, " }) });
    });
  });

  it("evaluates multi-viewpoint sightlines over a dense terrain TIN quickly via the surface grid", () => {
    withPackSet(civilPackSet, () => {
      const N = 35; // 2,450 triangles
      const points: Array<{ id: string; xM: number; yM: number; zM: number }> = [];
      for (let iy = 0; iy <= N; iy++) {
        for (let ix = 0; ix <= N; ix++) {
          const xM = -15 + (30 * ix) / N;
          const yM = 3 + (14 * iy) / N;
          const zM = Math.max(0, 5 * (1 - Math.abs(yM - 10) / 5));
          points.push({ id: `p${iy}-${ix}`, xM, yM, zM });
        }
      }
      const faces: Array<{ a: number; b: number; c: number }> = [];
      for (let iy = 0; iy < N; iy++) {
        for (let ix = 0; ix < N; ix++) {
          const a = iy * (N + 1) + ix;
          const b = a + 1;
          const c = a + (N + 1) + 1;
          const d = a + (N + 1);
          faces.push({ a, b, c }, { a, b: c, c: d });
        }
      }
      const model = addSurface(siteModel(), "gs-dense", "Dense Berm", "proposed", points, faces);
      // Warm cache on first viewpoint, then measure 8 additional viewpoints.
      const warm = sightlineVisibility(model, { eye: EYE, groundMm: 0, targets: ["rtu-1"] });
      expect(warm.verdict).toBe("hidden");
      const start = performance.now();
      for (let i = -3; i <= 4; i++) {
        const r = sightlineVisibility(model, { eye: { x: i * 1000, y: 0, z: SIGHTLINE_EYE_HEIGHT_MM }, groundMm: 0, targets: ["rtu-1"] });
        expect(r.verdict).toBe("hidden");
        expect(r.targets[0]?.critical.occluderId).toBe("gs-dense");
      }
      const elapsedMs = performance.now() - start;
      expect(elapsedMs).toBeLessThan(200);
    });
  });
});
