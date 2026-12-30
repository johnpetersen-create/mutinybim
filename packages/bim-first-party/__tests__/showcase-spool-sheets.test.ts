/**
 * @jest-environment node
 *
 * Showcase sheets M-620 to M-622 (#2293): the data hall's 4 in. liquid
 * cooling return header in prefab spools of 48 ft at most. SP-101 is the
 * first two legs and both elbows; SP-102 the last leg, joined in the field.
 * Each sheet prints its spool's cut list from the model each time: moving the
 * header changes the print and undo restores it exactly. Beside the block, an
 * isometric of the spool alone: a 3D view that draws the spool's pipe and
 * fittings and nothing else.
 */
import {
  SPOOL_VALUE_KEY, buildSheetSceneFor, dimensionValues, planCommit, sceneToSvg, sheetProof, spoolNumbers, spoolTakeoff, view3dShownElements, withUpgradePolicy,
  type Changeset, type Command, type DrawingItem, type ModelState, type ViewElement,
} from "@permitzip/bim-kernel";
import { createShowcaseDemoModel, showcaseInUnits } from "../src/seed";
import { SPOOL_SCHEDULE_SHEET, SPOOL_SEGMENTS, SPOOL_SYSTEM, spoolIsoViewId, spoolIsoViewportId, spoolSheetId } from "../src/seed/showcase-spool-sheets";

let model: ModelState;
beforeAll(() => {
  model = createShowcaseDemoModel("showcase-spool-sheets");
}, 300_000);

const scene = (m: ModelState, sheet: string) => buildSheetSceneFor(m, sheet, { projectName: "Showcase" });
const print = (m: ModelState, sheet: string) => sceneToSvg(scene(m, sheet)).replace(/\u00a0/g, " ");
/** Every word the sheet prints: its live blocks' lines, then the title block's text. */
const words = (m: ModelState, sheet: string) => {
  const sc = scene(m, sheet);
  const blocks = (sc.textBlocks ?? []).flatMap((b) => b.layout.lines.map((l) => l.pieces.map((p) => p.text).join("").trim()));
  return [...blocks, ...sc.primitives.flatMap((p) => (p.kind === "text" ? [p.text] : []))].join(" ").replace(/\u00a0/g, " ");
};
const actor = { id: "m600-test", name: "Spool sheet test", kind: "human" } as const;
const commit = (head: ModelState, command: Command, history: readonly Changeset[] = []) => {
  const result = withUpgradePolicy(() => true, () => planCommit(head, [], {
    idempotencyKey: `m600-${command.type}`, baseRevision: head.revision, actor, command,
  }, () => "2026-12-27T12:00:00.000Z", history));
  if (!result.ok) throw new Error(result.error.message);
  return result;
};
/** A short-radius 4 in. steel elbow's take-out: R = 1.0 x 114.3 mm OD, R tan 45°. */
const ELBOW = 114.3;

