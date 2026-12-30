/**
 * @jest-environment node
 *
 * Issue #2539 verification:
 * - Setting changes on a 50,000-line linked drawing add < 10 KB to the saved file
 *   (instead of ~6.5 MB per edit).
 * - Identical plan, section, alignment, and revision-comparison output for legacy
 *   inline `vectors` and new content-addressed `underlay_vectors` records.
 * - Undo, reload, shared-vector deduplication, branch merge, and direct deletion
 *   protection each preserve the right linework.
 * - Older peers without `underlays:vector_records` receive legacy inline vectors
 *   for new links and are refused in words before losing lines on record-backed links.
 * - A missing referenced `underlay_vectors` record is reported in words across
 *   drawing views, alignment, revision comparison, and mark/opening helpers (never
 *   drawn as an empty sheet or passed silently).
 */
import {
  asElementId,
  asRevision,
  buildViewScene,
  checkUnderlayAlignment,
  compareUnderlayLinework,
  DEFAULT_SETTINGS,
  executeCommand,
  findUnderlayVectorMarks,
  mergeReferencedIds,
  planBranchMergeInto,
  planCommit,
  planUnderlayOpening,
  resolveUnderlayVectors,
  reviewUnderlayVectorMarks,
  spatialDesignFingerprint,
  UNDERLAY_VECTORS_KIND,
  UNDERLAYS_CAD_3D_FEATURE,
  underlayVectorsIdOf,
  underlayVectorsRecord,
  underlayVectorsOf,
  underlayWorldGeometry,
  withUpgradePolicy,
  type Changeset,
  type Command,
  type DrawingUnderlay,
  type ModelState,
  type UnderlayVectorData,
  type UnderlayVectorSegment,
} from "../src";

const ACTOR = { id: "user-1", name: "Engineer", kind: "human" as const };
const ALL_FEATURES = () => true;
const LEGACY_CAD_ONLY = (f: string) => f === UNDERLAYS_CAD_3D_FEATURE;

