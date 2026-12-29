/** @jest-environment node */
import { bcfTopicPlans, buildSheetSceneFor, evaluateFormSchedule, planCommit, sceneToSvg, withUpgradePolicy, type Changeset, type Command, type ModelState } from "@permitzip/bim-kernel";
import { createShowcaseDemoModel } from "../src/seed";
import { BCF_TOPICS_SHOWCASE_3D_VIEW, BCF_TOPICS_SHOWCASE_QUESTION, BCF_TOPICS_SHOWCASE_SHEET, BCF_TOPICS_SHOWCASE_VIEW } from "../src/seed/showcase-bcf-topics";

let model: ModelState;
beforeAll(() => {
  model = createShowcaseDemoModel("showcase-bcf-topics");
}, 300_000);

const print = (m: ModelState) => sceneToSvg(buildSheetSceneFor(m, BCF_TOPICS_SHOWCASE_SHEET, { projectName: "Showcase" })).replace(/\u00a0/g, " ");

function table(m: ModelState) {
  const view = m.elements[BCF_TOPICS_SHOWCASE_VIEW];
  if (view?.kind !== "view" || !view.props?.formSchedule) throw new Error("Missing BCF topics form.");
  return evaluateFormSchedule(m, view.props.formSchedule);
}

describe("G-980 BCF 3.0 topics", () => {
  it("puts G-980 in the sheet list once, with the topics table on it", () => {
    expect(model.elements[BCF_TOPICS_SHOWCASE_SHEET]).toMatchObject({ kind: "sheet", number: "G-980", title: "BCF 3.0 TOPICS" });
    expect(Object.values(model.elements).filter((e) => e.kind === "sheet" && Reflect.get(e, "number") === "G-980")).toHaveLength(1);
    const placed = Object.values(model.elements).filter((e) => e.kind === "viewport" && Reflect.get(e, "sheetId") === BCF_TOPICS_SHOWCASE_SHEET).map((e) => Reflect.get(e, "viewId"));
    expect(placed).toEqual([BCF_TOPICS_SHOWCASE_VIEW]);
    const svg = print(model);
    expect(svg).toContain("COMMENTS");
    expect(svg.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ")).toContain("NOTES LEFT");
    expect(svg).toContain("RFI-104");
    expect(svg).not.toContain("CLIENT WALK-THROUGH");
    expect(svg).not.toMatch(/CLIENT WALK-THROUGH/i);
  });

  it("lists every question as the export plans it: RFI-104 with its reply, its orthographic viewpoint and one private note left out", () => {
    const plans = bcfTopicPlans(model);
    const { grid, problem } = table(model);
    expect(problem).toBeNull();
    expect(grid.rows.map((r) => r[0])).toEqual(plans.map((p) => p.title));
    expect(grid.rowIds.map((ids) => ids[0])).toEqual(plans.map((p) => p.questionId));
    const rfi = plans.find((p) => p.questionId === BCF_TOPICS_SHOWCASE_QUESTION)!;
    expect(rfi).toMatchObject({ number: "RFI-104", elementIds: ["d-104"], missingElementIds: [], privateNotesLeftOut: 1 });
    expect(rfi.comments.map((c) => c.text)).toEqual(["Hardware supplier asks for the width before ordering the closer."]);
    expect(rfi.viewpoint).toMatchObject({ viewId: BCF_TOPICS_SHOWCASE_3D_VIEW, camera: { kind: "orthogonal" } });
    const row = grid.rows[plans.indexOf(rfi)]!;
    expect(row.slice(1)).toEqual(["Question / Open", "1", "d-104", "3D — RFI-104 door D104 coordination (orthogonal)", "1"]);
  });

  it("is drawn from the model: a reply changes the print, and undo prints it back exactly", () => {
    const before = print(model);
    const actor = { id: "campus-eor", name: "Campus EOR", kind: "human" as const };
    const commit = (head: ModelState, command: Command, history: readonly Changeset[] = []) => {
      const result = withUpgradePolicy(() => true, () => planCommit(head, [], {
        idempotencyKey: "g980-" + command.type, baseRevision: head.revision, actor, command,
      }, () => "2026-12-21T10:00:00.000Z", history));
      if (!result.ok) throw new Error(result.error.message);
      return result;
    };
    const { model: replied, changeset } = commit(model, { type: "reply_question", questionId: BCF_TOPICS_SHOWCASE_QUESTION, text: "Use 42 in. per A-101." } as Command);
    expect(print(replied)).not.toBe(before);
    const rfiRow = (m: ModelState) => table(m).grid.rows.find((row) => row[0]?.startsWith("RFI-104"));
    expect(rfiRow(replied)?.[2]).toBe("2");
    const { model: undone } = commit(replied, { type: "undo", revision: changeset.revision } as Command, [changeset]);
    expect(print(undone)).toBe(before);
  });
});
