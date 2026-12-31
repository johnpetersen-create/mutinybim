// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Issue #319 Scope Item 2: End-to-end `bim-script` tests for:
 * - `civil.standardDetails`
 * - `civil.placeStandardDetail`
 * - `civil.standardNarratives`
 * - `civil.placeNarrativeBlock`
 * including live model-quantity binding, `"not modeled"` honesty,
 * fail-closed option validation, and Arch D Print Proof (`documents.proofSheet`).
 */
import {
  DEFAULT_SETTINGS,
  DETAIL_SOURCE_FEATURE,
  asRevision,
  commandSchema,
  executeCommand,
  withUpgradePolicy,
  type ModelState,
  type UnitSystem,
} from "@permitzip/bim-kernel";
import { CIVIL_DETAIL_IDS, CIVIL_NARRATIVE_IDS, NOT_MODELED_LABEL } from "@permitzip/bim-library";
import { civil, defineScript, documents, runScript, sliceModel, units, type ScriptContext } from "../src";

function baseModel(unitSystem: UnitSystem = "imperial"): ModelState {
  let model: ModelState = {
    modelId: "civil-detail-narrative-test",
    revision: asRevision(0),
    elements: {},
    connections: [],
    settings: { ...DEFAULT_SETTINGS, unitSystem },
  };
  const step = (cmd: Record<string, unknown> & { readonly type: string }) => {
    const res = executeCommand(model, commandSchema.parse(cmd));
    if (!res.ok) throw new Error(res.error.message);
    model = { ...res.model, revision: asRevision(model.revision + 1) };
  };
  step({ type: "create_level", levelId: "site-level", name: "Site", elevationMm: 0 });
  return model;
}

function modelWithSiteQuantities(unitSystem: UnitSystem = "imperial"): ModelState {
  const model = baseModel(unitSystem);
  const elements = { ...model.elements } as Record<string, unknown>;

  // 100 m x 50 m = 5,000 m² parcel
  elements["zone-parcel"] = {
    id: "zone-parcel",
    kind: "zone",
    name: "Site Parcel",
    purpose: "civil.parcel",
    spaceIds: [],
    bounds: {
      kind: "outline",
      levelId: "site-level",
      outline: [
        { x: 0, y: 0 },
        { x: 100_000, y: 0 },
        { x: 100_000, y: 50_000 },
        { x: 0, y: 50_000 },
      ],
    },
  };
  // 80 m x 40 m = 3,200 m² LOD
  elements["zone-lod"] = {
    id: "zone-lod",
    kind: "zone",
    name: "Limit of Disturbance",
    purpose: "civil.esc_lod",
    spaceIds: [],
    bounds: {
      kind: "outline",
      levelId: "site-level",
      outline: [
        { x: 10_000, y: 5_000 },
        { x: 90_000, y: 5_000 },
        { x: 90_000, y: 45_000 },
        { x: 10_000, y: 45_000 },
      ],
    },
  };
  // 40 m x 20 m = 800 m² pavement area
  elements["zone-pave"] = {
    id: "zone-pave",
    kind: "zone",
    name: "Parking Lot",
    purpose: "civil.pavement_area",
    spaceIds: [],
    bounds: {
      kind: "outline",
      levelId: "site-level",
      outline: [
        { x: 15_000, y: 10_000 },
        { x: 55_000, y: 10_000 },
        { x: 55_000, y: 30_000 },
        { x: 15_000, y: 30_000 },
      ],
    },
  };
  // 100 m perimeter silt fence feature line
  elements["fl-silt"] = {
    id: "fl-silt",
    kind: "civil.feature_line",
    name: "Downslope Silt Fence",
    role: "silt_fence",
    closed: false,
    vertices: [
      { xMm: 10_000, yMm: 5_000 },
      { xMm: 90_000, yMm: 5_000 },
      { xMm: 90_000, yMm: 25_000 },
    ],
  };
  // 60 m storm pipe run segment
  elements["sys-storm"] = {
    id: "sys-storm",
    kind: "mep_system",
    name: "Storm Drainage",
    systemKind: "civil.storm",
    domain: "pipe",
  };
  elements["pipe-storm-1"] = {
    id: "pipe-storm-1",
    kind: "run_segment",
    domain: "pipe",
    systemId: "sys-storm",
    levelId: "site-level",
    start: { x: 20_000, y: 15_000, z: -1_500 },
    end: { x: 80_000, y: 15_000, z: -1_800 },
    size: { shape: "pipe", nominalMm: 300, material: "pvc" },
    links: {},
    branches: [],
    flow: 0,
  };
  // 1 stabilized construction entrance part
  elements["part-ce-1"] = {
    id: "part-ce-1",
    kind: "part",
    typeId: "civil-esc-ce",
    classId: "civil.esc_construction_entrance",
    levelId: "site-level",
    position: { x: 10_000, y: 10_000, z: 0 },
    rotationDeg: 0,
    values: {},
  };

  return { ...model, elements: elements as ModelState["elements"] };
}

