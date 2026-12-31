/**
 * @jest-environment node
 * @mutinybim-bare-kernel
 */
import {
  asElementId,
  asRevision,
  DEFAULT_SETTINGS,
  executeCommand,
  feedbackLogEntries,
  renderCalcBlock,
  sheetProof,
  withUpgradePolicy,
  type Command,
  type ModelState,
} from "../src";
import {
  calcSheetTemplate,
  FEEDBACK_LOG_SHEET,
  FEEDBACK_LOG_SHEET_ID,
  feedbackLogInputFromOptions,
  feedbackLogSheetOptions,
} from "../src/calc-sheets";

const ACTOR = { id: "user-reviewer", name: "B. Reviewer", kind: "human" } as const;

function applyAll(initial: ModelState, commands: readonly Command[]): ModelState {
  let state = initial;
  for (const cmd of commands) {
    const res = withUpgradePolicy(() => true, () => executeCommand(state, cmd, { actor: ACTOR }));
    if (!res.ok) throw new Error(`Command ${cmd.type} failed: ${JSON.stringify(res.error)}`);
    state = res.model;
  }
  return state;
}

describe("live status-filterable feedback log schedule (#2261)", () => {
  const level1 = asElementId("lvl-1");
  const w1 = asElementId("wall-1");
  const w2 = asElementId("wall-2");
  const findingAccepted = `lint_rule:clash-hard:${w1}|${w2}`;
  const findingWaived = `lint_rule:clearance:${w1}`;

  function buildModel(): ModelState {
    const empty: ModelState = { modelId: "feedback-log-test", revision: asRevision(0), elements: {}, connections: [], settings: { ...DEFAULT_SETTINGS, unitSystem: "metric" } };
    return applyAll(empty, [
      { type: "create_level", levelId: level1, name: "Level 1", elevationMm: 0 },
      { type: "create_element", elementId: w1, kind: "wall", levelId: level1, placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 4000, y: 0 } }, size: { thicknessMm: 150, heightMm: 3000 }, values: { mark: "W-1" } },
      { type: "create_element", elementId: w2, kind: "wall", levelId: level1, placement: { kind: "line", start: { x: 0, y: 3000 }, end: { x: 4000, y: 3000 } }, size: { thicknessMm: 150, heightMm: 3000 }, values: { mark: "W-2" } },
      {
        type: "add_question",
        questions: [
          { questionId: "q-open", type: "field_verify", number: "FV-10", askOf: "Contractor", text: "Verify wall W-1 offset on site.", anchor: { elementIds: [w1] } },
          { questionId: "q-ans", type: "question", number: "Q-11", askOf: "Structural", text: "Confirm wall W-2 thickness.", anchor: { elementIds: [w2] } },
        ],
      },
      { type: "answer_question", questionId: "q-ans", answer: "Keep 150 mm.", at: "2026-11-05T12:00:00.000Z" },
      { type: "record_finding_disposition", findingId: findingAccepted, sourceVersion: "1", action: "accepted_known", reason: "Accepted known tolerance.", at: "2026-11-06T12:00:00.000Z" },
      { type: "record_finding_disposition", findingId: findingWaived, sourceVersion: "1", action: "waived", reason: "Waived per field review.", at: "2026-11-06T13:00:00.000Z" },
      {
        type: "record_determination",
        determinationId: "det-active",
        subject: { kind: "element", id: w1 },
        key: "layout.wall_offset",
        value: "600 mm",
        title: "Wall W-1 offset decision",
        reasoning: "Shift wall clear of footing.",
        privateNote: "PRIVATE QA NOTE MUST NOT APPEAR",
        decidedBy: "B. Reviewer",
        decidedAt: "2026-11-07T09:00:00.000Z",
        confidence: "high",
      },
      {
        type: "record_divergence",
        divergenceId: "div-1",
        designBasis: { elementIds: [w2] },
        approvedProduct: { label: "Alternate framing stud" },
        approvedBy: "B. Reviewer",
        at: "2026-11-08T09:00:00.000Z",
        notes: "Approved field substitution.",
      },
    ] as Command[]);
  }

  it("filters live across statuses, kinds, and elementIds while stripping private notes", () => {
    const model = buildModel();
    const all = feedbackLogEntries(model);
    expect(all.total).toBe(6);
    expect(all.byKind).toEqual({ question: 2, finding_decision: 2, determination: 1, divergence: 1 });
    expect(JSON.stringify(all)).not.toContain("PRIVATE QA NOTE MUST NOT APPEAR");

    const openOnly = feedbackLogEntries(model, { statuses: ["open"] });
    expect(openOnly.entries.map((e) => e.label)).toEqual(["FV-10"]);

    const acceptedOrWaived = feedbackLogEntries(model, { statuses: ["ACCEPTED_KNOWN", "waived"] });
    expect(acceptedOrWaived.entries.map((e) => e.status).sort()).toEqual(["accepted_known", "waived"]);

    const activeDeterminations = feedbackLogEntries(model, { statuses: ["active"], kinds: ["determination"] });
    expect(activeDeterminations.entries.map((e) => e.id)).toEqual(["det-active"]);
    expect(feedbackLogEntries(model, { statuses: ["recorded"], kinds: ["determination"] }).entries.map((e) => e.id)).toEqual(["det-active"]);

    const w2Only = feedbackLogEntries(model, { elementIds: [w2] });
    expect(w2Only.entries.map((e) => e.id).sort()).toEqual(["div-1", expect.stringMatching(/^fd-/), "q-ans"]);
  });

  it("renders live as kernel.feedback_log calc block, updates when records change, and prints cleanly on a sheet", () => {
    expect(calcSheetTemplate(FEEDBACK_LOG_SHEET_ID)).toBe(FEEDBACK_LOG_SHEET);
    const model = buildModel();
    const options = feedbackLogSheetOptions({ statuses: ["open"], title: "Open Feedback Log" });
    expect(feedbackLogInputFromOptions(options)).toEqual({ statuses: ["open"], title: "Open Feedback Log" });

    const beforeRender = renderCalcBlock(model, { template: FEEDBACK_LOG_SHEET_ID, options }, undefined);
    expect(beforeRender.unresolved).toEqual([]);
    expect(beforeRender.text).toContain("FV-10");
    expect(beforeRender.text).not.toContain("Q-11");

    // Live update: answer FV-10 and retract findingWaived -> FV-10 leaves "open" and findingWaived enters "open"!
    const updated = applyAll(model, [
      { type: "answer_question", questionId: "q-open", answer: "Verified at +600 mm.", at: "2026-11-10T10:00:00.000Z" },
      { type: "record_finding_disposition", findingId: findingWaived, sourceVersion: "1", action: "retracted", reason: "Re-opened for site check.", at: "2026-11-10T11:00:00.000Z" },
    ] as Command[]);

    const afterRender = renderCalcBlock(updated, { template: FEEDBACK_LOG_SHEET_ID, options }, undefined);
    expect(afterRender.text).not.toContain("FV-10");
    expect(afterRender.text).toContain(findingWaived);
    expect(afterRender.text).toContain("Open (retracted)");

    // additionalReads watches every feedback kind
    const watch = FEEDBACK_LOG_SHEET.additionalReads!(updated, { options });
    expect(watch({ id: "x", kind: "question" } as never)).toBe(true);
    expect(watch({ id: "x", kind: "finding_disposition" } as never)).toBe(true);
    expect(watch({ id: "x", kind: "determination" } as never)).toBe(true);
    expect(watch({ id: "x", kind: "divergence" } as never)).toBe(true);
    expect(watch({ id: "x", kind: "wall" } as never)).toBe(false);

    // Place on a sheet and run sheetProof -> 0 collisions!
    const withSheet = applyAll(model, [
      { type: "create_sheet", sheetId: "sheet-fb", number: "G-964", name: "FEEDBACK LOG SCHEDULE", discipline: "general", titleBlock: "ansi_b_mutinybim" },
      {
        type: "add_field_block",
        itemId: "blk-fb-open",
        sheetId: "sheet-fb",
        at: { x: 20, y: 25 },
        textSize: 1.9,
        block: {
          template: "OPEN FEEDBACK LOG",
          title: "OPEN FEEDBACK LOG",
          calc: { template: FEEDBACK_LOG_SHEET_ID, options },
          graphics: { maxWidthMm: 320 },
        },
      },
    ] as Command[]);

    const proof = sheetProof(withSheet, "sheet-fb");
    expect(proof.findings).toEqual([]);
  });
});
