/**
 * @jest-environment node
 *
 * Showcase E-209 (#2389) draws the lighting sheet check live: the block holds
 * the template, never the result, and draws E-203 with and without its
 * photometric overlay each time it is drawn. Cropping the E-203 plan away
 * from the rooms changes the print, and undo restores the identical print.
 */
import { drawingCaps, buildSheetSceneFor, elementsOfKind, planCommit, sceneToSvg, sheetDependsOn, withUpgradePolicy, type Changeset, type Command, type ModelState } from "@permitzip/bim-kernel";
import { LintEngine, readLintConfig } from "@permitzip/bim-lint";
import { LIGHTING_SHEET_CHECK_ID, PHOTOMETRIC_SHEET_RULE_ID } from "@permitzip/bim-pack-electrical";
import { LIGHTING_SHEET_CHECK_BLOCK, LIGHTING_SHEET_CHECK_SHEET } from "../src/seed/showcase-lighting-sheet-check";
import { withShowcaseFixture } from "../testing/showcase";

const actor = { id: "e209-test", name: "Lighting sheet test", kind: "human" } as const;
const commit = (head: ModelState, command: Command, history: readonly Changeset[] = []) => {
  const result = withUpgradePolicy(() => true, () => planCommit(head, [], { idempotencyKey: `e209-${command.type}-${head.revision}`, baseRevision: head.revision, actor, command }, () => "2026-12-27T12:00:00.000Z", history));
  if (!result.ok) throw new Error(result.error.message);
  return result;
};
const print = (m: ModelState) => sceneToSvg(buildSheetSceneFor(m, LIGHTING_SHEET_CHECK_SHEET, { projectName: "Showcase" }));
const textOf = (svg: string) => [...svg.matchAll(/>([^<>]+)</g)].map((x) => x[1]).join(" ").replace(/\s+/g, " ");
const findings = (m: ModelState) => {
  const engine = new LintEngine();
  engine.build(m);
  return engine.check({ config: readLintConfig({ ruleset: "issue", include_linked: false }), onlyRules: [PHOTOMETRIC_SHEET_RULE_ID] });
};

describe("Showcase E-209: lighting sheet check", () => {
  const freshShowcase = withShowcaseFixture();

  it("stores the template, not the result", () => {
    const model = freshShowcase("showcase-e209-stored");
    expect(model.elements[LIGHTING_SHEET_CHECK_SHEET]).toMatchObject({ kind: "sheet", number: "E-209" });
    const block = model.elements[LIGHTING_SHEET_CHECK_BLOCK];
    if (block?.kind !== "drawing_item" || block.shape !== "field_block") throw new Error("E-209 has no live block");
    expect(block.block?.calc).toEqual({ template: LIGHTING_SHEET_CHECK_ID });
    const notes = elementsOfKind(model.elements, "drawing_item").filter((d) => d.ownerId === LIGHTING_SHEET_CHECK_SHEET && d.shape === "text");
    expect(notes).toHaveLength(1);
    expect(JSON.stringify(notes)).not.toMatch(/\d+ findings?/i);
  });

  it("prints E-203 as a complete lighting sheet, as the rule finds it", () => {
    const model = freshShowcase("showcase-e209-print");
    expect(findings(model)).toEqual([]);
    const text = textOf(print(model));
    expect(text).toContain(drawingCaps("Findings 0 photometric-sheet-incomplete"));
    expect(text).toContain(drawingCaps("E-203 Level 1 - Lighting Photometrics Plan drawn"));
    expect(text).toMatch(/E-203 Photometric Summary Schedule [1-9]\d*/i);
    expect(text).toContain("FINDINGS SHEET FINDING (NONE)");
    expect(text).not.toMatch(/NaN|undefined/);
  });

  it("names the plan when its crop misses the rooms, and undo restores the identical print", () => {
    const model = freshShowcase("showcase-e209-live");
    const before = print(model);
    expect(sheetDependsOn(model, LIGHTING_SHEET_CHECK_SHEET)("view-elec-photometrics", model.elements["view-elec-photometrics"])).toBe(true);
    const plan = model.elements["view-elec-photometrics"];
    if (plan?.kind !== "view") throw new Error("E-203 photometrics plan is missing");
    // The same size of crop, moved 2 km west of everything in the Showcase.
    const shift = (p: { x: number; y: number }) => ({ x: p.x - 2_000_000, y: p.y });
    const away = { min: shift(plan.cropMin), max: shift(plan.cropMax) };
    const { model: edited, changeset } = commit(model, { type: "set_view_crop", viewId: "view-elec-photometrics", crop: away, keepViewportCenter: true } as Command);
    const after = print(edited);
    expect(after).not.toBe(before);
    expect(textOf(after)).toContain(drawingCaps("Findings 1 photometric-sheet-incomplete"));
    expect(textOf(after)).toContain(drawingCaps("E-203 Level 1 - Lighting Photometrics Plan nothing drawn"));
    expect(findings(edited).map((f) => f.message)).toEqual(["Sheet E-203: Level 1 — Lighting Photometrics Plan has normal photometrics on, but its overlay draws nothing on the sheet"]);
    const { model: restored } = commit(edited, { type: "undo", revision: changeset.revision } as Command, [changeset]);
    expect(print(restored)).toBe(before);
  });
});
