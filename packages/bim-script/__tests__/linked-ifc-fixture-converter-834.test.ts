import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import {
  DEFAULT_SETTINGS,
  ELEMENTS_LINKED_COPY_FEATURE,
  PARTS_LINKED_COPY_FEATURE,
  PARTS_LINKED_WALL_FACE_FEATURE,
  PARTS_LINKED_WALL_FRONT_FEATURE,
  asRevision,
  executeCommand,
  referenceDisplayPreset,
  withUpgradePolicy,
  type BimElement,
  type LinkedSurfaceSource,
  type ModelState,
  type PartInstance,
  type ViewElement,
} from "@permitzip/bim-kernel";
import { DEFAULT_LINT_CONFIG, LintEngine, type LinkedModelIndex } from "@permitzip/bim-lint";
import convertFixturesExample from "../examples/linked-ifc-convert-fixtures";
import {
  defineScript,
  documents,
  equipment,
  ifc,
  kitDeclarations,
  modelSliceSchema,
  runScript,
  searchReference,
  sliceModel,
  units,
} from "../src";

const LINKED_FEATURES = [
  "elements:core",
  ELEMENTS_LINKED_COPY_FEATURE,
  PARTS_LINKED_COPY_FEATURE,
  PARTS_LINKED_WALL_FACE_FEATURE,
  PARTS_LINKED_WALL_FRONT_FEATURE,
  "views:linked_hidden_elements",
];

