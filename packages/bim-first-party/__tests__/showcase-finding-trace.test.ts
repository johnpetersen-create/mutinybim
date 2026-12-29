/** @jest-environment node */
import { drawingCaps, buildSheetSceneFor, planCommit, sheetsShowingElements, renderFieldBlock, sceneToSvg, sheetFieldBlocks, withUpgradePolicy, type Changeset, type Command, type ModelState } from "@permitzip/bim-kernel";
import { decisionReach, findingTrace, lintFindingRef } from "@permitzip/bim-kernel/findings";
import { evaluateClashes } from "@permitzip/bim-script";
import { createShowcaseDemoModel } from "../src/seed";
import {
  FEEDBACK_LOG_BEAM, FEEDBACK_LOG_BLOCKS, FEEDBACK_LOG_COLUMNS, FEEDBACK_LOG_DECISION, FEEDBACK_LOG_DETERMINATION, FEEDBACK_LOG_DUCT, FEEDBACK_LOG_FINDING, FEEDBACK_LOG_FINDING_VERSION, FEEDBACK_LOG_GROUP,
  FEEDBACK_LOG_PLAN, FEEDBACK_LOG_RFI, FEEDBACK_LOG_RFI_NUMBER, FEEDBACK_LOG_SHEET,
} from "../src/seed/showcase-finding-trace";

let model: ModelState;
beforeAll(() => {
  model = createShowcaseDemoModel("showcase-finding-trace");
}, 300_000);

const ids = [FEEDBACK_LOG_DUCT, FEEDBACK_LOG_BEAM];
const actor = { id: "campus-eor", name: "Campus EOR", kind: "human" } as const;
const print = (m: ModelState) => sceneToSvg(buildSheetSceneFor(m, FEEDBACK_LOG_SHEET, { projectName: "Showcase" })).replace(/\u00a0/g, " ");
const blockText = (m: ModelState, itemId: string) => {
  const item = sheetFieldBlocks(m, FEEDBACK_LOG_SHEET as never).find((b) => b.id === itemId);
  if (!item?.block) throw new Error(`Missing block ${itemId}`);
  return renderFieldBlock(m, item.block).text;
};
const clashes = (m: ModelState) => evaluateClashes(m, { ids, involving: true, scope: "all" }).map((f) => lintFindingRef(f, m, "main"));
const commit = (head: ModelState, command: Command, history: readonly Changeset[] = []) => {
  const result = withUpgradePolicy(() => true, () => planCommit(head, [], { idempotencyKey: `g962-${command.type}-${history.length}`, baseRevision: head.revision, actor, command }, () => "2026-12-27T12:00:00.000Z", history));
  if (!result.ok) throw new Error(result.error.message);
  return result;
};

