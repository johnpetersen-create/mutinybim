/**
 * @jest-environment node
 *
 * Showcase G-955 draws the constructability review live: the block holds the
 * template and its options, never the counts, and the sheet is worked out
 * from the model each time it is drawn. An edit on a level the sheet's plan
 * does not show still redraws it, and undo restores the identical print.
 */
import { drawingCaps, buildSheetSceneFor, elementsOfKind, planCommit, sceneToSvg, sheetDependsOn, withUpgradePolicy, type Changeset, type Command, type ModelState } from "@permitzip/bim-kernel";
import { constructabilityReview } from "@permitzip/bim-lint";
import { CONSTRUCTABILITY_SHEET_ID, constructabilitySheetSpec } from "@permitzip/bim-pack-architecture";
import { CONSTRUCTABILITY_BLOCK, CONSTRUCTABILITY_SHEET } from "../src/seed/showcase-constructability";
import { withShowcaseFixture } from "../testing/showcase";

const actor = { id: "g955-test", name: "Constructability test", kind: "human" } as const;
const commit = (head: ModelState, command: Command, history: readonly Changeset[] = []) => {
  const result = withUpgradePolicy(() => true, () => planCommit(head, [], { idempotencyKey: `g955-${command.type}-${head.revision}`, baseRevision: head.revision, actor, command }, () => "2026-12-27T12:00:00.000Z", history));
  if (!result.ok) throw new Error(result.error.message);
  return result;
};
const print = (m: ModelState) => sceneToSvg(buildSheetSceneFor(m, CONSTRUCTABILITY_SHEET, { projectName: "Showcase" }));
const textOf = (svg: string) => [...svg.matchAll(/>([^<>]+)</g)].map((x) => x[1]).join(" ");

describe("Showcase G-955: constructability review", () => {
  const freshShowcase = withShowcaseFixture();

  it("stores the template, not the counts", () => {
    const model = freshShowcase("showcase-g955-stored");
    const sheet = model.elements[CONSTRUCTABILITY_SHEET];
    expect(sheet).toMatchObject({ kind: "sheet", number: "G-955" });
    const block = model.elements[CONSTRUCTABILITY_BLOCK];
    if (block?.kind !== "drawing_item" || block.shape !== "field_block") throw new Error("G-955 has no live block");
    expect(block.block?.calc).toEqual({ template: CONSTRUCTABILITY_SHEET_ID, options: { rows: 5 } });
    expect(block.block?.subjectId).toBeUndefined();
    // Nothing on the sheet repeats a count: the only numbers come from the block when it is drawn.
    const notes = elementsOfKind(model.elements, "drawing_item").filter((d) => d.ownerId === CONSTRUCTABILITY_SHEET && d.shape === "text");
    expect(notes).toHaveLength(1);
    expect(JSON.stringify(notes)).not.toMatch(/\b\d{2,}\b findings?/i);
  });

  it("prints what the review finds, by level and category, with the rules that did not run", () => {
    const model = freshShowcase("showcase-g955-print");
    const review = constructabilityReview(model, { maxFindings: 5 });
    expect(review.byCategory["gap at structure"]).toBeGreaterThanOrEqual(3);
    expect(review.findings.map((f) => f.elementIds).flat()).toEqual(expect.arrayContaining(["a202-p1", "a202-p3"]));
    const text = textOf(print(model));
    expect(text).toContain(`FINDINGS (FIRST ${review.shown} OF ${review.total})`);
    expect(text).toContain(drawingCaps("a202-p1, a202-slab"));
    expect(text).toContain("COULD NOT JUDGE");
    expect(text).toContain(drawingCaps(`AREA (${review.areaRisk.areaUnit})`));
    expect(text).toContain(drawingCaps(`PER ${review.areaRisk.densityPer}`));
    expect(text).not.toMatch(/NaN|undefined/);

    // Opt-in roomRows renders the per-room area-weighted density table too.
    const withRooms = constructabilitySheetSpec(model, { options: { rows: 4, roomRows: 5 } });
    if ("refused" in withRooms) throw new Error(withRooms.refused);
    expect(withRooms.sections?.some((s) => s.title.startsWith("By room"))).toBe(true);
  });

  it("filters the Elsewhere section by both category and severity", () => {
    const model = freshShowcase("showcase-g955-filtered");
    for (const minSeverity of ["info", "error"] as const) {
      const criteria = { categories: ["open end"], minSeverity } as const;
      const all = constructabilityReview(model, criteria);
      const options = { ...criteria, levels: ["Level 2"] };
      const selected = constructabilityReview(model, options);
      const spec = constructabilitySheetSpec(model, { options });
      if ("refused" in spec) throw new Error(spec.refused);
      const outside = all.total - selected.total;
      expect(spec.sections?.find((section) => section.title === "Elsewhere")?.rows[0]?.[0]).toBe(String(outside));
      const sheetId = "scope-review";
      const empty = commit(model, { type: "create_sheet", sheetId, number: "G-955-A", name: "Scoped review" });
      const placed = commit(empty.model, {
        type: "add_field_block", sheetId, itemId: "review", at: { x: 30, y: 30 }, textSize: 1.4,
        block: { template: "Constructability review", title: "Scope", calc: { template: CONSTRUCTABILITY_SHEET_ID, options: { levels: "Level 2", categories: "open end", minSeverity } } },
      });
      const printed = textOf(sceneToSvg(buildSheetSceneFor(placed.model, sheetId, { projectName: "Showcase" }))).replace(/\s+/g, " ");
      expect(printed).toContain(drawingCaps(`ELSEWHERE FINDINGS OUTSIDE THESE LEVELS TREATMENT ${outside} not counted above`));
    }
  });

  it("redraws for an edit on a level its plan does not show, and undo restores the identical print", () => {
    const model = freshShowcase("showcase-g955-live");
    const before = print(model);
    const upper = constructabilityReview(model, { levels: ["Level 2"], categories: ["open end"], maxFindings: 1 }).findings[0];
    if (!upper) throw new Error("Showcase Level 2 has no open duct or pipe end to fix");
    const target = upper.elementIds[0]!;
    // The sheet's plan is on Level 1; the project-wide block still reads Level 2.
    expect(sheetDependsOn(model, CONSTRUCTABILITY_SHEET)(target, model.elements[target])).toBe(true);

    const { model: edited, changeset } = commit(model, { type: "delete_elements", ids: [target] } as Command);
    const after = print(edited);
    expect(after).not.toBe(before);
    expect(constructabilityReview(edited).total).not.toBe(constructabilityReview(model).total);

    const { model: restored } = commit(edited, { type: "undo", revision: changeset.revision } as Command, [changeset]);
    expect(print(restored)).toBe(before);
  });
});
