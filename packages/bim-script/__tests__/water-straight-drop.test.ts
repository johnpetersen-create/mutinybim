// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { buildSheetSceneFor, validateModel } from "@permitzip/bim-kernel";
import { serverProtocol } from "@permitzip/bim-sync";
import { OPEN_ENDS_SHEET, showcaseDeleteOpenEnds, showcaseDeleteOpenEndsRuns, showcaseDeleteOpenEndsSheet } from "../../bim-first-party/src/seed/showcase-delete-open-ends";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import waterDrop from "../examples/water-straight-drop";
import { runScript, sliceModel } from "../src";

installFirstPartyAddOns();

it("reviews P-116 without edits and requires fixture loads to decide whether the end is open", async () => {
  const m = twoLevels("p116");
  for (const command of showcaseDeleteOpenEndsRuns()) m.ok({ ...command });
  for (const command of showcaseDeleteOpenEnds(m.head)) m.ok({ ...command });
  for (const command of showcaseDeleteOpenEndsSheet(m.head)) m.ok({ ...command });
  expect(validateModel(m.head)).toEqual([]);
  const scene = buildSheetSceneFor(m.head, OPEN_ENDS_SHEET, { projectName: "Showcase" });
  const note = scene.textBlocks?.find(block => block.itemId === "note-p116-open-ends");
  expect(note?.layout.lines.flatMap(line => line.pieces.map(piece => piece.text)).join("")).toContain("water-straight-drop");
  const run = (reads = waterDrop.manifest.reads) => runScript(waterDrop, {
    slice: sliceModel(m.head, reads, [], serverProtocol().features), values: {}, scriptHash: "water-straight-drop",
  });
  const result = await run();
  expect(result).toMatchObject({ kind: "edits", batches: [] });
  expect(result.report?.find(row => row.label === "Review for a straight water drop")?.value).toEqual([expect.objectContaining({
    ids: ["p116-cw-b-s1", "p116-drop-f1", "p116-drop-f2", "p116-drop-s1", "p116-drop-s2"],
  })]);

  m.ok({ type: "create_load_point", points: [{ hostId: "p116-drop-s2", port: "end", connectionType: "LAV", mark: "LAV-1" }] });
  expect((await run()).report?.find(row => row.label === "Review for a straight water drop")?.value).toEqual([]);
  await expect(run({ levels: true, kinds: ["mep_system", "run_segment", "run_fitting"] })).rejects.toThrow(/load_point.*reads.kinds/);
});
