/**
 * @jest-environment node
 *
 * Showcase G-466: a grouped (`itemize: false`) schedule row with one locked
 * item. Editing the row's ZONE cell changes the other two and leaves the
 * locked one, instead of the whole row being refused after confirming. The
 * item list on the sheet prints the new zones, and undo restores them.
 */
import { buildSheetSceneFor, commandSchema, executeCommand, planCommit, sceneToSvg, sheetProof, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { openScheduleWithFallback } from "@permitzip/bim-kernel/schedules";
import { createShowcaseDemoModel } from "../src/seed";
import { SHOWCASE_GROUPED_ROW_SCHEDULE } from "../src/seed/showcase-grouped-row-locks";

const VIEW = "view-sched-g466-zone-markers";
const SHEET = "sheet-g466-grouped-row-locks";

type Changeset = Extract<ReturnType<typeof planCommit>, { ok: true }>["changeset"];

const commit = (head: ModelState, command: Command, history: readonly Changeset[] = []) => {
  const result = withUpgradePolicy(() => true, () => planCommit(head, history, {
    idempotencyKey: `g466-${head.revision}-${command.type}`, baseRevision: head.revision, actor: { id: "person", name: "Person", kind: "human" }, command,
  }));
  if (!result.ok) throw new Error(result.error.message);
  return result;
};

const zones = (model: ModelState) => ["zm-1", "zm-2", "zm-3"].map((id) => {
  const el = model.elements[id];
  return el?.kind === "part" ? el.values.zone_note : undefined;
});

const print = (model: ModelState) => sceneToSvg(buildSheetSceneFor(model, SHEET, { projectName: "MutinyBIM Showcase" })).replace(/\u00a0/g, " ");

describe("Showcase G-466 grouped row edit with a locked item", () => {
  const model = createShowcaseDemoModel("showcase-g466");
  const session = () => openScheduleWithFallback(model, SHOWCASE_GROUPED_ROW_SCHEDULE, { viewId: VIEW, revision: model.revision });

  it("lists the three markers on one row and prints the G-466 sheet", () => {
    expect(["zm-1", "zm-2", "zm-3"].map((id) => model.elements[id]?.kind)).toEqual(["part", "part", "part"]);
    expect(session().rows().rowCount).toBe(1);
    const svg = print(model);
    expect(svg).toContain("GROUPED ROW EDIT WITH A LOCKED ITEM");
    expect(svg).toContain("ZONE MARKERS (ONE ROW)");
    expect(svg).toContain("ZONE MARKERS (EACH ITEM)");
  });

  it("fits the note and both schedule views inside the drawing area in each unit system", () => {
    const metric = executeCommand(model, commandSchema.parse({ type: "set_model_unit_system", unitSystem: "metric", expected: "imperial" }));
    if (!metric.ok) throw new Error(metric.error.message);
    for (const drawing of [model, metric.model]) {
      const proof = sheetProof(drawing, SHEET, { projectName: "MutinyBIM Showcase" });
      expect(proof.findings.filter((item) => item.kind !== "tight")).toEqual([]);
    }
  });

  it("plans the row edit for the two unlocked markers and says the locked one stays", () => {
    const s = session();
    const plan = s.planEdit({ rowKey: s.rows().rowKeys[0]!, columnId: "zone_note", value: "West" });
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.affectedElementIds).toEqual(["zm-1", "zm-3"]);
    expect(plan.confirm).toBe("Changes 2 of 3 items on this row. 1 is locked and stays as it is.");
  });

  it("commits without a lock refusal: the print shows the new zones and undo restores it exactly", () => {
    const s = session();
    const plan = s.planEdit({ rowKey: s.rows().rowKeys[0]!, columnId: "zone_note", value: "West" });
    if (!plan.ok) throw new Error(plan.reason);
    const before = print(model);
    expect(before).not.toContain("West");
    const command: Command = plan.commands.length === 1 ? plan.commands[0]! : commandSchema.parse({ type: "batch_edits", label: "Edit zone", commands: plan.commands });
    const { model: edited, changeset } = commit(model, command);
    expect(zones(edited)).toEqual(["West", "South", "West"]);
    expect(print(edited)).toContain("West");
    const { model: restored } = commit(edited, { type: "undo", revision: changeset.revision }, [changeset]);
    expect(zones(restored)).toEqual(["North", "South", "East"]);
    expect(print(restored)).toBe(before);
  });
});
