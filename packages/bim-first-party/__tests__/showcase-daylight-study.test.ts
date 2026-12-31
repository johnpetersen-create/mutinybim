/** @jest-environment node */
import { drawingCaps, buildSheetSceneFor, evaluateFormSchedule, planCommit, sceneToSvg, withUpgradePolicy, type Changeset, type Command, type ModelState } from "@permitzip/bim-kernel";
import { evaluateDaylightStudy } from "@permitzip/bim-pack-electrical";
import { createShowcaseDemoModel } from "../src/seed/showcase";
import { DAYLIGHT_STUDY_FILL_PREFIX, DAYLIGHT_STUDY_HATCH_BANDS, DAYLIGHT_STUDY_LEGEND_PREFIX, DAYLIGHT_STUDY_SHOWCASE_PLAN, DAYLIGHT_STUDY_SHOWCASE_SHEET, DAYLIGHT_STUDY_SHOWCASE_VIEW, daylightHatchBandFor } from "../src/seed/showcase-daylight-study";

let model: ModelState;
beforeAll(() => {
  model = createShowcaseDemoModel("showcase-daylight-study");
}, 300_000);

function table(m: ModelState) {
  const view = m.elements[DAYLIGHT_STUDY_SHOWCASE_VIEW];
  if (view?.kind !== "view" || !view.props?.formSchedule) throw new Error("Missing daylight study form.");
  return evaluateFormSchedule(m, view.props.formSchedule);
}
const print = (m: ModelState) => sceneToSvg(buildSheetSceneFor(m, DAYLIGHT_STUDY_SHOWCASE_SHEET, { projectName: "Showcase" })).replace(/\u00a0/g, " ");
const actor = { id: "a1125-test", name: "Daylight study test", kind: "human" } as const;
const commit = (head: ModelState, command: Command, history: readonly Changeset[] = []) => {
  const result = withUpgradePolicy(() => true, () => planCommit(head, [], {
    idempotencyKey: `a1125-${command.type}`, baseRevision: head.revision, actor, command,
  }, () => "2026-12-27T12:00:00.000Z", history));
  if (!result.ok) throw new Error(result.error.message);
  return result;
};

describe("A-1125 daylight study", () => {
  it("puts A-1125 in the sheet list once, with the study on it", () => {
    expect(model.elements[DAYLIGHT_STUDY_SHOWCASE_SHEET]).toMatchObject({ kind: "sheet", number: "A-1125", title: "DAYLIGHT STUDY" });
    expect(Object.values(model.elements).filter((e) => e.kind === "sheet" && Reflect.get(e, "number") === "A-1125")).toHaveLength(1);
    const placed = Object.values(model.elements).filter((e) => e.kind === "viewport" && Reflect.get(e, "sheetId") === DAYLIGHT_STUDY_SHOWCASE_SHEET).map((e) => Reflect.get(e, "viewId"));
    expect(placed.sort()).toEqual([DAYLIGHT_STUDY_SHOWCASE_PLAN, DAYLIGHT_STUDY_SHOWCASE_VIEW].sort());
    const svg = print(model);
    const plain = svg.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    for (const words of [
      "MEAN DF",
      "not checked: no glazing",
      "A study, not a certification",
      "building.daylight",
      "PLAN HATCH BANDS",
      "6.0% DF and above",
      "2.0% to 6.0% DF",
      "Under 2.0% DF",
      "not a compliance certification",
    ]) expect(plain).toContain(drawingCaps(words));
  });

  it("hatches each checked Level 1 room on the plan by its mean DF band, leaves unchecked rooms unhatched, and draws matching legend swatches", () => {
    const study = evaluateDaylightStudy(model, { level: "L1" });
    const planItems = Object.values(model.elements).filter(
      (e) => e.kind === "drawing_item" && e.ownerId === DAYLIGHT_STUDY_SHOWCASE_PLAN && e.id.startsWith(DAYLIGHT_STUDY_FILL_PREFIX),
    );
    const checkedVisible = study.rooms.filter((r) => r.state === "checked" && r.roomId && r.roomId !== "rm-stair-1");
    expect(checkedVisible.length).toBeGreaterThan(0);
    expect(planItems).toHaveLength(checkedVisible.length);
    for (const room of checkedVisible) {
      const fill = model.elements[`${DAYLIGHT_STUDY_FILL_PREFIX}${room.roomId}`];
      const expectedBand = daylightHatchBandFor(room.meanDaylightFactor!);
      expect(fill).toMatchObject({
        kind: "drawing_item",
        ownerId: DAYLIGHT_STUDY_SHOWCASE_PLAN,
        shape: "region",
        fill: { pattern: expectedBand.pattern, spacingMm: expectedBand.spacingMm, tone: "halftone" },
      });
    }
    for (const unchecked of study.rooms.filter((r) => r.state === "not_checked" && r.roomId)) {
      expect(model.elements[`${DAYLIGHT_STUDY_FILL_PREFIX}${unchecked.roomId}`]).toBeUndefined();
    }
    for (const band of DAYLIGHT_STUDY_HATCH_BANDS) {
      expect(model.elements[`${DAYLIGHT_STUDY_LEGEND_PREFIX}-swatch-${band.id}`]).toMatchObject({
        kind: "drawing_item",
        ownerId: DAYLIGHT_STUDY_SHOWCASE_SHEET,
        shape: "region",
        fill: { pattern: band.pattern, spacingMm: band.spacingMm, tone: "halftone" },
      });
    }
  });

  it("prints one row per Level 1 room the study reads, the rows the script gets", () => {
    const study = evaluateDaylightStudy(model, { level: "L1" });
    const { grid } = table(model);
    expect(grid.rows).toHaveLength(study.rooms.length);
    expect(grid.rowIds.flat()).toEqual(study.rooms.map((r) => r.roomId));
    expect(study.summary.checked).toBeGreaterThan(0);
    expect(study.summary.notChecked).toBeGreaterThan(0);
    const checked = grid.rows.filter((r) => r.at(-1) === "checked");
    expect(checked).toHaveLength(study.summary.checked);
    expect(checked.every((r) => /%$/.test(r[2]!) && / fc$/.test(r[4]!))).toBe(true);
  });

  it("is live: moving a room's windows changes the print, and undo restores it exactly", () => {
    const study = evaluateDaylightStudy(model, { level: "L1" });
    const openingsOn = (walls: readonly string[]) => Object.values(model.elements).filter((e) => e.kind === "opening" && walls.includes(e.hostId));
    // A room lit only through windows (not a curtain wall or a roof light): drop its windows to the floor.
    const room = study.rooms.find((r) => r.state === "checked" && !r.roofLight && r.glazedWallIds.length > 0 && openingsOn(r.glazedWallIds).length > 0)!;
    const openings = openingsOn(room.glazedWallIds);
    expect(openings.length).toBeGreaterThan(0);
    const before = print(model);
    const { model: edited, changeset } = commit(model, { type: "set_element_values", elementIds: openings.map((o) => o.id), values: { "opening.sill_mm": 0 } });
    expect(print(edited)).not.toBe(before);
    expect(evaluateDaylightStudy(edited, { level: "L1" }).rooms.find((r) => r.roomId === room.roomId)?.meanDaylightFactor).not.toBe(room.meanDaylightFactor);
    const { model: restored } = commit(edited, { type: "undo", revision: changeset.revision }, [changeset]);
    expect(print(restored)).toBe(before);
  });
});