function baseModel(): ModelState {
  const l1Id = asElementId("L1");
  let model: ModelState = {
    modelId: "model-2539",
    revision: asRevision(0),
    elements: {
      [l1Id]: {
        id: l1Id,
        kind: "level",
        version: 1,
        authoredRev: {},
        name: "Level 1",
        elevationMm: 0,
      },
      [asElementId("w1")]: {
        id: asElementId("w1"),
        kind: "wall",
        wallType: "interior",
        version: 1,
        authoredRev: {},
        partition: { level: "L1", zone: "Z1", discipline: "architecture" },
        start: { x: 0, y: 0 },
        end: { x: 5_000, y: 0 },
        thickness: 200,
        height: 3_000,
      },
    },
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
  const setupCommands: readonly Command[] = [
    { type: "create_view", viewId: "view-plan-l1", name: "Level 1 Plan", viewType: "floor_plan", props: { level: "L1", scale: 100 } },
    {
      type: "create_view",
      viewId: "view-sec-a",
      name: "Section A",
      viewType: "section",
      props: {
        scale: 100,
        section: { start: { x: 0, y: 0 }, end: { x: 10_000, y: 0 }, direction: 1, depthMm: 5_000 },
      },
    },
  ];
  for (const cmd of setupCommands) {
    const res = withUpgradePolicy(ALL_FEATURES, () => executeCommand(model, cmd));
    if (!res.ok) throw new Error(`setup view failed: ${res.error.message}`);
    model = res.model;
  }
  return model;
}

function makeLargeVectors(count: number): UnderlayVectorData {
  const segments: UnderlayVectorSegment[] = [];
  for (let i = 0; i < count; i++) {
    const y = (i % 500) * 100;
    const x = Math.floor(i / 500) * 1000;
    segments.push([x, y, x + 800, y, i % 3]);
  }
  return {
    layers: [
      { name: "A-WALL", color: "#1e293b" },
      { name: "A-DOOR", color: "#b45309" },
      { name: "A-GRID", color: "#64748b" },
    ],
    segments,
    bounds: { minX: 0, minY: 0, maxX: 100_000, maxY: 50_000 },
    cadUnit: "mm",
    sourceVersion: "AC1032",
  };
}

function sampleVectors(dx = 0): UnderlayVectorData {
  return {
    layers: [
      { name: "A-WALL", color: "#1e293b" },
      { name: "A-DOOR", color: "#b45309" },
    ],
    segments: [
      [0 + dx, 100, 5_000 + dx, 100, 0],
      [0 + dx, -100, 5_000 + dx, -100, 0],
      [1_000 + dx, 100, 2_000 + dx, 100, 1],
    ],
    texts: [{ x: 2_500 + dx, y: 300, text: "OFFICE 101", height: 150, layerIndex: 0 }],
    bounds: { minX: dx, minY: -100, maxX: 5_000 + dx, maxY: 400 },
    cadUnit: "mm",
    sourceVersion: "AC1032",
  };
}

function commitStep(
  state: { model: ModelState; history: Changeset[] },
  command: Command,
  policy: (f: string) => boolean = ALL_FEATURES,
): { readonly changeset: Changeset; readonly savedBytesBefore: number; readonly savedBytesAfter: number } {
  const savedBytesBefore = Buffer.byteLength(JSON.stringify({ head: state.model, history: state.history }));
  const decision = withUpgradePolicy(policy, () =>
    planCommit(
      state.model,
      [],
      {
        idempotencyKey: `req-${state.history.length + 1}`,
        baseRevision: state.model.revision,
        actor: ACTOR,
        command,
      },
      undefined,
      state.history,
    ),
  );
  if (!decision.ok) throw new Error(`commit failed (${decision.error.code}): ${decision.error.message}`);
  state.model = decision.model;
  state.history = [...state.history, decision.changeset];
  const savedBytesAfter = Buffer.byteLength(JSON.stringify({ head: state.model, history: state.history }));
  return { changeset: decision.changeset, savedBytesBefore, savedBytesAfter };
}

describe("Issue #2539: content-addressed underlay_vectors records", () => {
  it("keeps every setting change on a 50,000-line drawing under 10 KB of saved file growth", () => {
    const state = { model: baseModel(), history: [] as Changeset[] };
    const vectors50k = makeLargeVectors(50_000);

    commitStep(state, {
      type: "place_underlay",
      underlayId: "sheet-a101",
      levelId: "L1",
      source: { format: "dxf", provider: "local.cad", ref: "A-101.dxf", name: "A-101.dxf" },
      calibration: { method: "cad_units", unit: "mm" },
      vectors: vectors50k,
      opacityPct: 60,
      locked: false,
    });

    const u = state.model.elements["sheet-a101"] as DrawingUnderlay;
    expect(u.vectorsDigest).toMatch(/^sha384:[0-9a-f]{96}$/);
    expect(u.vectors).toBeUndefined();
    expect(spatialDesignFingerprint(u).length).toBeLessThan(1_000);
    const vecId = underlayVectorsIdOf(u);
    expect(vecId).not.toBeNull();
    expect(state.model.elements[vecId as string]?.kind).toBe(UNDERLAY_VECTORS_KIND);
    expect(underlayVectorsOf(state.model.elements, u)?.segments).toHaveLength(50_000);

    const settingEdits: readonly Command[] = [
      { type: "edit_underlay", underlayId: "sheet-a101", opacityPct: 35 },
      { type: "edit_underlay", underlayId: "sheet-a101", hiddenLayers: ["A-GRID"] },
      { type: "edit_underlay", underlayId: "sheet-a101", modelAt: { x: 150, y: 250 } },
      { type: "edit_underlay", underlayId: "sheet-a101", locked: true },
      { type: "edit_underlay", underlayId: "sheet-a101", colorMode: "monochrome" },
    ];

    let totalGrowth = 0;
    for (const cmd of settingEdits) {
      const { changeset, savedBytesBefore, savedBytesAfter } = commitStep(state, cmd);
      const addedBytes = savedBytesAfter - savedBytesBefore;
      totalGrowth += addedBytes;
      // Only the small drawing_underlay record changes, never the 50,000-line underlay_vectors record.
      expect(changeset.elements.map((e) => e.id)).toEqual(["sheet-a101"]);
      expect(addedBytes).toBeLessThan(10_000);
    }
    expect(totalGrowth).toBeLessThan(15_000);
    // All 50,000 segments are still resolved after the five setting changes.
    expect(underlayVectorsOf(state.model.elements, state.model.elements["sheet-a101"] as DrawingUnderlay)?.segments).toHaveLength(50_000);
  });

  it("produces identical plan, section, 3D geometry, alignment, and revision comparison for inline vs record-backed drawings", () => {
    const vectors = sampleVectors();
    const placePlan: Command = {
      type: "place_underlay",
      underlayId: "plan-cad",
      levelId: "L1",
      source: { format: "dxf", provider: "local.cad", ref: "plan.dxf", name: "Plan.dxf" },
      calibration: { method: "cad_units", unit: "mm" },
      vectors,
    };
    const placeSec: Command = {
      type: "place_underlay",
      underlayId: "sec-cad",
      levelId: "L1",
      placement: { kind: "view_plane", viewId: "view-sec-a" },
      source: { format: "dxf", provider: "local.cad", ref: "sec.dxf", name: "Sec.dxf" },
      calibration: { method: "cad_units", unit: "mm" },
      vectors,
    };

    const inlineState = { model: baseModel(), history: [] as Changeset[] };
    commitStep(inlineState, placePlan, LEGACY_CAD_ONLY);
    commitStep(inlineState, placeSec, LEGACY_CAD_ONLY);

    const recordState = { model: baseModel(), history: [] as Changeset[] };
    commitStep(recordState, placePlan, ALL_FEATURES);
    commitStep(recordState, placeSec, ALL_FEATURES);

    const inlinePlan = inlineState.model.elements["plan-cad"] as DrawingUnderlay;
    const recordPlan = recordState.model.elements["plan-cad"] as DrawingUnderlay;
    expect(inlinePlan.vectors).toBeDefined();
    expect(inlinePlan.vectorsDigest).toBeUndefined();
    expect(recordPlan.vectors).toBeUndefined();
    expect(recordPlan.vectorsDigest).toBeDefined();

    // 3D world geometry matches byte-for-byte
    expect(underlayWorldGeometry(recordState.model.elements, recordPlan)).toEqual(
      underlayWorldGeometry(inlineState.model.elements, inlinePlan),
    );
    expect(underlayWorldGeometry(recordState.model.elements, recordState.model.elements["sec-cad"] as DrawingUnderlay)).toEqual(
      underlayWorldGeometry(inlineState.model.elements, inlineState.model.elements["sec-cad"] as DrawingUnderlay),
    );

    // 2D plan and section view scenes match byte-for-byte
    const inlinePlanScene = buildViewScene(inlineState.model, asElementId("view-plan-l1"));
    const recordPlanScene = buildViewScene(recordState.model, asElementId("view-plan-l1"));
    expect(recordPlanScene).toEqual(inlinePlanScene);

    const inlineSecScene = buildViewScene(inlineState.model, asElementId("view-sec-a"));
    const recordSecScene = buildViewScene(recordState.model, asElementId("view-sec-a"));
    expect(recordSecScene).toEqual(inlineSecScene);

    // Alignment report matches byte-for-byte
    expect(checkUnderlayAlignment(recordState.model, asElementId("plan-cad"))).toEqual(
      checkUnderlayAlignment(inlineState.model, asElementId("plan-cad")),
    );

    // Revision comparison matches when comparing two record-backed drawings vs two inline drawings
    const placeRev2: Command = {
      type: "place_underlay",
      underlayId: "plan-cad-r2",
      levelId: "L1",
      source: { format: "dxf", provider: "local.cad", ref: "plan-r2.dxf", name: "Plan R2.dxf" },
      calibration: { method: "cad_units", unit: "mm" },
      vectors: sampleVectors(50),
    };
    commitStep(inlineState, placeRev2, LEGACY_CAD_ONLY);
    commitStep(recordState, placeRev2, ALL_FEATURES);
    expect(compareUnderlayLinework(recordState.model, "plan-cad", "plan-cad-r2", 1)).toEqual(
      compareUnderlayLinework(inlineState.model, "plan-cad", "plan-cad-r2", 1),
    );
  });

  it("supports undo of reload, shared-vector deduplication on undo, delete protection, and branch merge dependencies", () => {
    const state = { model: baseModel(), history: [] as Changeset[] };
    const rev1 = sampleVectors(0);
    const rev2 = sampleVectors(200);
    const digest1 = "sha256:" + "1".repeat(64);
    const digest2 = "sha256:" + "2".repeat(64);

    commitStep(state, {
      type: "place_underlay",
      underlayId: "u1",
      levelId: "L1",
      source: { format: "dxf", provider: "model.files", ref: "file-1", name: "Rev1.dxf", sourceFileDigest: digest1 },
      calibration: { method: "cad_units", unit: "mm" },
      vectors: rev1,
    });
    const vecId1 = underlayVectorsIdOf(state.model.elements.u1 as DrawingUnderlay);
    if (!vecId1) throw new Error("Expected vecId1");
    expect(state.model.elements[vecId1]?.kind).toBe(UNDERLAY_VECTORS_KIND);

    // Reload to Rev 2
    const reloadStep = commitStep(state, {
      type: "edit_underlay",
      underlayId: "u1",
      replacement: { expectedDigest: digest1, format: "dxf", provider: "model.files", ref: "file-2", name: "Rev2.dxf", sourceFileDigest: digest2 },
      vectors: rev2,
    });
    const vecId2 = underlayVectorsIdOf(state.model.elements.u1 as DrawingUnderlay);
    if (!vecId2) throw new Error("Expected vecId2");
    expect(vecId2).not.toBe(vecId1);
    expect(underlayVectorsOf(state.model.elements, state.model.elements.u1 as DrawingUnderlay)).toEqual(rev2);
    // Rev 1 vector record stays in the model so undo restores it cleanly
    expect(state.model.elements[vecId1]).toBeDefined();

    // Undo the reload: restores Rev 1 lines and removes unreferenced Rev 2 record
    commitStep(state, { type: "undo", revision: reloadStep.changeset.revision });
    expect(underlayVectorsIdOf(state.model.elements.u1 as DrawingUnderlay)).toBe(vecId1);
    expect(underlayVectorsOf(state.model.elements, state.model.elements.u1 as DrawingUnderlay)).toEqual(rev1);
    expect(state.model.elements[vecId2]).toBeUndefined();

    // Link a second underlay u2 with the exact same linework -> shares vecId1
    commitStep(state, {
      type: "place_underlay",
      underlayId: "u2",
      levelId: "L1",
      source: { format: "dxf", provider: "local.cad", ref: "copy.dxf", name: "Copy.dxf" },
      calibration: { method: "cad_units", unit: "mm" },
      vectors: rev1,
    });
    expect(underlayVectorsIdOf(state.model.elements.u2 as DrawingUnderlay)).toBe(vecId1);

    // Direct deletion of vecId1 is refused while u1/u2 reference it
    const badDel = withUpgradePolicy(ALL_FEATURES, () =>
      executeCommand(state.model, { type: "delete_elements", ids: [vecId1], policy: "refuse" }),
    );
    expect(badDel.ok).toBe(false);
    if (!badDel.ok) expect(badDel.error.message).toMatch(/linked drawing/i);

    // Undo of u1 creation keeps vecId1 alive because u2 still references it
    // (Create a fresh model to undo u1 cleanly without reload history in between)
    const dedup = { model: baseModel(), history: [] as Changeset[] };
    const placeU1 = commitStep(dedup, {
      type: "place_underlay",
      underlayId: "u1",
      levelId: "L1",
      source: { format: "dxf", provider: "local.cad", ref: "a.dxf", name: "A.dxf" },
      calibration: { method: "cad_units", unit: "mm" },
      vectors: rev1,
    });
    commitStep(dedup, {
      type: "place_underlay",
      underlayId: "u2",
      levelId: "L1",
      source: { format: "dxf", provider: "local.cad", ref: "b.dxf", name: "B.dxf" },
      calibration: { method: "cad_units", unit: "mm" },
      vectors: rev1,
    });
    commitStep(dedup, { type: "undo", revision: placeU1.changeset.revision });
    expect(dedup.model.elements.u1).toBeUndefined();
    expect(dedup.model.elements[vecId1]).toBeDefined();
    expect(underlayVectorsOf(dedup.model.elements, dedup.model.elements.u2 as DrawingUnderlay)).toEqual(rev1);

    // Branch merge: drawing_underlay declares its underlay_vectors record as a merge dependency
    const u2 = dedup.model.elements.u2 as DrawingUnderlay;
    expect(mergeReferencedIds(u2)).toContain(vecId1);

    // Deleting the underlay_vectors record on one branch while the other branch keeps u2 is caught as a conflict
    const base = dedup.model;
    const withoutVec: ModelState = {
      ...base,
      elements: Object.fromEntries(Object.entries(base.elements).filter(([k]) => k !== vecId1)),
    };
    const merged = planBranchMergeInto({
      base: (id) => base.elements[id] ?? null,
      target: (id) => base.elements[id] ?? null,
      source: (id) => withoutVec.elements[id] ?? null,
      changedOnSource: [vecId1],
      changedOnTarget: [asElementId("u2")],
    });
    expect(merged.conflicts.some((c) => c.elementId === vecId1)).toBe(true);
  });

  it("refuses older peers cleanly before editing or undoing record-backed underlays without losing lines", () => {
    const state = { model: baseModel(), history: [] as Changeset[] };
    const placed = commitStep(state, {
      type: "place_underlay",
      underlayId: "u-new",
      levelId: "L1",
      source: { format: "dxf", provider: "local.cad", ref: "new.dxf", name: "New.dxf" },
      calibration: { method: "cad_units", unit: "mm" },
      vectors: sampleVectors(),
    });

    // Editing a record-backed underlay when an older peer does not advertise underlays:vector_records is refused in words
    const refusedEdit = withUpgradePolicy(LEGACY_CAD_ONLY, () =>
      executeCommand(state.model, { type: "edit_underlay", underlayId: "u-new", opacityPct: 25 }),
    );
    expect(refusedEdit.ok).toBe(false);
    if (!refusedEdit.ok) {
      expect(refusedEdit.error.message).toMatch(/separate vector record/i);
    }

    // Undoing a setting change on a record-backed underlay is also refused when an older peer lacks the feature
    const editStep = commitStep(state, { type: "edit_underlay", underlayId: "u-new", opacityPct: 25 }, ALL_FEATURES);
    const refusedUndo = withUpgradePolicy(LEGACY_CAD_ONLY, () =>
      planCommit(
        state.model,
        [],
        {
          idempotencyKey: "req-undo-legacy",
          baseRevision: state.model.revision,
          actor: ACTOR,
          command: { type: "undo", revision: editStep.changeset.revision },
        },
        undefined,
        state.history,
      ),
    );
    expect(refusedUndo.ok).toBe(false);
    if (!refusedUndo.ok) {
      expect(refusedUndo.error.code).toBe("undo_refused");
      expect(refusedUndo.error.message).toMatch(/separate vector records/i);
    }
    // Original lines remain intact
    expect(underlayVectorsOf(state.model.elements, state.model.elements["u-new"] as DrawingUnderlay)).toEqual(sampleVectors());
    expect(placed.changeset.elements.some((el) => el.kind === UNDERLAY_VECTORS_KIND)).toBe(true);
  });

  it("upgrades a legacy inline underlay on first real edit while keeping no-op edits refused", () => {
    const state = { model: baseModel(), history: [] as Changeset[] };
    commitStep(
      state,
      {
        type: "place_underlay",
        underlayId: "legacy",
        levelId: "L1",
        source: { format: "dxf", provider: "local.cad", ref: "old.dxf", name: "Old.dxf" },
        calibration: { method: "cad_units", unit: "mm" },
        opacityPct: 50,
        vectors: sampleVectors(),
      },
      LEGACY_CAD_ONLY,
    );
    const before = state.model.elements.legacy as DrawingUnderlay;
    expect(before.vectors).toBeDefined();
    expect(before.vectorsDigest).toBeUndefined();

    // No-op edit is still refused even when upgrade feature is enabled
    const noop = withUpgradePolicy(ALL_FEATURES, () =>
      executeCommand(state.model, { type: "edit_underlay", underlayId: "legacy", opacityPct: 50 }),
    );
    expect(noop.ok).toBe(false);

    // First real edit extracts inline vectors into underlay_vectors
    commitStep(state, { type: "edit_underlay", underlayId: "legacy", opacityPct: 40 }, ALL_FEATURES);
    const upgraded = state.model.elements.legacy as DrawingUnderlay;
    expect(upgraded.vectors).toBeUndefined();
    expect(upgraded.vectorsDigest).toMatch(/^sha384:/);
    expect(underlayVectorsOf(state.model.elements, upgraded)).toEqual(sampleVectors());
  });

  it("refuses a vector key shared with a drawing or a record containing different linework", () => {
    const model = baseModel();
    const vectors = sampleVectors();
    const record = underlayVectorsRecord(vectors);
    const place = (target: ModelState, underlayId: string) => withUpgradePolicy(ALL_FEATURES, () => executeCommand(target, {
      type: "place_underlay", underlayId, levelId: "L1",
      source: { format: "dxf", provider: "local.cad", ref: "a.dxf", name: "Plan.dxf" },
      calibration: { method: "cad_units", unit: "mm" }, vectors,
    }));
    expect(place(model, record.id).ok).toBe(false);
    const linked = place(model, "drawing");
    if (!linked.ok) throw new Error(linked.error.message);
    const page = linked.model.elements.drawing as DrawingUnderlay;
    const labelsOnly = withUpgradePolicy(ALL_FEATURES, () => executeCommand(linked.model, {
      type: "edit_underlay", underlayId: page.id, vectors: { ...vectors, segments: [] },
    }));
    expect(labelsOnly.ok ? "" : labelsOnly.error.message).toMatch(/no usable linework/i);
    const damaged = { ...record, vectors: sampleVectors(400) };
    const elements = { ...linked.model.elements, [record.id]: damaged };
    expect(resolveUnderlayVectors(elements, page).status).toBe("missing");
    expect(place({ ...linked.model, elements }, "second").ok).toBe(false);
    expect(underlayVectorsOf(linked.model.elements, page)).toEqual(vectors);
  });

  it("reports a missing underlay_vectors record in words across all readers (never empty sheet or clean check)", () => {
    const state = { model: baseModel(), history: [] as Changeset[] };
    commitStep(state, {
      type: "place_underlay",
      underlayId: "broken",
      levelId: "L1",
      source: { format: "pdf", provider: "local.cad", ref: "sheet.pdf", page: 1, name: "Sheet A1.pdf" },
      calibration: { method: "stated_scale", scale: "1:100" },
      vectors: sampleVectors(),
    });
    const u = state.model.elements.broken as DrawingUnderlay;
    const vecId = underlayVectorsIdOf(u);
    if (!vecId) throw new Error("Expected vecId");
    const corrupted: ModelState = {
      ...state.model,
      elements: Object.fromEntries(Object.entries(state.model.elements).filter(([k]) => k !== vecId)),
    };

    const resolved = resolveUnderlayVectors(corrupted.elements, u);
    expect(resolved.status).toBe("missing");
    if (resolved.status === "missing") expect(resolved.reason).toContain("Sheet A1.pdf");

    // 2D view scene draws a visible missing-linework notice instead of an empty sheet
    const { scene } = buildViewScene(corrupted, asElementId("view-plan-l1"));
    const texts = scene.primitives.flatMap((pr) => (pr.kind === "text" ? [pr.text] : []));
    expect(texts.some((t) => t.includes("Missing linked drawing linework: Sheet A1.pdf"))).toBe(true);

    // Alignment check throws with the missing-record reason
    expect(() => checkUnderlayAlignment(corrupted, asElementId("broken"))).toThrow(/missing vector linework/i);

    // Revision comparison throws
    expect(() => compareUnderlayLinework(corrupted, "broken", "other", 1)).toThrow(/missing vector linework/i);

    // Mark review / search report unavailable with the missing-record reason
    const review = reviewUnderlayVectorMarks(corrupted, { underlayId: "broken", exemplar: [0, 1], candidate: [1, 2] });
    expect(review.status).toBe("unavailable");
    expect(review.reason).toMatch(/missing vector linework/i);

    const search = findUnderlayVectorMarks(corrupted, { underlayId: "broken", exemplar: [0, 1] });
    expect(search.status).toBe("unavailable");
    expect(search.reason).toMatch(/missing vector linework/i);

    // Opening planner throws on missing vector record for DXF
    const cadBroken: ModelState = {
      ...corrupted,
      elements: {
        ...corrupted.elements,
        broken: { ...u, source: { ...u.source, format: "dxf" } },
      },
    };
    expect(() =>
      planUnderlayOpening(
        cadBroken,
        { underlayId: "broken", wallId: "w1", openingLayers: ["A-DOOR"], line: { from: { x: 0, y: 0 }, to: { x: 1000, y: 0 } }, heightMm: 2100, sillMm: 0 },
        "op-1",
      ),
    ).toThrow(/missing vector linework/i);
  });
});