describe("G-962 feedback log", () => {
  it("is in the sheet list once, with the plan of the duct and beam and the three log blocks", () => {
    expect(model.elements[FEEDBACK_LOG_SHEET]).toMatchObject({ kind: "sheet", number: "G-962", title: "FEEDBACK LOG" });
    expect(Object.values(model.elements).filter((e) => e.kind === "sheet" && Reflect.get(e, "number") === "G-962")).toHaveLength(1);
    const placed = Object.values(model.elements).filter((e) => e.kind === "viewport" && Reflect.get(e, "sheetId") === FEEDBACK_LOG_SHEET).map((e) => Reflect.get(e, "viewId"));
    expect(placed).toEqual([FEEDBACK_LOG_PLAN]);
    expect(sheetFieldBlocks(model, FEEDBACK_LOG_SHEET as never).map((b) => b.id).sort()).toEqual(Object.values(FEEDBACK_LOG_BLOCKS).sort());
  });

  it("prints each record as the model holds it", () => {
    expect(blockText(model, FEEDBACK_LOG_BLOCKS.rfi)).toBe([
      `${FEEDBACK_LOG_RFI_NUMBER}: Answered`,
      "The supply duct runs through beam B-1 at grid C. Can it pass under the beam?",
      "Answered 2026-11-03: Yes. Drop the duct 300 mm under the beam; see the determination.",
    ].join("\n"));
    expect(blockText(model, FEEDBACK_LOG_BLOCKS.determination)).toBe([
      "Duct drops 300 mm under beam B-1: Recorded 2026-11-03 by R. Example",
      "Beam B-1 can't take a hole that size near its support. The ceiling has room for the duct 300 mm lower.",
    ].join("\n"));
    expect(blockText(model, FEEDBACK_LOG_BLOCKS.decision)).toMatch(/^clash-hard, duct D-1 in beam B-1: Accepted 2026-11-04 by Campus EOR\nKnown clash: .*RFI G962-RFI-1\./);
    const svg = print(model);
    for (const words of ["Accepted 2026-11-04", `${FEEDBACK_LOG_RFI_NUMBER}: Answered`, "Answered 2026-11-03", "Recorded 2026-11-03"]) expect(svg).toContain(drawingCaps(words));
  });

  it("reads the clash as accepted, citing the RFI, with the determination that answers it", () => {
    const trace = findingTrace(model, { elementIds: ids, findings: clashes(model), givenSources: ["lint_rule"] });
    expect(trace.missingElementIds).toEqual([]);
    expect(trace.entries.map((e) => [e.findingId, e.standing])).toEqual([[FEEDBACK_LOG_FINDING, "accepted_known"]]);
    const [clash] = trace.entries;
    expect(clash).toMatchObject({
      found: true, rule: "clash-hard", severity: "blocking", standing: "accepted_known", standingWords: "Accepted", subjects: [FEEDBACK_LOG_BEAM, FEEDBACK_LOG_DUCT],
      decision: { action: "accepted_known", decidedBy: "Campus EOR", decidedAt: "2026-11-04T15:00:00.000Z", sourceVersion: FEEDBACK_LOG_FINDING_VERSION, inherited: false },
      retracted: null,
    });
    expect(clash?.links.questions).toEqual([{ kind: "question", id: FEEDBACK_LOG_RFI, label: FEEDBACK_LOG_RFI_NUMBER, status: "answered", how: "cited" }]);
    expect(clash?.links.determinations).toEqual([expect.objectContaining({ id: FEEDBACK_LOG_DETERMINATION, how: "answers", status: "recorded" })]);
  });

  it("from the RFI, reaches the clash, both elements, the determination and this sheet", () => {
    const reach = decisionReach(model, { questionId: FEEDBACK_LOG_RFI });
    expect(reach?.elements).toEqual([FEEDBACK_LOG_BEAM, FEEDBACK_LOG_DUCT]);
    expect(reach?.findings.map((f) => f.findingId)).toEqual([FEEDBACK_LOG_FINDING]);
    expect(reach?.determinations.map((d) => d.id)).toEqual([FEEDBACK_LOG_DETERMINATION]);
    // The log's group is hidden everywhere but G-962's plan, so no other sheet draws the duct or the beam.
    expect(reach?.sheets.map((s) => s.sheetNumber)).toEqual(["G-962"]);
    const back = decisionReach(model, { determinationId: FEEDBACK_LOG_DETERMINATION });
    expect(back?.questions.map((q) => q.id)).toEqual([FEEDBACK_LOG_RFI]);
    expect(back?.elements).toEqual([FEEDBACK_LOG_BEAM, FEEDBACK_LOG_DUCT]);
  });

  it("lists only G-962 as showing the log's duct, beam and columns: every other view hides the group", () => {
    const shown = sheetsShowingElements(model, [...ids, ...FEEDBACK_LOG_COLUMNS]);
    expect(shown.map((s) => [s.sheetNumber, s.viewIds, s.matchedElementIds])).toEqual([["G-962", [FEEDBACK_LOG_PLAN], [FEEDBACK_LOG_DUCT]]]);
    // The plan is drawn for mechanical: the duct is its own work, the beam and columns are structure. Hide the group there too and no sheet shows any of them.
    const { model: hidden } = commit(model, { type: "set_view_properties", viewId: FEEDBACK_LOG_PLAN, props: { groupDisplay: { [FEEDBACK_LOG_GROUP]: "hide" } } } as Command);
    expect(sheetsShowingElements(hidden, [...ids, ...FEEDBACK_LOG_COLUMNS])).toEqual([]);
  });

  it("is live: taking the decision back changes the sheet, and undo prints it exactly as before", () => {
    const before = print(model);
    const { model: taken, changeset } = commit(model, {
      type: "record_finding_disposition", findingId: FEEDBACK_LOG_FINDING, sourceVersion: FEEDBACK_LOG_FINDING_VERSION, action: "retracted",
      reason: "The duct was installed in the beam after all; review it again.", at: "2026-12-01T09:00:00.000Z",
    } as Command);
    expect(taken.elements[FEEDBACK_LOG_DECISION]).toBeDefined();
    // The decision is stamped with the commit's clock.
    expect(blockText(taken, FEEDBACK_LOG_BLOCKS.decision)).toBe("clash-hard, duct D-1 in beam B-1: Taken back 2026-12-27 by Campus EOR\nThe duct was installed in the beam after all; review it again.");
    const after = print(taken);
    expect(after).not.toBe(before);
    expect(after).toContain("TAKEN BACK 2026-12-27");
    const reopened = findingTrace(taken, { elementIds: ids, findings: clashes(taken), givenSources: ["lint_rule"] }).entries.find((e) => e.findingId === FEEDBACK_LOG_FINDING);
    expect(reopened).toMatchObject({ standing: "open", standingWords: "Open: the decision was taken back", decision: null, retracted: { by: "Campus EOR", at: "2026-12-27T12:00:00.000Z" } });
    const { model: restored } = commit(taken, { type: "undo", revision: changeset.revision } as Command, [changeset]);
    expect(print(restored)).toBe(before);
  });

  it("is live: asking the RFI again changes its block", () => {
    const { model: asked } = commit(model, { type: "set_question_status", questionIds: [FEEDBACK_LOG_RFI], status: "open", at: "2026-12-02T09:00:00.000Z" } as Command);
    const lines = blockText(asked, FEEDBACK_LOG_BLOCKS.rfi).split("\n");
    // Open again: no answer date and no answer, each printed as an empty field.
    expect([lines[0], lines[2]]).toEqual([`${FEEDBACK_LOG_RFI_NUMBER}: Open`, "Answered —: —"]);
    expect(print(asked)).not.toBe(print(model));
  });
});