describe("Issue #319 — civil standard detail & narrative script-kit helpers", () => {
  it("lists and filters standard details and narratives purely, refusing unknown options", () => {
    expect(civil.standardDetails().length).toBe(12);
    expect(civil.standardDetails({ category: "pavement" }).length).toBe(3);
    expect(civil.standardDetails({ search: "hydrant" }).map((d) => d.id)).toEqual([
      CIVIL_DETAIL_IDS.hydrantValveBox,
    ]);
    expect(() => civil.standardDetails({ bogus: true } as unknown as Record<string, unknown>)).toThrow(/bogus/);
    expect(() => civil.standardDetails({ category: "roofing" as never })).toThrow(/category/);

    expect(civil.standardNarratives().length).toBe(5);
    expect(civil.standardNarratives({ category: "esc" }).length).toBe(2);
    expect(civil.standardNarratives({ kind: "table" }).length).toBe(2);
    expect(() => civil.standardNarratives({ bogus: true } as unknown as Record<string, unknown>)).toThrow(/bogus/);
  });

  it("places multiple parameterized civil details and narratives on Arch D sheets with clean Print Proof (0 collisions, 0 overhang, 0 overflow)", async () => {
    const model = modelWithSiteQuantities("imperial");
    let captured: Record<string, any> | undefined;
    const script = defineScript({
      kind: "layout",
      reads: { all: true },
      parameters: {},
      run(ctx) {
        // Sheet 1: Civil Standard Details (Arch D: 914.4 x 609.6 mm; drawing area ~790 x 560 mm)
        const dtlSheet = documents.sheet(ctx, {
          number: "C-501",
          name: "Civil Standard Details",
          discipline: "civil",
        });

        const curb = civil.placeStandardDetail(
          ctx,
          dtlSheet,
          { x: units.mm(30), y: units.mm(30) },
          CIVIL_DETAIL_IDS.curbAndGutter,
          { parameters: { curbHeightMm: units.in(6), gutterWidthMm: units.in(24) } },
        );
        const trench = civil.placeStandardDetail(
          ctx,
          dtlSheet,
          { x: units.mm(30 + curb.paperWidthMm + 30), y: units.mm(30) },
          CIVIL_DETAIL_IDS.utilityTrenchBedding,
          { parameters: { pipeDiameterMm: units.in(12), coverDepthMm: units.ft(4) } },
        );
        const silt = civil.placeStandardDetail(
          ctx,
          dtlSheet,
          { x: units.mm(30), y: units.mm(30 + Math.max(curb.paperHeightMm, trench.paperHeightMm) + 45) },
          CIVIL_DETAIL_IDS.escSiltFence,
          { parameters: { fabricHeightMm: units.in(30) } },
        );
        const bollard = civil.placeStandardDetail(
          ctx,
          dtlSheet,
          { x: units.mm(30 + silt.paperWidthMm + 30), y: units.mm(30 + Math.max(curb.paperHeightMm, trench.paperHeightMm) + 45) },
          CIVIL_DETAIL_IDS.bollard,
        );

        const curbState = documents.placedDetailState(ctx, curb.viewId);
        const dtlProof = documents.proofSheet(ctx, dtlSheet);

        // Sheet 2: Civil Notes, E&SC Sequence, Seeding Table & Certification Block
        const noteSheet = documents.sheet(ctx, {
          number: "C-002",
          name: "Civil Notes & E&SC Specifications",
          discipline: "civil",
        });

        const escSeq = civil.placeNarrativeBlock(
          ctx,
          noteSheet,
          { x: units.mm(25), y: units.mm(25) },
          CIVIL_NARRATIVE_IDS.escSequence,
          { width: units.mm(360), columns: 3 },
        );
        const utilNotes = civil.placeNarrativeBlock(
          ctx,
          noteSheet,
          { x: units.mm(405), y: units.mm(25) },
          CIVIL_NARRATIVE_IDS.utilityNotes,
          { width: units.mm(360), columns: 3 },
        );
        const seeding = civil.placeNarrativeBlock(
          ctx,
          noteSheet,
          { x: units.mm(25), y: units.mm(310) },
          CIVIL_NARRATIVE_IDS.escSeedingTable,
        );
        const cert = civil.placeNarrativeBlock(
          ctx,
          noteSheet,
          { x: units.mm(405), y: units.mm(310) },
          CIVIL_NARRATIVE_IDS.certificationBlock,
          { projectName: "Synthetic Site Test", preparedBy: "Test Civil Group" },
        );

        const noteProof = documents.proofSheet(ctx, noteSheet);

        captured = {
          curb,
          trench,
          silt,
          bollard,
          curbState,
          dtlProof,
          escSeq,
          utilNotes,
          seeding,
          cert,
          noteProof,
        };
        ctx.report("results", captured);
      },
    });

    const res = await withUpgradePolicy(
      () => true,
      () =>
        runScript(script, {
          slice: sliceModel(model, script.manifest.reads, [], [DETAIL_SOURCE_FEATURE]),
          values: {},
          scriptHash: "sha256:civil-detail-narrative-kit",
        }),
    );
    expect(res.kind).toBe("edits");
    if (res.kind !== "edits" || !captured) return;
    const data = captured;

    // Detail provenance and dimensions
    expect(data.curb.detailId).toBe(CIVIL_DETAIL_IDS.curbAndGutter);
    expect(data.curb.revision).toBe(1);
    expect(data.curb.itemCount).toBeGreaterThanOrEqual(8);
    expect(data.curb.paperWidthMm).toBeGreaterThan(20);
    expect(data.curbState.state).toBe("unchanged");
    expect(data.curbState.source.itemId).toBe(CIVIL_DETAIL_IDS.curbAndGutter);

    // Detail sheet Print Proof: 0 collisions, 0 overhang, 0 overflow!
    const dtlHardIssues = data.dtlProof.findings.filter((f: { kind: string }) =>
      ["collision", "overhang", "note_overhang", "overflow", "truncated"].includes(f.kind),
    );
    expect(dtlHardIssues).toEqual([]);

    // Narrative live quantity binding (storm pipe ~197 LF, LOD ~0.79 ac, silt fence ~328 LF, CE 1 EA)
    const escBound = new Map<string, any>(data.escSeq.boundQuantities.map((q: any) => [q.key, q]));
    expect(escBound.get("disturbedAreaM2").modeled).toBe(true);
    expect(escBound.get("disturbedAreaM2").formatted).toContain("0.79 ac");
    expect(escBound.get("siltFenceLengthM").modeled).toBe(true);
    expect(escBound.get("siltFenceLengthM").formatted).toContain("328 LF");
    expect(escBound.get("constructionEntranceCount").formatted).toBe("1 EA");
    expect(escBound.get("inletProtectionCount").modeled).toBe(false);
    expect(escBound.get("inletProtectionCount").formatted).toBe(NOT_MODELED_LABEL);

    const utilBound = new Map<string, any>(data.utilNotes.boundQuantities.map((q: any) => [q.key, q]));
    expect(utilBound.get("stormPipeLengthM").modeled).toBe(true);
    expect(utilBound.get("stormPipeLengthM").formatted).toContain("197 LF");
    expect(utilBound.get("sanitaryPipeLengthM").modeled).toBe(false);
    expect(utilBound.get("sanitaryPipeLengthM").formatted).toBe(NOT_MODELED_LABEL);

    // Narrative sheet Print Proof: 0 collisions, 0 overhang, 0 overflow!
    const noteHardIssues = data.noteProof.findings.filter((f: { kind: string }) =>
      ["collision", "overhang", "note_overhang", "overflow", "truncated"].includes(f.kind),
    );
    expect(noteHardIssues).toEqual([]);
  });

  it("reports 'not modeled' honestly on an empty model and rejects invalid options upfront before touching the model", async () => {
    const stubCtx = { edit: jest.fn(), id: () => "x", report: jest.fn() } as unknown as ScriptContext;
    const at = { x: units.mm(25), y: units.mm(25) };

    expect(() =>
      civil.placeStandardDetail(stubCtx, "C-501", at, CIVIL_DETAIL_IDS.bollard, { scal: 16 } as never),
    ).toThrow(/"scal".*"scale"/);
    expect(() =>
      civil.placeNarrativeBlock(stubCtx, "C-002", at, CIVIL_NARRATIVE_IDS.generalNotes, { colums: 3 } as never),
    ).toThrow(/"colums".*"columns"/);
    expect(() =>
      civil.placeNarrativeBlock(stubCtx, "C-002", at, CIVIL_NARRATIVE_IDS.generalNotes, {
        quantities: { disturbedAreaM2: -10 },
      }),
    ).toThrow(/non-negative/);
    expect(stubCtx.edit).not.toHaveBeenCalled();

    // Empty model -> every bound quantity explicitly says "not modeled"
    const empty = baseModel("metric");
    let emptyPlaced: { readonly boundQuantities: readonly { readonly modeled: boolean; readonly formatted: string }[] } | undefined;
    const script = defineScript({
      kind: "layout",
      reads: { all: true },
      parameters: {},
      run(ctx) {
        const sheet = documents.sheet(ctx, { number: "C-001", name: "General Notes", discipline: "civil" });
        const placed = civil.placeNarrativeBlock(
          ctx,
          sheet,
          { x: units.mm(25), y: units.mm(25) },
          CIVIL_NARRATIVE_IDS.generalNotes,
        );
        emptyPlaced = placed;
        ctx.report("empty", placed);
      },
    });
    const res = await runScript(script, {
      slice: sliceModel(empty, script.manifest.reads),
      values: {},
      scriptHash: "sha256:civil-empty-narrative",
    });
    expect(res.kind).toBe("edits");
    if (res.kind !== "edits" || !emptyPlaced) return;
    const placed = emptyPlaced;
    expect(placed.boundQuantities.length).toBeGreaterThan(0);
    expect(placed.boundQuantities.every((q) => !q.modeled && q.formatted === NOT_MODELED_LABEL)).toBe(true);
  });

  it("places all 12 parametric civil standard details across Arch D sheets with zero Print Proof collisions, overhang, or overflow", async () => {
    const model = baseModel("imperial");
    const proofs: Array<{ sheet: string; hardIssues: unknown[] }> = [];
    const script = defineScript({
      kind: "layout",
      reads: { all: true },
      parameters: {},
      run(ctx) {
        const allIds = civil.standardDetails().map((d) => d.id);
        expect(allIds).toHaveLength(12);
        // Lay out 4 details per Arch D sheet in a 2x2 grid
        for (let sheetIdx = 0; sheetIdx < 3; sheetIdx++) {
          const sheetNo = `C-50${sheetIdx + 1}`;
          const sheet = documents.sheet(ctx, {
            number: sheetNo,
            name: `Civil Standard Details ${sheetIdx + 1}`,
            discipline: "civil",
          });
          const batch = allIds.slice(sheetIdx * 4, sheetIdx * 4 + 4);
          const p0 = civil.placeStandardDetail(ctx, sheet, { x: units.mm(25), y: units.mm(25) }, batch[0]!);
          const p1 = civil.placeStandardDetail(ctx, sheet, { x: units.mm(25 + p0.paperWidthMm + 30), y: units.mm(25) }, batch[1]!);
          const row2Y = 25 + Math.max(p0.paperHeightMm, p1.paperHeightMm) + 45;
          const p2 = civil.placeStandardDetail(ctx, sheet, { x: units.mm(25), y: units.mm(row2Y) }, batch[2]!);
          civil.placeStandardDetail(ctx, sheet, { x: units.mm(25 + p2.paperWidthMm + 30), y: units.mm(row2Y) }, batch[3]!);

          const proof = documents.proofSheet(ctx, sheet);
          const hardIssues = proof.findings.filter((f) =>
            ["collision", "overhang", "note_overhang", "overflow", "truncated"].includes(f.kind),
          );
          proofs.push({ sheet: sheetNo, hardIssues });
        }
      },
    });

    const res = await withUpgradePolicy(
      () => true,
      () =>
        runScript(script, {
          slice: sliceModel(model, script.manifest.reads, [], [DETAIL_SOURCE_FEATURE]),
          values: {},
          scriptHash: "sha256:all-12-civil-details-proof",
        }),
    );
    expect(res.kind).toBe("edits");
    expect(proofs).toHaveLength(3);
    for (const p of proofs) {
      expect(p.hardIssues).toEqual([]);
    }
  });
});
