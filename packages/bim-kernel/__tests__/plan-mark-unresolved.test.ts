/**
 * @jest-environment node
 *
 * #2402: expose omitted automatic part marks when every permitted candidate
 * fails `markFits`, without changing placement logic or forcing overlapping text.
 *
 * Matches the diffuser + damper fixture style of `plan-mark-damper-diffuser.test.ts`:
 *   - Tight crop (`[-500, -500] .. [500, 500]` mm at 1:96, 10.4 mm × 10.4 mm on paper):
 *     both part anchors are inside the view, but every candidate ring fails `textFits` / `markFits`.
 *     Parts are inserted as `vd` then `sd`, and views as `plan-b` then `plan-a`, to verify
 *     deterministic sorting by `(partId, viewId, text)` while keeping omissions from each view.
 *   - Height-range exclusion (`viewTopMm: 1500` with parts at `2700 mm`): excluded parts
 *     are not reported as unresolved marks.
 *   - Sparse control (`[-3000, -3000] .. [3000, 3000]` mm at 1:96): both marks
 *     place cleanly and `unresolvedPartMarks` stays absent.
 *   - Direct `drawPartSymbol` checks: verify `onMarkUnresolved` fires with
 *     exact `candidatesTried === rejectedByCrop`, only the symbol box is added to `takenBoxes`,
 *     explicit suppression (`showMark: false`) stays silent, and rejecting only the first
 *     candidate still places without emitting an unresolved record.
 */
import {
  DEFAULT_SETTINGS,
  buildSheetSceneFor,
  buildViewScene,
  drawPartSymbol,
  executeCommand,
  printSceneHash,
  sheetProof,
  type Command,
  type ModelState,
  type PartInstance,
  type PartLabelBox,
  type PartTypeDefinition,
  type UnresolvedPartMark,
} from "../src";

/** 1/8" = 1'-0": model mm per paper mm. */
const SCALE = 96;
const IN = 25.4;

const partType = (
  familyName: string,
  category: PartTypeDefinition["category"],
  size: [number, number, number],
  symbol: PartTypeDefinition["symbol"],
): PartTypeDefinition => ({
  familyName,
  typeName: "test",
  category,
  typeParams: [],
  typeValues: {},
  instanceParams: [],
  connectors: [],
  geometry: [{ kind: "box", center: [0, 0, 0], size }],
  symbol,
  tagFields: ["mark"],
  source: { kind: "builtin", libraryVersion: "test" },
});

const DIFFUSER = partType("Ceiling diffuser", "air_terminal", [600, 600, 200], [
  { kind: "rect", center: [0, 0], size: [600, 600] },
]);
const DAMPER = partType("Volume damper", "duct_accessory", [150, 8 * IN, 8 * IN], [
  { kind: "rect", center: [0, 0], size: [150, 8 * IN] },
  { kind: "line", from: [-75, -4 * IN], to: [75, 4 * IN] },
]);

function apply(model: ModelState, commands: readonly Command[]): ModelState {
  let m = model;
  for (const command of commands) {
    const res = executeCommand(m, command);
    if (!res.ok) throw new Error(`${command.type}: ${res.error.message}`);
    m = { ...res.model, revision: (m.revision + 1) as ModelState["revision"] };
  }
  return m;
}

