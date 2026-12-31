/**
 * @jest-environment node
 *
 * #2272 (Later Step 3) + #2291: `building.compareScanProgress(ctx, spec)` compares two dated point-cloud scans
 * (`beforeScan` and `afterScan`) over the same modeled walls, slabs, and ceilings by reusing `#4670`'s
 * `compareScanToSurfaces`, classifies progress honestly (`newly_present`, `newly_present_out_of_tolerance`,
 * `already_present`, `still_absent`, `removed_or_occluded`), preserves `#2261` recorded reasons, rolls up by
 * construction stage, and produces reviewable `proposedStatusUpdates` without ever auto-writing `installStatus`.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import {
  DEFAULT_SETTINGS,
  NO_RECORDED_REASON,
  asElementId,
  asRevision,
  executeCommand,
  readScanCloud,
  withUpgradePolicy,
  writeLas12,
  type Command,
  type InstallProgress,
  type ModelState,
  type ScanCloud,
  type ScanLink,
} from "@permitzip/bim-kernel";
import type { ScriptReads } from "@permitzip/bim-library";
import { PROTOCOL_FEATURES, SERVER_FEATURES, serverProtocol } from "@permitzip/bim-sync";
import {
  building,
  defineScript,
  modelSliceSchema,
  runScript,
  schedule,
  sliceModel,
  units,
  type CompareScanProgressReport,
  type ScriptOutput,
} from "../src";

installFirstPartyAddOns();

const allFeatures = [...new Set([...SERVER_FEATURES, ...Object.values(PROTOCOL_FEATURES), ...serverProtocol().features])];
const features = new Set<string>(allFeatures);
const withFeatures = <T>(fn: () => T): T => withUpgradePolicy((f) => features.has(f), fn);
const ACTOR = { id: "user-qc", name: "Field Reviewer", kind: "human" } as const;

function applyAll(initial: ModelState, commands: readonly Command[]): ModelState {
  let state = initial;
  for (const cmd of commands) {
    const res = withFeatures(() => executeCommand(state, cmd, { actor: ACTOR }));
    if (!res.ok) throw new Error(`Command ${cmd.type} failed: ${JSON.stringify(res.error)}`);
    state = res.model;
  }
  return state;
}

function seeded(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const noise = (sigma: number) => sigma * Math.sqrt(-2 * Math.log(Math.max(1e-9, 1 - next()))) * Math.cos(2 * Math.PI * next());
  return { next, noise };
}

function addWall(
  r: ReturnType<typeof seeded>,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  thicknessM: number,
  out: [number, number, number][],
) {
  const len = Math.hypot(x1 - x0, y1 - y0);
  const nx = -(y1 - y0) / len;
  const ny = (x1 - x0) / len;
  const zMax = 2.7;
  for (const side of [-thicknessM / 2, thicknessM / 2]) {
    for (let z = 0.2; z <= zMax - 0.2 + 1e-9; z += 0.2) {
      for (let s = 0; s <= len + 1e-9; s += 0.1) {
        const f = s / len;
        out.push([
          x0 + (x1 - x0) * f + nx * side + r.noise(0.0015),
          y0 + (y1 - y0) * f + ny * side + r.noise(0.0015),
          z + r.noise(0.0015),
        ]);
      }
    }
  }
}

function addPlane(
  r: ReturnType<typeof seeded>,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  zM: number,
  out: [number, number, number][],
) {
  for (let x = x0; x <= x1 + 1e-9; x += 0.2) {
    for (let y = y0; y <= y1 + 1e-9; y += 0.2) {
      out.push([x + r.noise(0.0015), y + r.noise(0.0015), zM + r.noise(0.0015)]);
    }
  }
}

interface Scenario {
  readonly model: ModelState;
  readonly beforeCloud: ScanCloud;
  readonly afterCloud: ScanCloud;
}

function buildScenario(): Scenario {
  const rBefore = seeded(2272301);
  const rAfter = seeded(2272302);
  const beforePts: [number, number, number][] = [];
  const afterPts: [number, number, number][] = [];

  // 1. w-already-installed: present in BOTH scans at y = 0, already recorded as "installed"
  addWall(rBefore, 0, 0, 5, 0, 0.2, beforePts);
  addWall(rAfter, 0, 0, 5, 0, 0.2, afterPts);

  // 2. w-already-shifted: present in BOTH scans at y = 4 m, shifts +45 mm in afterScan (deviationChanged = true!)
  addWall(rBefore, 0, 4, 5, 4, 0.2, beforePts);
  addWall(rAfter, 0, 4.045, 5, 4.045, 0.2, afterPts);

  // 3. w-new-ok: absent in beforeScan, built within tolerance at y = 8 m in afterScan -> newly_present -> PROPOSED!
  addWall(rAfter, 0, 8, 5, 8, 0.2, afterPts);

  // 4. w-new-already-inspected: absent in beforeScan, matched at y = 12 m in afterScan, BUT already recorded "inspected" -> SKIPPED!
  addWall(rAfter, 0, 12, 5, 12, 0.2, afterPts);

  // 5. w-new-oot: absent in beforeScan, built +65 mm off modeled y = 16 m in afterScan -> newly_present_out_of_tolerance -> NOT PROPOSED!
  addWall(rAfter, 0, 16.065, 5, 16.065, 0.2, afterPts);

  // 6. w-removed-occluded: present in beforeScan at y = 20 m, absent in afterScan -> removed_or_occluded -> NOT PROPOSED!
  addWall(rBefore, 0, 20, 5, 20, 0.2, beforePts);

  // 7. w-still-absent: modeled at y = 24 m, absent in BOTH scans -> still_absent -> NOT PROPOSED!

  // 8. w-low-coverage: modeled at y = 28 m (5 m long), only a tiny 0.3 m patch scanned in afterScan (< 0.1 coverage -> still_absent under default minCoverageRatio = 0.1)
  addWall(rAfter, 0, 28, 0.3, 28, 0.2, afterPts);

  // 9. slab-new-ok: x 0..5, y 0..3.5 at z = 0; absent in beforeScan, poured within tolerance in afterScan -> newly_present -> PROPOSED!
  addPlane(rAfter, 0.2, 0.2, 4.8, 3.3, 0, afterPts);

  // 10. ceil-already: x 0..5, y 0..3.5 at z = 2.7 m; present in both scans -> already_present
  addPlane(rBefore, 0.2, 0.2, 4.8, 3.3, 2.7, beforePts);
  addPlane(rAfter, 0.2, 0.2, 4.8, 3.3, 2.7, afterPts);

  const beforeLink: ScanLink = {
    id: "scan-may",
    label: "Site scan 2026-05-01",
    digest: `sha384:${"a".repeat(96)}`,
    format: "las",
    units: "m",
    basis: { kind: "file_origin" },
    synthetic: true,
  };
  const afterLink: ScanLink = {
    id: "scan-jun",
    label: "Site scan 2026-06-01",
    digest: `sha384:${"b".repeat(96)}`,
    format: "las",
    units: "m",
    basis: { kind: "file_origin" },
    synthetic: true,
  };

  const beforeCloud = readScanCloud(writeLas12(beforePts), beforeLink);
  const afterCloud = readScanCloud(writeLas12(afterPts), afterLink);

  const base: ModelState = {
    modelId: "scan-progress-model",
    revision: asRevision(0),
    elements: {},
    connections: [],
    settings: { ...DEFAULT_SETTINGS, unitSystem: "metric" },
  };
  const L1 = asElementId("L1");
  const L2 = asElementId("L2");

  const model = applyAll(base, [
    { type: "create_level", levelId: L1, name: "Level 1", elevationMm: 0 },
    { type: "create_level", levelId: L2, name: "Level 2", elevationMm: 3500 },
    { type: "create_element", elementId: asElementId("w-already-installed"), kind: "wall", levelId: L1, placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 5000, y: 0 } }, size: { thicknessMm: 200, heightMm: 2700 }, values: { mark: "W-01" } },
    { type: "create_element", elementId: asElementId("w-already-shifted"), kind: "wall", levelId: L1, placement: { kind: "line", start: { x: 0, y: 4000 }, end: { x: 5000, y: 4000 } }, size: { thicknessMm: 200, heightMm: 2700 }, values: { mark: "W-02" } },
    { type: "create_element", elementId: asElementId("w-new-ok"), kind: "wall", levelId: L1, placement: { kind: "line", start: { x: 0, y: 8000 }, end: { x: 5000, y: 8000 } }, size: { thicknessMm: 200, heightMm: 2700 }, values: { mark: "W-03" } },
    { type: "create_element", elementId: asElementId("w-new-already-inspected"), kind: "wall", levelId: L1, placement: { kind: "line", start: { x: 0, y: 12000 }, end: { x: 5000, y: 12000 } }, size: { thicknessMm: 200, heightMm: 2700 }, values: { mark: "W-04" } },
    { type: "create_element", elementId: asElementId("w-new-oot"), kind: "wall", levelId: L1, placement: { kind: "line", start: { x: 0, y: 16000 }, end: { x: 5000, y: 16000 } }, size: { thicknessMm: 200, heightMm: 2700 }, values: { mark: "W-05" } },
    { type: "create_element", elementId: asElementId("w-removed-occluded"), kind: "wall", levelId: L1, placement: { kind: "line", start: { x: 0, y: 20000 }, end: { x: 5000, y: 20000 } }, size: { thicknessMm: 200, heightMm: 2700 }, values: { mark: "W-06" } },
    { type: "create_element", elementId: asElementId("w-still-absent"), kind: "wall", levelId: L1, placement: { kind: "line", start: { x: 0, y: 24000 }, end: { x: 5000, y: 24000 } }, size: { thicknessMm: 200, heightMm: 2700 }, values: { mark: "W-07" } },
    { type: "create_element", elementId: asElementId("w-low-coverage"), kind: "wall", levelId: L1, placement: { kind: "line", start: { x: 0, y: 28000 }, end: { x: 5000, y: 28000 } }, size: { thicknessMm: 200, heightMm: 2700 }, values: { mark: "W-08" } },
    {
      type: "create_element",
      elementId: asElementId("slab-new-ok"),
      kind: "slab",
      levelId: L1,
      placement: {
        kind: "area",
        levelId: L1,
        outline: [
          { x: 0, y: 0 },
          { x: 5000, y: 0 },
          { x: 5000, y: 3500 },
          { x: 0, y: 3500 },
        ],
        offsetMm: 0,
        vertical: "top",
      },
      size: { thicknessMm: 200 },
      values: { mark: "S-01" },
    },
    {
      type: "create_ceiling",
      ceilings: [{
        ceilingId: asElementId("ceil-already"),
        levelId: L1,
        outline: [
          { x: 0, y: 0 },
          { x: 5000, y: 0 },
          { x: 5000, y: 3500 },
          { x: 0, y: 3500 },
        ],
        heightMm: 2700,
        form: "flat",
      }],
    },
    // Non-structural room element to verify explicit invalid elementIds refusal.
    {
      type: "create_space",
      spaces: [{
        spaceId: asElementId("rm-101"),
        levelId: L1,
        number: "101",
        name: "Lobby",
        outline: [
          { x: 0, y: 0 },
          { x: 5000, y: 0 },
          { x: 5000, y: 3500 },
          { x: 0, y: 3500 },
        ],
      }],
    },
    // Construction stages for stage rollup & schedule.progress verification
    {
      type: "add_construction_stage",
      stageId: "stg-structure",
      name: "Structure & Core",
      order: 1,
      plannedStart: "2026-04-15",
      plannedFinish: "2026-06-15",
    },
    {
      type: "add_construction_stage",
      stageId: "stg-partitions",
      name: "Interior Partitions",
      order: 2,
      plannedStart: "2026-05-15",
      plannedFinish: "2026-07-01",
    },
    {
      type: "set_construction_stage",
      stageId: "stg-structure",
      elementIds: ["w-already-installed", "w-already-shifted", "slab-new-ok"],
    },
    {
      type: "set_construction_stage",
      stageId: "stg-partitions",
      elementIds: [
        "w-new-ok",
        "w-new-already-inspected",
        "w-new-oot",
        "w-removed-occluded",
        "w-still-absent",
      ],
    },
    // Pre-existing install statuses (#2291)
    {
      type: "set_install_status",
      elementIds: ["w-already-installed"],
      status: "installed",
      on: "2026-04-28",
      by: "Crew A",
    },
    {
      type: "set_install_status",
      elementIds: ["w-new-already-inspected"],
      status: "installed",
      on: "2026-05-10",
      by: "Crew B",
    },
    {
      type: "set_install_status",
      elementIds: ["w-new-already-inspected"],
      status: "inspected",
      on: "2026-05-12",
      by: "Inspector J.",
    },
    // #2261 recorded reasons: field-verify question on w-new-oot and RFI question on w-still-absent
    {
      type: "add_question",
      questions: [{
        questionId: "q-oot-1",
        type: "field_verify",
        number: "FV-101",
        askOf: "Field Engineer",
        text: "Wall W-05 shifted 65 mm north to clear existing conduit bank.",
        anchor: { elementIds: [asElementId("w-new-oot")] },
      }],
    },
    {
      type: "add_question",
      questions: [{
        questionId: "q-delay-1",
        type: "rfi",
        number: "RFI-204",
        askOf: "MEP Coordinator",
        text: "Hold framing on W-07 until trunk duct clearance is confirmed.",
        anchor: { elementIds: [asElementId("w-still-absent")] },
      }],
    },
  ] as Command[]);

  return { model, beforeCloud, afterCloud };
}

async function runOn(
  model: ModelState,
  pointClouds: readonly ScanCloud[],
  reads: ScriptReads,
  fn: Parameters<typeof defineScript>[0]["run"],
): Promise<ScriptOutput> {
  const script = defineScript({ kind: "layout", reads, parameters: {}, run: fn });
  const slice = modelSliceSchema.parse(
    sliceModel(model, script.manifest.reads, [], allFeatures, {}, reads.pointClouds ? { pointClouds } : {}),
  );
  return (await withFeatures(() => runScript(script, { slice, values: {}, scriptHash: "sha256:scan-progress" }))) as ScriptOutput;
}

describe("building.compareScanProgress (#2272 later step 3 + #2291)", () => {
  const scenario = buildScenario();

  it("classifies all five states honestly, proposes updates ONLY for eligible newly_present elements, preserves #2261 reasons, and rolls up by stage", async () => {
    let report!: CompareScanProgressReport;
    const out = await runOn(
      scenario.model,
      [scenario.beforeCloud, scenario.afterCloud],
      { all: true, pointClouds: true },
      (ctx) => {
        report = building.compareScanProgress(ctx, {
          beforeScan: "scan-may",
          afterScan: "scan-jun",
          level: "Level 1",
          tolerance: units.mm(15),
          minCoverageRatio: 0.1,
        });
        ctx.report("Scan progress", report.counts);
      },
    );

    // Strictly read-only: NEVER emits commands or mutates installStatus.
    expect(out.kind === "edits" ? out.batches : []).toEqual([]);

    // Dates inferred from scan labels ("Site scan 2026-05-01" / "Site scan 2026-06-01")
    expect(report.beforeScan).toBe("scan-may");
    expect(report.afterScan).toBe("scan-jun");
    expect(report.beforeDate).toBe("2026-05-01");
    expect(report.afterDate).toBe("2026-06-01");
    expect(report.proposedStatus).toBe("installed");
    expect(report.toleranceMm).toBe(15);
    expect(report.minCoverageRatio).toBe(0.1);

    // Scope & caveats explicitly state read-only / never auto-writes installStatus / occlusion honesty.
    expect(report.scope).toMatch(/Never writes installStatus/i);
    expect(report.scope).toMatch(/schedule\.setInstallStatus/);
    expect(report.caveats.some((c) => /never writes installStatus/i.test(c))).toBe(true);
    expect(report.caveats.some((c) => /occlusion|scaffolding/i.test(c))).toBe(true);

    const byId = new Map(report.elements.map((e) => [e.elementId, e] as const));
    expect(report.counts.total).toBe(10);

    // 1. newly_present within tolerance & not_started -> PROPOSED
    const newWall = byId.get("w-new-ok")!;
    expect(newWall.classification).toBe("newly_present");
    expect(newWall.beforeStatus).toBe("unverified");
    expect(newWall.afterStatus).toBe("matches");
    expect(newWall.beforeSupportCount).toBe(0);
    expect(newWall.afterSupportCount).toBeGreaterThanOrEqual(50);
    expect(newWall.afterRmsMm).not.toBeNull();
    expect(newWall.afterRmsMm!).toBeLessThanOrEqual(15);
    expect(newWall.afterMaxDeviationMm).not.toBeNull();
    expect(newWall.installStatus).toBe("not_started");
    expect(newWall.stageId).toBe("stg-partitions");
    expect(newWall.stageName).toBe("Interior Partitions");

    const newSlab = byId.get("slab-new-ok")!;
    expect(newSlab.classification).toBe("newly_present");
    expect(newSlab.kind).toBe("slab");
    expect(newSlab.installStatus).toBe("not_started");
    expect(newSlab.stageId).toBe("stg-structure");

    // 2. newly_present within tolerance, BUT already "inspected" -> NOT proposed, skipped honestly!
    const alreadyInspected = byId.get("w-new-already-inspected")!;
    expect(alreadyInspected.classification).toBe("newly_present");
    expect(alreadyInspected.installStatus).toBe("inspected");

    // 3. newly_present_out_of_tolerance -> NEVER proposed, preserves #2261 field_verify reason!
    const newOot = byId.get("w-new-oot")!;
    expect(newOot.classification).toBe("newly_present_out_of_tolerance");
    expect(newOot.beforeStatus).toBe("unverified");
    expect(newOot.afterStatus).toBe("out_of_tolerance");
    expect(Math.abs(newOot.afterSignedOffsetMm!)).toBeGreaterThan(50);
    expect(newOot.hasRecordedReason).toBe(true);
    expect(newOot.reasonStatus).toBe("recorded");
    expect(newOot.reasonSummary).toContain("FV-101");

    // 4. already_present steady & already installed
    const alreadyInst = byId.get("w-already-installed")!;
    expect(alreadyInst.classification).toBe("already_present");
    expect(alreadyInst.installStatus).toBe("installed");
    expect(alreadyInst.deviationChanged).toBe(false);
    expect(Math.abs(alreadyInst.signedOffsetDeltaMm!)).toBeLessThan(10);

    // 5. already_present shifted +45 mm -> reports deviationDeltaMm / signedOffsetDeltaMm & NO_RECORDED_REASON!
    const shifted = byId.get("w-already-shifted")!;
    expect(shifted.classification).toBe("already_present");
    expect(shifted.beforeStatus).toBe("matches");
    expect(shifted.afterStatus).toBe("out_of_tolerance");
    expect(shifted.deviationChanged).toBe(true);
    expect(shifted.signedOffsetDeltaMm!).toBeGreaterThan(35);
    expect(shifted.deviationDeltaMm!).toBeGreaterThan(30);
    expect(shifted.reasonStatus).toBe(NO_RECORDED_REASON);

    // 6. already_present ceiling
    const ceil = byId.get("ceil-already")!;
    expect(ceil.classification).toBe("already_present");
    expect(ceil.kind).toBe("ceiling");
    expect(ceil.deviationChanged).toBe(false);

    // 7. removed_or_occluded -> honestly labelled, NOT proposed
    const removed = byId.get("w-removed-occluded")!;
    expect(removed.classification).toBe("removed_or_occluded");
    expect(removed.beforeStatus).toBe("matches");
    expect(removed.afterStatus).toBe("unverified");

    // 8. still_absent -> preserves #2261 delay RFI reason!
    const absent = byId.get("w-still-absent")!;
    expect(absent.classification).toBe("still_absent");
    expect(absent.hasRecordedReason).toBe(true);
    expect(absent.reasonStatus).toBe("recorded");
    expect(absent.reasonSummary).toContain("RFI-204");

    // 9. low coverage (< 0.1) gated to still_absent -> NOT falsely proposed!
    const lowCov = byId.get("w-low-coverage")!;
    expect(lowCov.classification).toBe("still_absent");
    expect(lowCov.afterSupportCount).toBeGreaterThan(0);
    expect(lowCov.afterCoverage).toBeLessThan(0.1);

    // Proposed updates ONLY contain eligible newly_present within tolerance: slab-new-ok and w-new-ok!
    const proposedIds = report.proposedStatusUpdates.map((u) => u.elementId).sort();
    expect(proposedIds).toEqual(["slab-new-ok", "w-new-ok"]);
    for (const u of report.proposedStatusUpdates) {
      expect(u.currentStatus).toBe("not_started");
      expect(u.proposedStatus).toBe("installed");
      expect(u.suggestedOn).toBe("2026-06-01");
      expect(u.evidence.beforeScanId).toBe("scan-may");
      expect(u.evidence.afterScanId).toBe("scan-jun");
      expect(u.evidence.afterSupportCount).toBeGreaterThanOrEqual(10);
      expect(u.evidence.afterRmsMm).toBeLessThanOrEqual(15);
    }

    // Skipped updates account for every remaining element with explicit reasons
    expect(report.proposedStatusUpdates.length + report.skippedForStatusUpdate.length).toBe(report.counts.total);
    const skippedById = new Map(report.skippedForStatusUpdate.map((s) => [s.elementId, s] as const));
    expect(skippedById.get("w-new-oot")?.reason).toMatch(/exceeds 15 mm tolerance/i);
    expect(skippedById.get("w-new-already-inspected")?.reason).toMatch(/already recorded as inspected/i);
    expect(skippedById.get("w-removed-occluded")?.reason).toMatch(/demolition\/removal from occlusion/i);
    expect(skippedById.get("w-already-installed")?.reason).toMatch(/already recorded as installed/i);

    // Counts check
    expect(report.counts).toEqual({
      total: 10,
      newlyPresent: 3, // w-new-ok, slab-new-ok, w-new-already-inspected
      newlyPresentOutOfTolerance: 1, // w-new-oot
      alreadyPresent: 3, // w-already-installed, w-already-shifted, ceil-already
      stillAbsent: 2, // w-still-absent, w-low-coverage
      removedOrOccluded: 1, // w-removed-occluded
      deviationChanged: 1, // w-already-shifted
      proposedUpdatesCount: 2,
      skippedUpdatesCount: 8,
    });

    // Stage rollup check (in stage sequence order: stg-structure -> stg-partitions)
    expect(report.byStage.map((s) => s.stageId)).toEqual(["stg-structure", "stg-partitions"]);
    const stgStruct = report.byStage[0]!;
    expect(stgStruct.stageName).toBe("Structure & Core");
    expect(stgStruct.plannedStart).toBe("2026-04-15");
    expect(stgStruct.plannedFinish).toBe("2026-06-15");
    expect(stgStruct.counts.newlyPresent).toBe(1);
    expect(stgStruct.counts.alreadyPresent).toBe(2);
    expect(stgStruct.proposedElementIds).toEqual(["slab-new-ok"]);

    const stgPart = report.byStage[1]!;
    expect(stgPart.stageName).toBe("Interior Partitions");
    expect(stgPart.counts.newlyPresent).toBe(2);
    expect(stgPart.counts.newlyPresentOutOfTolerance).toBe(1);
    expect(stgPart.counts.removedOrOccluded).toBe(1);
    expect(stgPart.counts.stillAbsent).toBe(1);
    expect(stgPart.proposedElementIds).toEqual(["w-new-ok"]);
  });

  it("supports scan resolution by unique label, explicit dates, kinds/elementIds filters, and lower minCoverageRatio", async () => {
    let report!: CompareScanProgressReport;
    await runOn(
      scenario.model,
      [scenario.beforeCloud, scenario.afterCloud],
      { all: true, pointClouds: true },
      (ctx) => {
        report = building.compareScanProgress(ctx, {
          beforeScan: "Site scan 2026-05-01",
          afterScan: "Site scan 2026-06-01",
          beforeDate: "2026-05-02",
          afterDate: "2026-06-03",
          kinds: ["wall"],
          elementIds: ["w-low-coverage", "w-new-ok"],
          minCoverageRatio: 0,
        });
        ctx.report("subset", report.counts);
      },
    );

    expect(report.beforeScan).toBe("scan-may");
    expect(report.afterScan).toBe("scan-jun");
    expect(report.beforeDate).toBe("2026-05-02");
    expect(report.afterDate).toBe("2026-06-03");
    expect(report.counts.total).toBe(2);
    // With minCoverageRatio: 0, even the 0.3 m patch qualifies if pointCount >= minPoints.
    expect(report.elements.find((e) => e.elementId === "w-low-coverage")?.classification).toBe("newly_present");
    expect(report.proposedStatusUpdates.map((u) => u.suggestedOn)).toEqual(["2026-06-03", "2026-06-03"]);
  });

  it("applies returned proposedStatusUpdates via schedule.setInstallStatus and advances schedule.progress end-to-end", async () => {
    let beforeProg!: InstallProgress;
    await runOn(scenario.model, [], { all: true }, (ctx) => {
      beforeProg = schedule.progress(ctx, { on: "2026-06-01" });
      ctx.report("before", beforeProg);
    });

    let proposedReport!: CompareScanProgressReport;
    const applyOut = await runOn(
      scenario.model,
      [scenario.beforeCloud, scenario.afterCloud],
      { all: true, pointClouds: true },
      (ctx) => {
        proposedReport = building.compareScanProgress(ctx, {
          beforeScan: "scan-may",
          afterScan: "scan-jun",
          level: "Level 1",
        });
        const ids = proposedReport.proposedStatusUpdates.map((u) => u.elementId);
        expect(ids.length).toBe(2);
        schedule.setInstallStatus(ctx, ids, {
          status: "installed",
          on: proposedReport.proposedStatusUpdates[0]!.suggestedOn!,
          by: "Field Reviewer",
        });
      },
    );

    const emittedCommands = applyOut.kind === "edits" ? applyOut.batches.flatMap((b) => b.commands) : [];
    expect(emittedCommands.length).toBe(1);
    expect(emittedCommands[0]?.type).toBe("set_install_status");

    const updatedModel = applyAll(scenario.model, emittedCommands);

    let afterProg!: InstallProgress;
    let rerunReport!: CompareScanProgressReport;
    await runOn(
      updatedModel,
      [scenario.beforeCloud, scenario.afterCloud],
      { all: true, pointClouds: true },
      (ctx) => {
        afterProg = schedule.progress(ctx, { on: "2026-06-01" });
        rerunReport = building.compareScanProgress(ctx, {
          beforeScan: "scan-may",
          afterScan: "scan-jun",
          level: "Level 1",
        });
        ctx.report("after", { afterProg, proposed: rerunReport.proposedStatusUpdates.length });
      },
    );

    const beforeStruct = beforeProg.stages.find((s) => s.stageId === "stg-structure")!;
    const afterStruct = afterProg.stages.find((s) => s.stageId === "stg-structure")!;
    expect(afterStruct.installed).toBe(beforeStruct.installed + 1);
    expect(afterStruct.percentByCount!).toBeGreaterThan(beforeStruct.percentByCount!);

    const beforePart = beforeProg.stages.find((s) => s.stageId === "stg-partitions")!;
    const afterPart = afterProg.stages.find((s) => s.stageId === "stg-partitions")!;
    expect(afterPart.installed).toBe(beforePart.installed + 1);
    expect(afterPart.percentByCount!).toBeGreaterThan(beforePart.percentByCount!);

    // Re-running compareScanProgress after applying proposals emits ZERO duplicate proposals!
    expect(rerunReport.proposedStatusUpdates).toEqual([]);
    expect(rerunReport.counts.proposedUpdatesCount).toBe(0);
  });

  it("fails closed on identical scans, missing scans, inverted dates, unknown options, and invalid parameters", async () => {
    const runFail = (fn: Parameters<typeof runOn>[3], reads: ScriptReads = { all: true, pointClouds: true }) =>
      runOn(scenario.model, [scenario.beforeCloud, scenario.afterCloud], reads, fn);

    // Missing pointClouds read declaration
    await expect(
      runFail(
        (ctx) => {
          building.compareScanProgress(ctx, { beforeScan: "scan-may", afterScan: "scan-jun" });
        },
        { all: true },
      ),
    ).rejects.toThrow(/pointClouds/i);

    // Identical scan id
    await expect(
      runFail((ctx) => {
        building.compareScanProgress(ctx, { beforeScan: "scan-may", afterScan: "scan-may" });
      }),
    ).rejects.toThrow(/same linked point cloud/i);

    // Same scan referenced by id vs label
    await expect(
      runFail((ctx) => {
        building.compareScanProgress(ctx, { beforeScan: "scan-may", afterScan: "Site scan 2026-05-01" });
      }),
    ).rejects.toThrow(/same linked point cloud/i);

    // Missing scan link
    await expect(
      runFail((ctx) => {
        building.compareScanProgress(ctx, { beforeScan: "scan-may", afterScan: "scan-missing" });
      }),
    ).rejects.toThrow(/no linked point cloud/i);

    // Chronologically inverted ISO dates
    await expect(
      runFail((ctx) => {
        building.compareScanProgress(ctx, {
          beforeScan: "scan-may",
          afterScan: "scan-jun",
          beforeDate: "2026-06-15",
          afterDate: "2026-05-01",
        });
      }),
    ).rejects.toThrow(/precedes beforeDate/i);

    // Unknown / misspelled option
    await expect(
      runFail((ctx) => {
        building.compareScanProgress(ctx, {
          beforeScan: "scan-may",
          afterScan: "scan-jun",
          minCoverage: 0.2,
        } as never);
      }),
    ).rejects.toThrow(/minCoverage/i);

    // Invalid minCoverageRatio
    await expect(
      runFail((ctx) => {
        building.compareScanProgress(ctx, {
          beforeScan: "scan-may",
          afterScan: "scan-jun",
          minCoverageRatio: 1.5,
        });
      }),
    ).rejects.toThrow(/minCoverageRatio/i);

    // Invalid proposedStatus
    await expect(
      runFail((ctx) => {
        building.compareScanProgress(ctx, {
          beforeScan: "scan-may",
          afterScan: "scan-jun",
          proposedStatus: "not_started" as never,
        });
      }),
    ).rejects.toThrow(/proposedStatus/i);

    // Unsupported element kind in elementIds
    await expect(
      runFail((ctx) => {
        building.compareScanProgress(ctx, {
          beforeScan: "scan-may",
          afterScan: "scan-jun",
          elementIds: ["rm-101"],
        });
      }),
    ).rejects.toThrow(/only wall, slab, and ceiling are supported/i);

    // Unknown kind in kinds
    await expect(
      runFail((ctx) => {
        building.compareScanProgress(ctx, {
          beforeScan: "scan-may",
          afterScan: "scan-jun",
          kinds: ["door" as never],
        });
      }),
    ).rejects.toThrow(/unknown kind/i);

    // searchBand < tolerance
    await expect(
      runFail((ctx) => {
        building.compareScanProgress(ctx, {
          beforeScan: "scan-may",
          afterScan: "scan-jun",
          tolerance: units.mm(50),
          searchBand: units.mm(25),
        });
      }),
    ).rejects.toThrow(/searchBand cannot be less than tolerance/i);
  });
});
