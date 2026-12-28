/**
 * @jest-environment node
 *
 * Showcase sheet P-118 (#2388): straight pipes read from a synthetic PCF as
 * reference linework, nothing placed. The live block reads the stored text
 * through the hidden plant-area drawing's frame each time the sheet draws: an
 * edit to the drawing changes the print and undo restores it exactly; a deleted
 * drawing prints why.
 */
import {
  buildSheetSceneFor, planCommit, readPcfLinework, sceneToSvg, sheetProof, withUpgradePolicy,
  type Changeset, type Command, type ModelState,
} from "@permitzip/bim-kernel";
import { createShowcaseDemoModel } from "../src/seed";
import { PCF_LINEWORK_AT, PCF_LINEWORK_BLOCK, PCF_LINEWORK_DRAWING, PCF_LINEWORK_SHEET, PCF_LINEWORK_TEXT } from "../src/seed/showcase-pcf-linework";

let model: ModelState;
beforeAll(() => {
  model = createShowcaseDemoModel("showcase-pcf-linework");
}, 300_000);

const scene = (m: ModelState) => buildSheetSceneFor(m, PCF_LINEWORK_SHEET, { projectName: "Showcase" });
const print = (m: ModelState) => sceneToSvg(scene(m)).replace(/\u00a0/g, " ");
const words = (m: ModelState) => scene(m).primitives.flatMap((p) => (p.kind === "text" ? [p.text] : [])).join(" ");
const actor = { id: "p118-test", name: "PCF linework test", kind: "human" } as const;
const commit = (head: ModelState, command: Command, history: readonly Changeset[] = []) => {
  const result = withUpgradePolicy(() => true, () => planCommit(head, [], {
    idempotencyKey: `p118-${command.type}-${history.length}`, baseRevision: head.revision, actor, command,
  }, () => "2026-12-27T12:00:00.000Z", history));
  if (!result.ok) throw new Error(result.error.message);
  return result;
};

describe("Showcase P-118: PCF piping reference linework", () => {
  it("is one sheet with one live block and a hidden, calibrated drawing; no pipe is placed", () => {
    expect(model.elements[PCF_LINEWORK_SHEET]).toMatchObject({ kind: "sheet", number: "P-118" });
    expect(Object.values(model.elements).filter((e) => e.kind === "sheet" && Reflect.get(e, "number") === "P-118")).toHaveLength(1);
    const block = model.elements[PCF_LINEWORK_BLOCK];
    // Live: the block stores the file's text and the drawing it reads through, never rows.
    expect(block).toMatchObject({ kind: "drawing_item", shape: "field_block", block: { table: { kind: "pcf_linework", underlayId: PCF_LINEWORK_DRAWING, text: PCF_LINEWORK_TEXT } } });
    expect(model.elements[PCF_LINEWORK_DRAWING]).toMatchObject({ kind: "drawing_underlay", hidden: true, calibration: { mmPerUnit: 1 } });
    expect(Object.keys(model.elements).filter((id) => id.startsWith("p118-") && id !== PCF_LINEWORK_DRAWING)).toEqual([]);
  });

  it("prints the same pipes documents.pcfLinework reads, with what was not read by count and line", () => {
    const read = readPcfLinework(PCF_LINEWORK_TEXT);
    expect(read.pipes.map((p) => p.sourceLine)).toEqual([5, 12, 15]);
    expect(read.skipped).toEqual({ ELBOW: 1, PIPE: 1 });
    const text = words(model);
    expect(text).toContain("CW-118: 3 straight pipes read, placed through linked drawing p118-plant-area-dxf.");
    expect(text).toContain("File units: coordinates MM, nominal bore INCH.");
    // Line 5: the drawing's origin sits at the model origin it was placed on, so the pipe starts 1000, 2000 from it.
    expect(text).toContain(`5 CW-118 ${PCF_LINEWORK_AT.x + 1000} ${PCF_LINEWORK_AT.y + 2000} 3000 ${PCF_LINEWORK_AT.x + 7000} ${PCF_LINEWORK_AT.y + 2000} 3000 4 in 101.6`);
    expect(text).toContain("Not read: ELBOW 1, PIPE 1.");
    expect(text).toContain("Line 9 ELBOW: not read yet.");
    expect(text).toContain("Line 18 PIPE: malformed end point.");
    expect(sheetProof(model, PCF_LINEWORK_SHEET, { projectName: "Showcase" }).findings).toEqual([]);
  });

  it("draws from the model each time: moving the drawing reprints the coordinates and undo restores the print exactly", () => {
    const before = print(model);
    const moved = { x: PCF_LINEWORK_AT.x + 5000, y: PCF_LINEWORK_AT.y };
    const { model: edited, changeset } = commit(model, { type: "edit_underlay", underlayId: PCF_LINEWORK_DRAWING, modelAt: moved });
    const after = print(edited);
    expect(after).not.toBe(before);
    expect(words(edited)).toContain(`5 CW-118 ${moved.x + 1000} ${moved.y + 2000} 3000`);
    const { model: restored } = commit(edited, { type: "undo", revision: changeset.revision }, [changeset]);
    expect(print(restored)).toBe(before);
  });

  it("says why when the drawing is deleted, and undo restores the print", () => {
    const before = print(model);
    const { model: edited, changeset } = commit(model, { type: "delete_elements", ids: [PCF_LINEWORK_DRAWING], policy: "refuse" });
    expect(words(edited)).toContain("Linked drawing p118-plant-area-dxf no longer exists.");
    const { model: restored } = commit(edited, { type: "undo", revision: changeset.revision }, [changeset]);
    expect(print(restored)).toBe(before);
  });
});