describe("Showcase M-620 to M-622: prefab spool sheets", () => {
  it("stores two spools on the header and draws a sheet for each, plus the schedule", () => {
    expect(spoolNumbers(model.elements)).toEqual(["SP-101", "SP-102"]);
    const [s1, s2, s3] = SPOOL_SEGMENTS.map((id) => model.elements[id]);
    expect([s1, s2, s3].map((s) => s?.kind === "run_segment" ? s.values?.[SPOOL_VALUE_KEY] : null)).toEqual(["SP-101", "SP-101", "SP-102"]);
    expect(model.elements[SPOOL_SCHEDULE_SHEET]).toMatchObject({ kind: "sheet", number: "M-620" });
    expect(model.elements[spoolSheetId("SP-101")]).toMatchObject({ kind: "sheet", number: "M-621" });
    expect(model.elements[spoolSheetId("SP-102")]).toMatchObject({ kind: "sheet", number: "M-622" });
    for (const n of ["M-620", "M-621", "M-622"]) {
      expect(Object.values(model.elements).filter((e) => e.kind === "sheet" && !("deleted" in e && e.deleted) && Reflect.get(e, "number") === n)).toHaveLength(1);
    }
  });

  it("cuts the hand-worked lengths: centre to centre less each elbow's 114.3 mm", () => {
    const a = spoolTakeoff(model.elements, "SP-101");
    expect(a.problems).toEqual([]);
    expect(a.pieces.map((p) => [p.segmentId, Math.round(p.cutLengthMm * 10) / 10])).toEqual([
      ["show-hall-return-s1", Math.round((3658 - ELBOW) * 10) / 10],
      ["show-hall-return-s2", Math.round((8535 - 2 * ELBOW) * 10) / 10],
    ]);
    expect(a.fittingIds).toEqual(["show-hall-return-f1", "show-hall-return-f2"]);
    expect([a.joints.shop, a.joints.field, a.joints.open]).toEqual([3, 1, 1]);
    const b = spoolTakeoff(model.elements, "SP-102");
    expect(b.pieces.map((p) => Math.round(p.cutLengthMm * 10) / 10)).toEqual([Math.round((3657 - ELBOW) * 10) / 10]);
    expect(b.joints.list.filter((j) => j.kind === "field")).toEqual([{ kind: "field", at: "show-hall-return-s3 start", to: "show-hall-return-f2", toSpool: "SP-101" }]);
    expect(b.systems).toEqual([{ id: SPOOL_SYSTEM, name: "Data Hall Liquid Cooling Return" }]);
  });

  it("prints the cut list, fittings and joints on each sheet and the spools on the schedule", () => {
    const a = words(model, spoolSheetId("SP-101"));
    expect(a).toContain("SPOOL SP-101");
    expect(a).toContain("CUT LIST");
    expect(a).toContain("JOINTS: 3 shop, 1 field, 1 open end");
    expect(a).toContain("field joint at show-hall-return-f2 b to show-hall-return-s3 (spool SP-102)");
    expect(words(model, spoolSheetId("SP-102"))).toContain("JOINTS: 0 shop, 1 field, 1 open end");
    const sched = words(model, SPOOL_SCHEDULE_SHEET);
    expect(sched).toContain("SP-101 · 2 pieces");
    expect(sched).toContain("SP-102 · 1 piece");
    expect(sched).toContain("2 spools");
  });

  it("puts an isometric of the spool alone beside each block: its pipe and fittings, nothing else", () => {
    const shown = (n: string) => view3dShownElements(model, model.elements[spoolIsoViewId(n)] as ViewElement).map((e) => e.id).sort();
    expect(shown("SP-101")).toEqual(["show-hall-return-f1", "show-hall-return-f2", "show-hall-return-s1", "show-hall-return-s2"]);
    expect(shown("SP-102")).toEqual(["show-hall-return-s3"]);
    for (const n of ["SP-101", "SP-102"]) {
      expect(model.elements[spoolIsoViewId(n)]).toMatchObject({ kind: "view", viewType: "three_d", props: { detailLevel: "fine", locked: true, phaseId: "phase-2-data-center" } });
      expect(model.elements[spoolIsoViewportId(n)]).toMatchObject({ kind: "viewport", sheetId: spoolSheetId(n), viewId: spoolIsoViewId(n) });
    }
    // Each isometric carries piece marks (P1, P2), fitting marks (F1, F2) and true cut-length 3D dimensions.
    const sp101View = model.elements[spoolIsoViewId("SP-101")] as ViewElement;
    const sp101Items = Object.values(model.elements).filter((e): e is DrawingItem => e.kind === "drawing_item" && e.ownerId === sp101View.id);
    const sp101Dims = sp101Items.filter((e) => e.shape === "dimension");
    expect(sp101Dims).toHaveLength(2);
    const sp101Takeoff = spoolTakeoff(model.elements, "SP-101");
    const dimVals = sp101Dims.flatMap((d) => dimensionValues(model, sp101View, d)).sort((a, b) => a - b);
    expect(dimVals[0]).toBeCloseTo(sp101Takeoff.pieces[0]!.cutLengthMm, 1);
    expect(dimVals[1]).toBeCloseTo(sp101Takeoff.pieces[1]!.cutLengthMm, 1);
    const sp101Svg = print(model, spoolSheetId("SP-101"));
    for (const mark of ["P1", "P2", "F1", "F2"]) expect(sp101Svg).toContain(mark);
    const sp102Svg = print(model, spoolSheetId("SP-102"));
    expect(sp102Svg).toContain("P1");
    // The next spool's pipe at the shared elbow is in each box, and hidden there.
    expect((model.elements[spoolIsoViewId("SP-101")] as ViewElement).props?.hiddenElementIds).toContain("show-hall-return-s3");
    expect((model.elements[spoolIsoViewId("SP-102")] as ViewElement).props?.hiddenElementIds).toContain("show-hall-return-f2");
    expect(words(model, spoolSheetId("SP-101"))).toContain("SPOOL SP-101 ISOMETRIC (M-621)");
  });

  it("passes Print Proof without overlaps or text out of bounds in both imperial and metric", () => {
    for (const variant of [model, showcaseInUnits(model, "metric")]) {
      for (const n of ["SP-101", "SP-102"]) {
        const bad = sheetProof(variant, spoolSheetId(n), { projectName: "Showcase" }).findings.filter((f) => ["collision", "title_block_overflow", "viewport_overhang", "viewport_overlap", "note_overhang"].includes(f.kind));
        expect(bad.map((f) => `${f.kind}: ${f.message}`)).toEqual([]);
      }
    }
  });

  it("draws from the model each time: stretching the last leg changes the print and undo restores it exactly", () => {
    const sheet = spoolSheetId("SP-102");
    const before = print(model, sheet);
    const schedule = print(model, SPOOL_SCHEDULE_SHEET);
    const { model: edited, changeset } = commit(model, { type: "drag_run", elementId: "show-hall-return-s3", delta: { x: 0, y: -304.8, z: 0 }, grip: "end" });
    expect(spoolTakeoff(edited.elements, "SP-102").pieces[0]?.cutLengthMm).toBeCloseTo(3657 + 304.8 - ELBOW, 3);
    expect(print(edited, sheet)).not.toBe(before);
    expect(print(edited, SPOOL_SCHEDULE_SHEET)).not.toBe(schedule);
    const { model: restored } = commit(edited, { type: "undo", revision: changeset.revision }, [changeset]);
    expect(print(restored, sheet)).toBe(before);
    expect(print(restored, SPOOL_SCHEDULE_SHEET)).toBe(schedule);
  });

  it("follows a renumber: moving the last leg into SP-101 empties SP-102's sheet", () => {
    const { model: cleared } = commit(model, { type: "set_element_values", elementIds: ["show-hall-return-s3"], values: { [SPOOL_VALUE_KEY]: "SP-101" } });
    expect(spoolNumbers(cleared.elements)).toEqual(["SP-101"]);
    expect(words(cleared, spoolSheetId("SP-102"))).toContain("SPOOL SP-102: no pipe segment carries this number.");
    expect(words(cleared, spoolSheetId("SP-101"))).toContain("JOINTS: 4 shop, 0 field, 2 open ends");
  });
});
