/**
 * @jest-environment node
 *
 * Showcase G-988 (#2291) draws installed progress against the 4D plan live:
 * the block holds the template and the day, never the counts. Recording one
 * more element installed changes the print, and undo restores the identical
 * print. The shell's hand-entered percent stays as entered and the table
 * says it disagrees with the count.
 */
import { drawingCaps, buildSheetSceneFor, elementsOfKind, sheetProof, installProgress, installStatusFilter, planCommit, sceneToSvg, sheetDependsOn, withUpgradePolicy, type Changeset, type Command, type ModelState } from "@permitzip/bim-kernel";
import { INSTALL_PROGRESS_SHEET_ID, INSTALL_STATUS_KEY_SHEET_ID } from "@permitzip/bim-kernel/calc-sheets";
import { INSTALL_PROGRESS_BLOCK, INSTALL_PROGRESS_MEP_STAGE, INSTALL_PROGRESS_ON, INSTALL_PROGRESS_SHEET, INSTALL_PROGRESS_SHELL_STAGE, INSTALL_STATUS_KEY_BLOCK, INSTALL_STATUS_KEY_SHEET, INSTALL_STATUS_PLAN_VIEW, INSTALL_STATUS_PLAN_VIEWPORT } from "../src/seed/showcase-install-progress";
import { withShowcaseFixture } from "../testing/showcase";

const actor = { id: "g988-test", name: "Installed progress test", kind: "human" } as const;
const commit = (head: ModelState, command: Command, history: readonly Changeset[] = []) => {
  const result = withUpgradePolicy(() => true, () => planCommit(head, [], { idempotencyKey: `g988-${command.type}-${head.revision}`, baseRevision: head.revision, actor, command }, () => "2026-12-27T12:00:00.000Z", history));
  if (!result.ok) throw new Error(result.error.message);
  return result;
};
const print = (m: ModelState) => sceneToSvg(buildSheetSceneFor(m, INSTALL_PROGRESS_SHEET, { projectName: "Showcase" }));
const textOf = (svg: string) => [...svg.matchAll(/>([^<>]+)</g)].map((x) => x[1]).join(" ").replace(/\s+/g, " ");

