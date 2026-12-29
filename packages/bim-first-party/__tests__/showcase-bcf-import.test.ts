/** @jest-environment node */
import { drawingCaps, BCF_TOPIC_PROVIDER, buildSheetSceneFor, evaluateFormSchedule, planCommit, sceneToSvg, withUpgradePolicy, type Changeset, type Command, type ModelState } from "@permitzip/bim-kernel";
import { createShowcaseDemoModel } from "../src/seed";
import { BCF_IMPORT_SHOWCASE_FOREIGN_GLOBAL_ID, BCF_IMPORT_SHOWCASE_QUESTION, BCF_IMPORT_SHOWCASE_SHEET, BCF_IMPORT_SHOWCASE_TOPIC, BCF_IMPORT_SHOWCASE_VIEW } from "../src/seed/showcase-bcf-import";

let model: ModelState;
beforeAll(() => {
  model = createShowcaseDemoModel("showcase-bcf-import");
}, 300_000);

const print = (m: ModelState) => sceneToSvg(buildSheetSceneFor(m, BCF_IMPORT_SHOWCASE_SHEET, { projectName: "Showcase" })).replace(/\u00a0/g, " ");

function table(m: ModelState) {
  const view = m.elements[BCF_IMPORT_SHOWCASE_VIEW];
  if (view?.kind !== "view" || !view.props?.formSchedule) throw new Error("Missing BCF import form.");
  return evaluateFormSchedule(m, view.props.formSchedule);
}

describe("G-982 questions from BCF files", () => {
  it("puts G-982 in the sheet list once, with the imported questions table on it", () => {
    expect(model.elements[BCF_IMPORT_SHOWCASE_SHEET]).toMatchObject({ kind: "sheet", number: "G-982", title: "BCF IMPORT" });
    expect(Object.values(model.elements).filter((e) => e.kind === "sheet" && Reflect.get(e, "number") === "G-982")).toHaveLength(1);
    const placed = Object.values(model.elements).filter((e) => e.kind === "viewport" && Reflect.get(e, "sheetId") === BCF_IMPORT_SHOWCASE_SHEET).map((e) => Reflect.get(e, "viewId"));
    expect(placed).toEqual([BCF_IMPORT_SHOWCASE_VIEW]);
    const svg = print(model);
    expect(svg).toContain("BCF TOPIC");
    expect(svg).toContain(drawingCaps(BCF_IMPORT_SHOWCASE_TOPIC.slice(0, 18)));
    expect(svg.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ")).toContain(drawingCaps("Closer bracket clashes"));
  });

  it("the first file made one question on D104 that keeps its topic GUID, names the duct Showcase lacks and carries the comment as a reply", () => {
    const q = model.elements[BCF_IMPORT_SHOWCASE_QUESTION];
    expect(model.elements[`${BCF_IMPORT_SHOWCASE_QUESTION}.reply.1`]).toMatchObject({
      kind: "question_reply", reply: { at: "2026-12-20T13:30:00.000Z" },
    });
    expect(q).toMatchObject({ kind: "question", status: "open", askOf: "Architect", anchor: { elementIds: ["d-104"] }, externalRefs: [{ provider: BCF_TOPIC_PROVIDER, ref: BCF_IMPORT_SHOWCASE_TOPIC }] });
    expect(String(Reflect.get(q!, "text"))).toContain(`IFC objects not matched in this model: ${BCF_IMPORT_SHOWCASE_FOREIGN_GLOBAL_ID}.`);
    const { grid, problem } = table(model);
    expect(problem).toBeNull();
    expect(grid.rows).toHaveLength(1);
    expect(grid.rowIds[0]).toEqual([BCF_IMPORT_SHOWCASE_QUESTION, "d-104"]);
    expect(grid.rows[0]!.slice(1)).toEqual([BCF_IMPORT_SHOWCASE_TOPIC, "open", "1", "d-104"]);
  });

  it("is drawn from the model: a reply changes the print, and undo prints it back exactly", () => {
    const before = print(model);
    const actor = { id: "campus-eor", name: "Campus EOR", kind: "human" as const };
    const commit = (head: ModelState, command: Command, history: readonly Changeset[] = []) => {
      const result = withUpgradePolicy(() => true, () => planCommit(head, [], {
        idempotencyKey: "g982-" + command.type, baseRevision: head.revision, actor, command,
      }, () => "2026-12-27T10:00:00.000Z", history));
      if (!result.ok) throw new Error(result.error.message);
      return result;
    };
    const { model: replied, changeset } = commit(model, { type: "reply_question", questionId: BCF_IMPORT_SHOWCASE_QUESTION, text: "Closer moved to the push side; frame head unchanged." } as Command);
    expect(print(replied)).not.toBe(before);
    expect(table(replied).grid.rows[0]?.[3]).toBe("2");
    const { model: undone } = commit(replied, { type: "undo", revision: changeset.revision } as Command, [changeset]);
    expect(print(undone)).toBe(before);
  });
});
