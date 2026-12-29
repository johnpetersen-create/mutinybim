/** @jest-environment node */
import { drawingCaps } from "@permitzip/bim-kernel";
import {
  buildSheetSceneFor, evaluateFormSchedule, sheetProof, sheetViewportOverlaps, planCommit, sceneToSvg, withUpgradePolicy, type Changeset, type Command, type ModelState, type Wall,
} from "@permitzip/bim-kernel";
import { STARTER_TRACE_KEY } from "@permitzip/bim-pack-architecture";
import { createShowcaseDemoModel } from "../src/seed";
import { BUILDING_STARTER_PLAN, BUILDING_STARTER_SCHEDULE, BUILDING_STARTER_SHEET } from "../src/seed/showcase-building-starter";

let model: ModelState;
beforeAll(() => {
  model = createShowcaseDemoModel("showcase-building-starter");
}, 300_000);

function form(m: ModelState) {
  const view = m.elements[BUILDING_STARTER_SCHEDULE];
  if (view?.kind !== "view" || !view.props?.formSchedule) throw new Error("Missing the rule trace schedule.");
  return evaluateFormSchedule(m, view.props.formSchedule);
}
const rows = (m: ModelState) => form(m).grid.rows;
const row = (m: ModelState, key: string) => rows(m).find((r) => r[0] === key);
const print = (m: ModelState) => sceneToSvg(buildSheetSceneFor(m, BUILDING_STARTER_SHEET, { projectName: "Showcase" })).replace(/\u00a0/g, " ");

const actor = { id: "a1120-test", name: "Starter test", kind: "human" } as const;
function commit(head: ModelState, command: Command, history: readonly Changeset[] = []) {
  const result = withUpgradePolicy(() => true, () => planCommit(head, [], {
    idempotencyKey: `a1120-${command.type}-${history.length}`, baseRevision: head.revision, actor, command,
  }, () => "2026-12-27T12:00:00.000Z", history));
  if (!result.ok) throw new Error(result.error.message);
  return result;
}

describe("A-1120 warehouse starter rule trace", () => {
  it("puts A-1120 in the sheet list once, with the warehouse plan and the live trace on it", () => {
    expect(model.elements[BUILDING_STARTER_SHEET]).toMatchObject({ kind: "sheet", number: "A-1120", title: "WAREHOUSE STARTER RULE TRACE" });
    expect(Object.values(model.elements).filter((e) => e.kind === "sheet" && Reflect.get(e, "number") === "A-1120")).toHaveLength(1);
    const placed = Object.values(model.elements).filter((e) => e.kind === "viewport" && Reflect.get(e, "sheetId") === BUILDING_STARTER_SHEET).map((e) => Reflect.get(e, "viewId")).sort();
    expect(placed).toEqual([BUILDING_STARTER_SCHEDULE, BUILDING_STARTER_PLAN].sort());
    expect(sheetViewportOverlaps(model, BUILDING_STARTER_SHEET)).toEqual([]);
    expect(sheetProof(model, BUILDING_STARTER_SHEET, { projectName: "Showcase" }).findings).toEqual([]);
    const svg = print(model);
    for (const words of ["RULE OR GIVEN VALUE", "GIVEN BY THE PERSON", "bay.clear_height", "FIRM", "RULE OF THUMB"]) expect(svg).toContain(drawingCaps(words));
  });

  it("prints every rule with its source and value, and the one given value as given", () => {
    expect(row(model, "bay.clear_height")).toEqual(["bay.clear_height", "GIVEN BY THE PERSON", `34'-0"`, "wall.height, column.height", "13", "13", "0", "0", "selected"]);
    expect(row(model, "bay.width")?.slice(1, 6)).toEqual(["FIRM", `40'-0"`, "wall.length", "8", "8"]);
    expect(row(model, "dock.door_width")?.slice(1, 5)).toEqual(["RULE OF THUMB", `9'-0"`, "opening.width", "4"]);
    // The office is drawn without its room here, so nothing traces its use.
    expect(row(model, "office.use")).toBeUndefined();
    expect(model.elements["a1120-office"]).toBeUndefined();
    // Every traced value, once: 12 walls x 3, 5 doors x 2, 3 columns x 3.
    expect(rows(model).reduce((n, r) => n + Number(r[4]), 0)).toBe(36 + 10 + 9);
    expect(form(model).footer).toContain("55 values on 20 elements: 55 as written, 0 changed since.");
  });

  it("is drawn from the model: a wall's new height reads CHANGED, and undo restores the identical print", () => {
    const before = print(model);
    const wall = model.elements["a1120-dock-wall-2-1"] as Wall;
    const { model: edited, changeset } = commit(model, { type: "set_element_placement", elementId: wall.id, placement: wall.placement as never, heightMm: wall.height + 600 });
    expect(row(edited, "bay.clear_height")?.slice(4, 8)).toEqual(["13", "12", "1", "0"]);
    expect(form(edited).footer).toContain("54 as written, 1 changed since.");
    expect(print(edited)).not.toBe(before);
    const { model: restored } = commit(edited, { type: "undo", revision: changeset.revision }, [changeset]);
    expect(row(restored, "bay.clear_height")?.slice(4, 8)).toEqual(["13", "13", "0", "0"]);
    expect(print(restored)).toBe(before);
  });

  it("reports a stamp it can't read on the sheet instead of dropping it", () => {
    const { model: broken } = commit(model, { type: "set_element_values", elementIds: ["a1120-column-b2"], values: { [STARTER_TRACE_KEY]: "{not json" } });
    expect(row(broken, "bay.clear_height")?.[4]).toBe("12");
    expect(form(broken).footer).toContain("a1120-column-b2: its starter trace isn't valid JSON.");
  });

  it("keeps the warehouse out of the campus views and schedules: hidden by default, shown on A-1120's plan", () => {
    const view = model.elements[BUILDING_STARTER_PLAN];
    expect(view?.kind === "view" && view.props?.groupDisplay).toEqual({ "group-a1120-starter": "show" });
    expect(model.elements["group-a1120-starter"] ?? Object.values(model.elements).find((e) => Reflect.get(e, "groupId") === "group-a1120-starter")).toBeDefined();
  });
});