describe("Showcase G-988: installed against the 4D plan", () => {
  const freshShowcase = withShowcaseFixture();

  it("stores the template and the day, not the counts", () => {
    const model = freshShowcase("showcase-g988-stored");
    expect(model.elements[INSTALL_PROGRESS_SHEET]).toMatchObject({ kind: "sheet", number: "G-988" });
    const block = model.elements[INSTALL_PROGRESS_BLOCK];
    if (block?.kind !== "drawing_item" || block.shape !== "field_block") throw new Error("G-988 has no live block");
    expect(block.block?.calc).toEqual({ template: INSTALL_PROGRESS_SHEET_ID, options: { on: INSTALL_PROGRESS_ON, stages: `${INSTALL_PROGRESS_SHELL_STAGE},${INSTALL_PROGRESS_MEP_STAGE}` } });
    const notes = elementsOfKind(model.elements, "drawing_item").filter((d) => d.ownerId === INSTALL_PROGRESS_SHEET && d.shape === "text");
    expect(notes).toHaveLength(1);
    expect(JSON.stringify(notes)).not.toMatch(/\b\d+ of \d+ elements\b/);
  });

  it("prints the shell late against its recorded percent, and the MEP install recorded after the day not counted", () => {
    const model = freshShowcase("showcase-g988-print");
    const p = installProgress(model.elements, INSTALL_PROGRESS_ON);
    const shell = p.stages.find((s) => s.stageId === INSTALL_PROGRESS_SHELL_STAGE)!;
    const mep = p.stages.find((s) => s.stageId === INSTALL_PROGRESS_MEP_STAGE)!;
    expect(shell.plannedState).toBe("complete");
    expect(shell.recordedPercent).toBe(25);
    expect(shell.percentByCount).toBeGreaterThan(55);
    expect(shell.disagreement).not.toBeNull();
    expect(shell.late.length).toBeGreaterThan(0);
    expect(shell.inspected).toBeGreaterThan(0);
    expect(mep.plannedState).toBe("in-progress");
    expect(mep.recordedAfter).toHaveLength(1);
    expect(p.problems).toEqual([]);
    const text = textOf(print(model));
    expect(text).toContain(`INSTALLED AGAINST PLAN ON ${INSTALL_PROGRESS_ON} (LIVE)`);
    expect(text).toContain(drawingCaps(`NO, ${shell.disagreement!.difference} pts apart`));
    expect(text).toContain(drawingCaps(`${mep.recordedAfter[0]} recorded installed after ${INSTALL_PROGRESS_ON}: not counted yet`));
    expect(text).not.toMatch(/NaN|undefined/i);
    // Only Building B's two stages, and the table fits the drawing area.
    expect(text).not.toContain("ESC-STAGE");
    expect(sheetProof(model, INSTALL_PROGRESS_SHEET).findings).toEqual([]);
  });

  it("redraws when one more element is recorded installed, and undo restores the identical print", () => {
    const model = freshShowcase("showcase-g988-live");
    const before = print(model);
    const shell = installProgress(model.elements, INSTALL_PROGRESS_ON).stages.find((s) => s.stageId === INSTALL_PROGRESS_SHELL_STAGE)!;
    const target = shell.late[0]!;
    expect(sheetDependsOn(model, INSTALL_PROGRESS_SHEET)(target, model.elements[target])).toBe(true);

    const { model: edited, changeset } = commit(model, { type: "set_install_status", elementIds: [target], status: "installed", on: "2026-12-18", by: "Test crew" } as Command);
    const after = print(edited);
    expect(after).not.toBe(before);
    expect(installProgress(edited.elements, INSTALL_PROGRESS_ON).stages.find((s) => s.stageId === INSTALL_PROGRESS_SHELL_STAGE)?.installed).toBe(shell.installed + 1);

    const { model: restored } = commit(edited, { type: "undo", revision: changeset.revision } as Command, [changeset]);
    expect(print(restored)).toBe(before);
  });

  it("G-987 prints the colour-by-status key and hatched Building B status plan live, following an edit and its undo", () => {
    const model = freshShowcase("showcase-g987-key");
    expect(model.elements[INSTALL_STATUS_KEY_SHEET]).toMatchObject({ kind: "sheet", number: "G-987" });
    const block = model.elements[INSTALL_STATUS_KEY_BLOCK];
    if (block?.kind !== "drawing_item" || block.shape !== "field_block") throw new Error("G-987 has no live block");
    expect(block.block?.calc).toEqual({ template: INSTALL_STATUS_KEY_SHEET_ID, options: { on: INSTALL_PROGRESS_ON } });
    expect(model.elements[INSTALL_STATUS_PLAN_VIEW]).toMatchObject({
      kind: "view",
      viewType: "floor_plan",
      props: { installStatusFilter: { on: INSTALL_PROGRESS_ON, other: "halftone", hatch: true } },
    });
    expect(model.elements[INSTALL_STATUS_PLAN_VIEWPORT]).toMatchObject({
      kind: "viewport",
      sheetId: INSTALL_STATUS_KEY_SHEET,
      viewId: INSTALL_STATUS_PLAN_VIEW,
    });

    const keyPrint = (m: ModelState) => sceneToSvg(buildSheetSceneFor(m, INSTALL_STATUS_KEY_SHEET, { projectName: "Showcase" }));
    const f = installStatusFilter(model.elements, INSTALL_PROGRESS_ON);
    const count = (status: string) => f.groups.find((g) => g.status === status)?.elementIds.length ?? 0;
    expect(count("installed")).toBeGreaterThan(0);
    expect(count("inspected")).toBeGreaterThan(0);
    expect(count("late")).toBeGreaterThan(0);
    expect(count("unreadable")).toBe(0);
    const before = keyPrint(model);
    const text = textOf(before);
    expect(text).toContain(`INSTALLED STATUS ON ${INSTALL_PROGRESS_ON} (LIVE)`);
    expect(text).toContain(drawingCaps("Print hatch"));
    for (const g of f.groups) expect(text).toContain(drawingCaps(g.label));
    expect(text).not.toMatch(/NaN|undefined/i);
    expect(sheetProof(model, INSTALL_STATUS_KEY_SHEET).findings).toEqual([]);

    const target = f.groups.find((g) => g.status === "late")!.elementIds[0]!;
    expect(sheetDependsOn(model, INSTALL_STATUS_KEY_SHEET)(target, model.elements[target])).toBe(true);
    const { model: edited, changeset } = commit(model, { type: "set_install_status", elementIds: [target], status: "installed", on: "2026-12-18", by: "Test crew" } as Command);
    expect(keyPrint(edited)).not.toBe(before);
    const { model: restored } = commit(edited, { type: "undo", revision: changeset.revision } as Command, [changeset]);
    expect(keyPrint(restored)).toBe(before);
  });
});