function baseModel(): ModelState {
  const els = [
    { id: "L1", version: 1, authoredRev: {}, kind: "level", name: "Level 1", elevationMm: 0 },
    {
      id: "V-PLAN-1",
      version: 1,
      authoredRev: {},
      kind: "view",
      name: "Level 1 Plumbing & Power",
      viewType: "floor_plan",
      props: { level: "L1", discipline: "plumbing", scale: 48 },
    },
  ] as unknown as BimElement[];
  return {
    modelId: "linked-ifc-834-test",
    revision: asRevision(1),
    elements: Object.fromEntries(els.map((e) => [e.id, e])),
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
}

const ARCH_V1: LinkedSurfaceSource = {
  linkId: "arch-bg",
  modelId: "arch-v1",
  label: "Architecture.ifc",
  revision: "v1",
  discipline: "architecture",
  elements: [
    // North wall running along Y = 4000 (faces at Y = 3900 and Y = 4100)
    {
      globalId: "wall-north",
      name: "North Partition",
      ifcClass: "IfcWallStandardCase",
      kind: "wall",
      box: [0, 3900, 0, 8000, 4100, 3600],
      wallCuts: [{ zMm: 1200, segments: [0, 3900, 8000, 3900, 0, 4100, 8000, 4100] }],
    },
    // Angled 45° wall from (6000, 0) to (8000, 2000), 200 mm thick
    {
      globalId: "wall-angled",
      name: "Angled Corridor Wall",
      ifcClass: "IfcWallStandardCase",
      kind: "wall",
      box: [5929, -71, 0, 8071, 2071, 3600],
      hull: [5929.3, 70.7, 6070.7, -70.7, 8070.7, 1929.3, 7929.3, 2070.7],
    },
    // Floor-mounted WC near north wall
    {
      globalId: "fix-wc-1",
      name: "Water Closet 101",
      ifcClass: "IfcSanitaryTerminal",
      typeName: "Water Closet - Floor Mounted",
      kind: "mep",
      box: [1200, 3400, 0, 1600, 3850, 750],
      hull: [1200, 3400, 1600, 3400, 1600, 3850, 1200, 3850],
    },
    // Wall-mounted lavatory near north wall
    {
      globalId: "fix-lav-1",
      name: "Lavatory 101",
      ifcClass: "IfcSanitaryTerminal",
      typeName: "Lavatory - Wall Hung",
      kind: "mep",
      box: [2600, 3450, 850, 3100, 3880, 1050],
      hull: [2600, 3450, 3100, 3450, 3100, 3880, 2600, 3880],
    },
    // 2x4 ceiling light fixture (long axis along X -> 0°)
    {
      globalId: "fix-lt-1",
      name: "Troffer 101",
      ifcClass: "IfcLightFixture",
      typeName: "2x4 LED Troffer",
      kind: "mep",
      box: [2000, 1800, 2700, 3200, 2400, 2800],
      hull: [2000, 1800, 3200, 1800, 3200, 2400, 2000, 2400],
    },
    // Receptacle near north wall
    {
      globalId: "fix-rec-1",
      name: "Duplex Receptacle 101",
      ifcClass: "IfcOutlet",
      typeName: "Duplex 20A",
      kind: "mep",
      box: [4500, 3800, 450, 4600, 3900, 560],
    },
    // Secondary fixture that will be removed in v2
    {
      globalId: "fix-lt-2",
      name: "Troffer 102",
      ifcClass: "IfcLightFixture",
      typeName: "2x4 LED Troffer",
      kind: "mep",
      box: [5000, 1800, 2700, 6200, 2400, 2800],
      hull: [5000, 1800, 6200, 1800, 6200, 2400, 5000, 2400],
    },
  ],
};

function applyOutput(model: ModelState, output: Awaited<ReturnType<typeof runScript>>): ModelState {
  if (output.kind !== "edits") throw new Error(`Expected edits, got ${output.kind}`);
  let next = model;
  for (const batch of output.batches) {
    const res = withUpgradePolicy(() => true, () => executeCommand(next, batch));
    if (!res.ok) throw new Error(`${batch.type}: ${res.error.message}`);
    next = res.model;
  }
  return next;
}

function asLintLinked(source: LinkedSurfaceSource): LinkedModelIndex {
  return {
    modelId: source.modelId,
    ...(source.linkId ? { linkId: source.linkId } : {}),
    label: source.label,
    discipline: "architecture" as const,
    storeys: source.storeys ?? [],
    elements: source.elements.map((e) => ({
      ...e,
      storey: e.storey ?? null,
      kind: e.kind as LinkedModelIndex["elements"][number]["kind"],
    })),
  };
}

function runLinkedCopyLint(model: ModelState, source: LinkedSurfaceSource) {
  const engine = new LintEngine();
  engine.build(model, [asLintLinked(source)]);
  return engine.check({ config: DEFAULT_LINT_CONFIG, onlyRules: ["linked-copy-delta"] });
}

describe("issue #834: linked IFC fixture converter, delta tracking, linked-wall snapping, and halftone preset", () => {
  beforeAll(() => {
    installFirstPartyAddOns();
  });

  it("selects the same placements by model id during conversion, delta review and sync", async () => {
    const sources = [
      { ...ARCH_V1, linkId: "east" },
      { ...ARCH_V1, linkId: "west" },
      { ...ARCH_V1, linkId: "other", modelId: "other-file" },
    ];
    const convert = defineScript({
      kind: "layout", reads: { levels: true, linked: true, kinds: ["part", "part_type"] }, parameters: {},
      run(ctx) {
        const rules = [{ ifcClass: "IfcSanitaryTerminal", match: "lavatory", partType: "builtin:lavatory-wall@1" }];
        ifc.convertLinkedParts(ctx, { linkedModelId: "arch-v1", rules });
        ifc.convertLinkedParts(ctx, { linkedModelId: "other", rules });
      },
    });
    const initial = baseModel();
    const slice = sliceModel(initial, convert.manifest.reads, [], LINKED_FEATURES, {}, { linkedSources: sources });
    const model = applyOutput(initial, await runScript(convert, { slice: modelSliceSchema.parse(slice), values: {}, scriptHash: "placements" }));
    const revised = sources.slice(0, 2).map(s => ({ ...s, revision: "v2", elements: s.elements.filter(e => e.globalId !== "fix-lav-1") }));
    const review = defineScript({
      kind: "layout", reads: { levels: true, linked: true, kinds: ["part", "part_type"] }, parameters: {},
      run(ctx) {
        for (const linkedModelId of ["east", "other", "missing", "arch-v1"]) {
          const deltas = ifc.linkedCopyDeltas(ctx, { linkedModelId });
          const sync = ifc.syncLinkedParts(ctx, { linkedModelId });
          ctx.report(linkedModelId, {
            total: deltas.summary.total,
            links: deltas.rows.map(r => r.linkedModelId).sort(),
            removed: sync.removed.length,
          });
        }
      },
    });
    const out = await runScript(review, {
      slice: modelSliceSchema.parse(sliceModel(model, review.manifest.reads, [], LINKED_FEATURES, {}, { linkedSources: revised })),
      values: {}, scriptHash: "review-placements",
    });
    if (out.kind !== "edits") throw new Error("expected edits");
    expect(out.report?.map(r => r.value)).toEqual([
      { total: 1, links: ["east"], removed: 1 },
      { total: 1, links: [], removed: 0 }, // The other file was not loaded.
      { total: 0, links: [], removed: 0 },
      { total: 2, links: ["east", "west"], removed: 2 },
    ]);
  });

  it("1-for-1 converts linked IFC fixtures with provenance, idempotency, linked-wall hosting, and view hiding", async () => {
    const script = defineScript({
      kind: "layout",
      reads: { levels: true, linked: true, kinds: ["part", "part_type", "view"] },
      parameters: {},
      run(ctx) {
        const res = ifc.convertLinkedParts(ctx, {
          level: "L1",
          linkedModelId: "arch-bg",
          hideInViews: ["V-PLAN-1"],
          rules: [
            { ifcClass: "IfcSanitaryTerminal", match: "closet", partType: "builtin:water-closet-floor@1", markPrefix: "WC-", hostOnLinkedWall: { maxDistance: units.in(24) } },
            { ifcClass: "IfcSanitaryTerminal", match: "lavatory", partType: "builtin:lavatory-wall@1", markPrefix: "LAV-", hostOnLinkedWall: { maxDistance: units.in(24) } },
            { ifcClass: "IfcLightFixture", partType: "builtin:troffer-2x4-led-em@1", markPrefix: "LT-" },
            { ifcClass: "IfcOutlet", partType: "builtin:duplex-receptacle@1", markPrefix: "R-", height: units.in(18), hostOnLinkedWall: { maxDistance: units.in(18) } },
          ],
        });
        ctx.report("converted", res);
      },
    });

    let model = baseModel();
    const runWith = async (m: ModelState, source: LinkedSurfaceSource) => {
      const slice = sliceModel(m, script.manifest.reads, [], LINKED_FEATURES, {}, { linkedSources: [source] });
      return runScript(script, { slice: modelSliceSchema.parse(slice), values: {}, scriptHash: "convert-834" });
    };

    const out1 = await runWith(model, ARCH_V1);
    model = applyOutput(model, out1);
    if (out1.kind !== "edits") throw new Error("expected edits");
    const rep1 = out1.report![0]!.value as ReturnType<typeof ifc.convertLinkedParts>;
    expect(rep1.counts).toEqual({ created: 5, updated: 0, skippedExisting: 0, unmatched: 0, hostedOnWall: 3 });

    // Check exact native parts placed, provenance stamps, and linked-wall hosting.
    const parts = Object.values(model.elements).filter((e): e is PartInstance => e.kind === "part");
    expect(parts).toHaveLength(5);
    const byGlobal = new Map(parts.map((p) => [p.provenance?.linkedCopy?.globalId, p]));

    const wc = byGlobal.get("fix-wc-1")!;
    expect(wc).toMatchObject({
      typeId: "builtin:water-closet-floor@1",
      mark: "WC-1",
      position: { x: 1400, y: 3900 },
      rotationDeg: 180,
      host: { kind: "linked_wall_face", linkedModelId: "arch-bg", globalId: "wall-north", side: -1 },
    });
    expect(wc.provenance?.linkedCopy).toMatchObject({ linkId: "arch-bg", globalId: "fix-wc-1", version: "v1" });
    expect(wc.provenance?.linkedCopy?.snapshot).toMatchObject({ ifcClass: "IFCSANITARYTERMINAL", typeName: "Water Closet - Floor Mounted" });

    const lt1 = byGlobal.get("fix-lt-1")!;
    expect(lt1).toMatchObject({
      typeId: "builtin:troffer-2x4-led-em@1",
      mark: "LT-1",
      position: { x: 2600, y: 2100 },
      offsetMm: 2700,
      rotationDeg: 0,
    });

    const rec = byGlobal.get("fix-rec-1")!;
    expect(rec.host).toMatchObject({ kind: "linked_wall_face", linkedModelId: "arch-bg", globalId: "wall-north", side: -1 });

    // View hides all 5 converted linked GlobalIds.
    const view = model.elements["V-PLAN-1"] as ViewElement;
    expect(view.props?.references?.["arch-bg"]?.hiddenElements).toEqual(["fix-lav-1", "fix-lt-1", "fix-lt-2", "fix-rec-1", "fix-wc-1"]);

    // Re-running is idempotent: skips all 5 existing converted parts and makes no duplicate parts.
    const out2 = await runWith(model, ARCH_V1);
    if (out2.kind !== "edits") throw new Error("expected edits");
    const rep2 = out2.report![0]!.value as ReturnType<typeof ifc.convertLinkedParts>;
    expect(rep2.counts).toEqual({ created: 0, updated: 0, skippedExisting: 5, unmatched: 0, hostedOnWall: 0 });
    expect(out2.batches).toHaveLength(0);
  });

  it("tracks moved, rotated, type-changed, and deleted fixtures across IFC revisions, flags them in bim-lint, and syncs cleanly", async () => {
    const convertScript = defineScript({
      kind: "layout",
      reads: { levels: true, linked: true, kinds: ["part", "part_type"] },
      parameters: {},
      run(ctx) {
        const result = ifc.convertLinkedParts(ctx, {
          level: "L1",
          linkedModelId: "arch-bg",
          rules: [
            { ifcClass: "IfcSanitaryTerminal", match: "closet", partType: "builtin:water-closet-floor@1", markPrefix: "WC-", hostOnLinkedWall: { maxDistance: units.in(24) } },
            { ifcClass: "IfcSanitaryTerminal", match: "lavatory", partType: "builtin:lavatory-wall@1", markPrefix: "LAV-" },
            { ifcClass: "IfcLightFixture", partType: "builtin:troffer-2x4-led-em@1", markPrefix: "LT-" },
            { ifcClass: "IfcOutlet", partType: "builtin:duplex-receptacle@1", markPrefix: "R-", hostOnLinkedWall: { maxDistance: units.in(18) } },
          ],
        });
        const wc = result.converted.find(item => item.globalId === "fix-wc-1")!;
        equipment.hostOnLinkedWall(ctx, wc.partId, { linkedModelId: "arch-bg", frontAxis: "+x" });
      },
    });

    let model = baseModel();
    const s1 = sliceModel(model, convertScript.manifest.reads, [], LINKED_FEATURES, {}, { linkedSources: [ARCH_V1] });
    model = applyOutput(model, await runScript(convertScript, { slice: modelSliceSchema.parse(s1), values: {}, scriptHash: "conv-v1" }));

    // Architectural revision v2:
    // - North wall moved +200 mm north (Y = 4100..4300) and WC moved with it
    // - Lavatory shifted +500 mm east
    // - Troffer 1 rotated 90° and changed typeName to "2x2 LED Troffer"
    // - Receptacle stayed on north wall (unchanged element box -> wall moved, test unchanged fixture)
    // - Troffer 2 deleted
    const ARCH_V2: LinkedSurfaceSource = {
      ...ARCH_V1,
      modelId: "arch-v2",
      revision: "v2",
      elements: [
        {
          globalId: "wall-north",
          name: "North Partition",
          ifcClass: "IfcWallStandardCase",
          kind: "wall",
          box: [0, 4100, 0, 8000, 4300, 3600],
          wallCuts: [{ zMm: 1200, segments: [0, 4100, 8000, 4100, 0, 4300, 8000, 4300] }],
        },
        {
          globalId: "fix-wc-1",
          name: "Water Closet 101",
          ifcClass: "IfcSanitaryTerminal",
          typeName: "Water Closet - Floor Mounted",
          kind: "mep",
          box: [1200, 3600, 0, 1600, 4050, 750],
          hull: [1200, 3600, 1600, 3600, 1600, 4050, 1200, 4050],
        },
        {
          globalId: "fix-lav-1",
          name: "Lavatory 101",
          ifcClass: "IfcSanitaryTerminal",
          typeName: "Lavatory - Wall Hung",
          kind: "mep",
          box: [3100, 3450, 850, 3600, 3880, 1050],
          hull: [3100, 3450, 3600, 3450, 3600, 3880, 3100, 3880],
        },
        {
          globalId: "fix-lt-1",
          name: "Troffer 101",
          ifcClass: "IfcLightFixture",
          typeName: "2x2 LED Troffer",
          kind: "mep",
          box: [2300, 1500, 2700, 2900, 2700, 2800],
          hull: [2300, 1500, 2900, 1500, 2900, 2700, 2300, 2700],
        },
        // Unchanged receptacle
        ARCH_V1.elements.find((e) => e.globalId === "fix-rec-1")!,
      ],
    };

    // 1. bim-script delta inspection
    const checkDeltaScript = defineScript({
      kind: "layout",
      reads: { levels: true, linked: true, kinds: ["part"] },
      parameters: {},
      run(ctx) {
        ctx.report("deltas", ifc.linkedCopyDeltas(ctx, { onlyChanged: true }));
      },
    });
    const dOut = await runScript(checkDeltaScript, {
      slice: modelSliceSchema.parse(sliceModel(model, checkDeltaScript.manifest.reads, [], LINKED_FEATURES, {}, { linkedSources: [ARCH_V2] })),
      values: {},
      scriptHash: "deltas-v2",
    });
    if (dOut.kind !== "edits") throw new Error("expected edits");
    const deltas = dOut.report![0]!.value as ReturnType<typeof ifc.linkedCopyDeltas>;
    expect(deltas.summary).toMatchObject({ total: 5, current: 1, moved: 2, typeChanged: 1, deleted: 1 });
    expect(deltas.rows.find((r) => r.globalId === "fix-lt-1")?.changes).toEqual(["rotated", "type_changed"]);
    expect(deltas.rows.find((r) => r.globalId === "fix-lt-2")?.status).toBe("deleted");

    // 2. bim-lint automatically flags all 4 drifted parts with "linked-copy-delta"
    const lintBefore = runLinkedCopyLint(model, ARCH_V2);
    expect(lintBefore).toHaveLength(4);
    expect(lintBefore.every((f) => f.rule === "linked-copy-delta")).toBe(true);

    // 3. syncLinkedParts(action: "update") moves/rotates/rehosts drifted parts, keeps removed part flagged
    const syncScript = defineScript({
      kind: "layout",
      reads: { levels: true, linked: true, kinds: ["part", "part_type"] },
      parameters: {},
      run(ctx) {
        ctx.report("sync", ifc.syncLinkedParts(ctx, { action: "update" }));
      },
    });
    const syncOut = await runScript(syncScript, {
      slice: modelSliceSchema.parse(sliceModel(model, syncScript.manifest.reads, [], LINKED_FEATURES, {}, { linkedSources: [ARCH_V2] })),
      values: {},
      scriptHash: "sync-v2",
    });
    model = applyOutput(model, syncOut);
    if (syncOut.kind !== "edits") throw new Error("expected edits");
    const syncRes = syncOut.report![0]!.value as ReturnType<typeof ifc.syncLinkedParts>;
    expect(syncRes.updated).toHaveLength(3);
    expect(syncRes.removed).toHaveLength(1);
    expect(syncRes.typeChanged).toHaveLength(1);
    expect(syncRes.updated.find((u) => u.globalId === "fix-wc-1")?.rehosted).toBe(true);

    // Verify WC re-seated onto moved north wall at Y = 4100, lavatory moved +500 mm, troffer rotated 90°.
    const partsAfter = Object.values(model.elements).filter((e): e is PartInstance => e.kind === "part");
    const wcAfter = partsAfter.find((p) => p.provenance?.linkedCopy?.globalId === "fix-wc-1")!;
    expect(wcAfter.position.y).toBe(4100);
    expect(wcAfter).toMatchObject({ rotationDeg: 270, host: { frontAxis: "+x" } });
    const lavAfter = partsAfter.find((p) => p.provenance?.linkedCopy?.globalId === "fix-lav-1")!;
    expect(lavAfter.position.x).toBe(3350);
    const lt1After = partsAfter.find((p) => p.provenance?.linkedCopy?.globalId === "fix-lt-1")!;
    expect(lt1After.rotationDeg).toBe(90);

    // Only the deleted troffer remains flagged in lint until kept or deleted.
    const lintMid = runLinkedCopyLint(model, ARCH_V2);
    expect(lintMid).toHaveLength(1);
    expect(lintMid[0]?.message).toContain("fix-lt-2");

    // 4. Acknowledge remaining removed part with action: "keep" clears all lint findings.
    const keepScript = defineScript({
      kind: "layout",
      reads: { levels: true, linked: true, kinds: ["part"] },
      parameters: {},
      run(ctx) {
        ctx.report("kept", ifc.syncLinkedParts(ctx, { action: "keep" }));
      },
    });
    const keepOut = await runScript(keepScript, {
      slice: modelSliceSchema.parse(sliceModel(model, keepScript.manifest.reads, [], LINKED_FEATURES, {}, { linkedSources: [ARCH_V2] })),
      values: {},
      scriptHash: "keep-v2",
    });
    model = applyOutput(model, keepOut);
    const lintAfter = runLinkedCopyLint(model, ARCH_V2);
    expect(lintAfter).toHaveLength(0);
  });

  it("equipment.place supports onLinkedWall directly (including angled walls) for switches, receptacles, panelboards, and fixtures", async () => {
    const script = defineScript({
      kind: "layout",
      reads: { levels: true, linked: true, kinds: ["part", "part_type"] },
      parameters: {},
      run(ctx) {
        const sw = equipment.place(ctx, {
          level: "L1",
          type: "builtin:switch-single-pole@1",
          at: { x: units.mm(2000), y: units.mm(3750) },
          height: units.in(48),
          mark: "S-1",
          onLinkedWall: { linkedModelId: "arch-bg" },
        });
        const pnl = equipment.place(ctx, {
          level: "L1",
          type: "builtin:panelboard-125-208-1ph@3",
          at: { x: units.mm(6800), y: units.mm(1200) },
          height: units.in(48),
          mark: "LP-1",
          onLinkedWall: "nearest",
        });
        ctx.report("placed", { sw: sw.id, pnl: pnl.id });
      },
    });

    let model = baseModel();
    const slice = sliceModel(model, script.manifest.reads, [], LINKED_FEATURES, {}, { linkedSources: [ARCH_V1] });
    const out = await runScript(script, { slice: modelSliceSchema.parse(slice), values: {}, scriptHash: "place-linked-wall" });
    model = applyOutput(model, out);

    const sw = Object.values(model.elements).find((e): e is PartInstance => e.kind === "part" && e.mark === "S-1")!;
    expect(sw.host).toMatchObject({ kind: "linked_wall_face", linkedModelId: "arch-bg", globalId: "wall-north", side: -1 });
    expect(sw.position).toEqual({ x: 2000, y: 3900 });
    expect(sw.rotationDeg).toBe(180);

    const pnl = Object.values(model.elements).find((e): e is PartInstance => e.kind === "part" && e.mark === "LP-1")!;
    expect(pnl.host).toMatchObject({ kind: "linked_wall_face", linkedModelId: "arch-bg", globalId: "wall-angled" });
    // Angled 45° wall face normal points at 135° (into NW side): rotationDeg = 45° (+Y rotated 45° = (-0.707, 0.707))
    expect(Math.abs(pnl.rotationDeg % 45)).toBeLessThan(1);
  });

  it("documents.setLinkedDisplay applies architectural_halftone / background_halftone preset with muted thin pens", async () => {
    const script = defineScript({
      kind: "layout",
      reads: { levels: true, linked: true, kinds: ["view"] },
      parameters: {},
      run(ctx) {
        const res = documents.setLinkedDisplay(ctx, {
          views: "V-PLAN-1",
          preset: "architectural_halftone",
        });
        ctx.report("display", res);
      },
    });

    let model = baseModel();
    const slice = sliceModel(model, script.manifest.reads, [], LINKED_FEATURES, {}, { linkedSources: [ARCH_V1] });
    const out = await runScript(script, { slice: modelSliceSchema.parse(slice), values: {}, scriptHash: "halftone-preset" });
    model = applyOutput(model, out);
    if (out.kind !== "edits") throw new Error("expected edits");
    expect(out.report![0]!.value).toMatchObject({ preset: "background_halftone", updatedCount: 1 });

    const view = model.elements["V-PLAN-1"] as ViewElement;
    const refDisplay = view.props?.references?.["arch-bg"];
    expect(refDisplay).toEqual({ visible: true, halftone: true, cutPen: "thin", beyondPen: "thin" });
    expect(referenceDisplayPreset(refDisplay)).toBe("background_halftone");
  });

  it("runs the worked example linked-ifc-convert-fixtures and exposes all APIs in reference search and kitDeclarations", async () => {
    let model = baseModel();
    const slice = sliceModel(model, convertFixturesExample.manifest.reads, [], LINKED_FEATURES, {}, { linkedSources: [ARCH_V1] });
    const out = await runScript(convertFixturesExample, { slice: modelSliceSchema.parse(slice), values: {}, scriptHash: "example-834" });
    model = applyOutput(model, out);
    expect(Object.values(model.elements).filter((e) => e.kind === "part")).toHaveLength(5);

    expect(searchReference("convert linked IFC fixtures to native parts", 3).map((h) => h.name)).toContain("ifc.convertLinkedParts");
    expect(searchReference("linked IFC revision delta tracking moved rotated deleted", 3).map((h) => h.name)).toContain("ifc.linkedCopyDeltas");
    expect(searchReference("sync converted parts to new linked IFC revision", 3).map((h) => h.name)).toContain("ifc.syncLinkedParts");
    expect(searchReference("architectural halftone preset for linked IFC background", 3).map((h) => h.name)).toContain("documents.setLinkedDisplay");

    const dts = kitDeclarations();
    expect(dts).toContain("convertLinkedParts(ctx: ScriptContext, spec: ConvertLinkedPartsSpec): ConvertLinkedPartsResult");
    expect(dts).toContain("linkedCopyDeltas(ctx: ScriptContext, options?: LinkedCopyDeltasOptions): LinkedCopyDeltasRead");
    expect(dts).toContain("syncLinkedParts(ctx: ScriptContext, spec?: SyncLinkedPartsSpec): SyncLinkedPartsResult");
    expect(dts).toContain("setLinkedDisplay(ctx: ScriptContext, spec: SetLinkedDisplaySpec): SetLinkedDisplayResult");
    expect(dts).toContain("onLinkedWall?: LinkedWallPlaceSpec | \"nearest\"");
  });
});