function basePair(): ModelState {
  const empty: ModelState = {
    modelId: "unresolved-part-marks-2402",
    revision: 0 as ModelState["revision"],
    elements: {},
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
  return apply(empty, [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    { type: "save_part_types", label: "Diffuser and damper", types: [{ typeId: "t-sd", definition: DIFFUSER }, { typeId: "t-vd", definition: DAMPER }] },
    // Insert vd before sd so scene diagnostics prove deterministic sorting rather than insertion order.
    { type: "place_part", partId: "vd", typeId: "t-vd", levelId: "L1", position: { x: 0, y: 300 }, rotationDeg: 90, offsetMm: 2700, mark: "DAMPER-101" },
    { type: "place_part", partId: "sd", typeId: "t-sd", levelId: "L1", position: { x: 0, y: 0 }, offsetMm: 2700, mark: "DIFFUSER-101" },
  ]);
}

function withPlanView(
  model: ModelState,
  crop: { min: { x: number; y: number }; max: { x: number; y: number } },
  extraProps: Record<string, unknown> = {},
  viewId = "plan",
  name = "Plan",
): ModelState {
  return apply(model, [
    {
      type: "create_view",
      viewId,
      name,
      viewType: "floor_plan",
      crop,
      props: { level: "Level 1", discipline: "mechanical", scale: SCALE, ...extraProps },
    },
  ]);
}

describe("unresolved part marks when all candidates fail markFits (#2402)", () => {
  it("reports omitted marks by partId and reason on drawPartSymbol without emitting text or polluting takenBoxes", () => {
    const model = basePair();
    const sd = model.elements.sd as PartInstance;
    const placed: string[] = [];
    const unresolved: UnresolvedPartMark[] = [];
    const drawnText: string[] = [];
    const taken: PartLabelBox[] = [];

    drawPartSymbol(model, sd, () => {}, (_at, text) => drawnText.push(text), null, "medium", {
      scale: SCALE,
      takenBoxes: taken,
      markFits: () => false,
      onMarkPlaced: (m) => placed.push(m.partId),
      onMarkUnresolved: (m) => unresolved.push(m),
    });

    expect(drawnText).toEqual([]);
    expect(placed).toEqual([]);
    expect(unresolved).toEqual([
      {
        partId: "sd",
        text: "DIFFUSER-101",
        reason: "no_fitting_candidate",
        candidatesTried: 66,
        rejectedByCrop: 66,
      },
    ]);
    // Only the diffuser's symbol box should be recorded when mark placement failed.
    expect(taken).toEqual([{ min: { x: -300, y: -300 }, max: { x: 300, y: 300 } }]);

    // Explicit suppression (showMark: false) is intentional, not an unresolved placement.
    const suppressed: UnresolvedPartMark[] = [];
    drawPartSymbol(model, sd, () => {}, () => {}, null, "medium", {
      scale: SCALE,
      showMark: false,
      markFits: () => false,
      onMarkUnresolved: (m) => suppressed.push(m),
    });
    expect(suppressed).toEqual([]);
  });

  it("places without reporting unresolved when only the first candidate fails markFits", () => {
    const model = basePair();
    const sd = model.elements.sd as PartInstance;
    const placed: string[] = [];
    const unresolved: UnresolvedPartMark[] = [];
    const drawnText: string[] = [];
    let checks = 0;

    drawPartSymbol(model, sd, () => {}, (_at, text) => drawnText.push(text), null, "medium", {
      scale: SCALE,
      markFits: () => {
        checks += 1;
        return checks > 1;
      },
      onMarkPlaced: (m) => placed.push(m.partId),
      onMarkUnresolved: (m) => unresolved.push(m),
    });

    expect(checks).toBeGreaterThan(1);
    expect(drawnText).toEqual(["DIFFUSER-101"]);
    expect(placed).toEqual(["sd"]);
    expect(unresolved).toEqual([]);
  });

  it("exposes omitted marks deterministically in buildViewScene and buildSheetSceneFor", () => {
    const crop = { min: { x: -500, y: -500 }, max: { x: 500, y: 500 } };
    const tight = withPlanView(basePair(), crop);
    const built = buildViewScene(tight, "plan");
    const texts = built.scene.primitives.filter((p) => p.kind === "text").map((p) => p.text);
    expect(texts).toEqual([]);
    expect(built.scene.unresolvedPartMarks).toEqual([
      {
        partId: "sd",
        text: "DIFFUSER-101",
        reason: "no_fitting_candidate",
        candidatesTried: 66,
        rejectedByCrop: 66,
        viewId: "plan",
      },
      {
        partId: "vd",
        text: "DAMPER-101",
        reason: "no_fitting_candidate",
        candidatesTried: 66,
        rejectedByCrop: 66,
        viewId: "plan",
      },
    ]);

    const onSheet = apply(tight, [
      { type: "create_sheet", sheetId: "sheet-1", number: "M-101", name: "Tight Crop" },
      { type: "place_viewport", viewportId: "vp-1", sheetId: "sheet-1", viewId: "plan", center: { x: 200, y: 200 } },
    ]);
    const sheetScene = buildSheetSceneFor(onSheet, "sheet-1", { projectName: "Synthetic", projectNumber: "2402", firmName: "Test" });
    expect(sheetScene.unresolvedPartMarks).toEqual(built.scene.unresolvedPartMarks);
    const proof = sheetProof(onSheet, "sheet-1");
    expect(proof.counts.part_mark_omitted).toBe(2);
    expect(proof.findings.filter((f) => f.kind === "part_mark_omitted")).toMatchObject([
      { ids: ["sd"], viewId: "plan", at: { x: 200, y: 200 }, message: expect.stringContaining("DIFFUSER-101") },
      { ids: ["vd"], viewId: "plan", at: { x: 200, y: 196.9 }, message: expect.stringContaining("DAMPER-101") },
    ]);
    expect(sheetProof(onSheet, "sheet-1", { labelsOnly: true }).counts.part_mark_omitted).toBe(0);
    const { unresolvedPartMarks, ...ink } = sheetScene;
    expect(unresolvedPartMarks).toHaveLength(2);
    expect(printSceneHash(sheetScene)).toBe(printSceneHash(ink));

    // Insert and place plan-b before plan-a to verify secondary sorting by viewId and retention of both omissions per part.
    const twoViews = withPlanView(withPlanView(basePair(), crop, {}, "plan-b", "Plan B"), crop, {}, "plan-a", "Plan A");
    const twoViewsSheet = apply(twoViews, [
      { type: "create_sheet", sheetId: "sheet-2", number: "M-102", name: "Two Tight Views" },
      { type: "place_viewport", viewportId: "vp-b", sheetId: "sheet-2", viewId: "plan-b", center: { x: 200, y: 200 } },
      { type: "place_viewport", viewportId: "vp-a", sheetId: "sheet-2", viewId: "plan-a", center: { x: 300, y: 200 } },
    ]);
    const multiScene = buildSheetSceneFor(twoViewsSheet, "sheet-2", { projectName: "Synthetic", projectNumber: "2402", firmName: "Test" });
    expect(sheetProof(twoViewsSheet, "sheet-2").counts.part_mark_omitted).toBe(4);
    expect(multiScene.unresolvedPartMarks).toEqual([
      {
        partId: "sd",
        text: "DIFFUSER-101",
        reason: "no_fitting_candidate",
        candidatesTried: 66,
        rejectedByCrop: 66,
        viewId: "plan-a",
      },
      {
        partId: "sd",
        text: "DIFFUSER-101",
        reason: "no_fitting_candidate",
        candidatesTried: 66,
        rejectedByCrop: 66,
        viewId: "plan-b",
      },
      {
        partId: "vd",
        text: "DAMPER-101",
        reason: "no_fitting_candidate",
        candidatesTried: 66,
        rejectedByCrop: 66,
        viewId: "plan-a",
      },
      {
        partId: "vd",
        text: "DAMPER-101",
        reason: "no_fitting_candidate",
        candidatesTried: 66,
        rejectedByCrop: 66,
        viewId: "plan-b",
      },
    ]);
  });

  it("does not report parts excluded by the view height range as unresolved marks", () => {
    const lowView = withPlanView(basePair(), { min: { x: -500, y: -500 }, max: { x: 500, y: 500 } }, { viewTopMm: 1500 });
    const built = buildViewScene(lowView, "plan");
    expect(built.scene.primitives.filter((p) => p.kind === "text")).toEqual([]);
    expect(built.scene.unresolvedPartMarks).toBeUndefined();
  });

  it("keeps the sparse control unchanged with no unresolvedPartMarks diagnostic", () => {
    const sparse = withPlanView(basePair(), { min: { x: -3000, y: -3000 }, max: { x: 3000, y: 3000 } });
    const built = buildViewScene(sparse, "plan");
    const texts = built.scene.primitives.filter((p) => p.kind === "text").map((p) => p.text).sort();
    expect(texts).toEqual(["DAMPER-101", "DIFFUSER-101"]);
    expect(built.scene.unresolvedPartMarks).toBeUndefined();

    const sparseOnSheet = apply(sparse, [
      { type: "create_sheet", sheetId: "sheet-1", number: "M-101", name: "Sparse Control" },
      { type: "place_viewport", viewportId: "vp-1", sheetId: "sheet-1", viewId: "plan", center: { x: 200, y: 200 } },
    ]);
    expect(sheetProof(sparseOnSheet, "sheet-1").counts.part_mark_omitted).toBe(0);
    expect(buildSheetSceneFor(sparseOnSheet, "sheet-1", { projectName: "Synthetic", projectNumber: "2402", firmName: "Test" }).unresolvedPartMarks).toBeUndefined();
  });
});
