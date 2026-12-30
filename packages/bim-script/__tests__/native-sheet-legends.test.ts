// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { nativeFirstOutputWarnings } from "../src/native-first-check";
import { SCRIPT_RULES } from "../src/discovery";
import type { ScriptOutput } from "../src/output";

function warnings(title: string, split = false) {
  const commands = [
    { type: "create_view" as const, viewType: "schedule" as const, viewId: "schedule", name: "Loads" },
    { type: "create_text_note" as const, itemId: "heading", ownerId: "a", at: { x: 20, y: 20 },
      width: 100, textSize: 3, paragraphs: [{ runs: [{ text: "08 / " }, { text: title }] }] },
    ...[30, 40, 50].flatMap(y => [
      { type: "add_drawing_item" as const, shape: "line" as const, ownerId: split ? "b" : "a",
        itemId: "line" + y, points: [{ x: 20, y }, { x: 35, y }] },
      { type: "add_drawing_item" as const, shape: "text" as const, ownerId: "a",
        itemId: "text" + y, points: [{ x: 40, y }], text: "Label " + y },
    ]),
  ];
  const output: ScriptOutput = { kind: "edits", label: "Sheets", steps: commands.length,
    batches: [{ type: "batch_edits", label: "Sheets", commands }] };
  return nativeFirstOutputWarnings(output);
}

it.each(["Symbols and abbreviations", "Electrical symbol legend", "Plan graphics"])(
  "flags %s alongside an unrelated native schedule", title => {
    expect(warnings(title)).toEqual([expect.objectContaining({ rule: "native_first", message: expect.stringContaining("documents.placeLegend") })]);
  },
);

it.each(["See legend", "Refer to symbol legend", "Consult electrical legend"])(
  "ignores a cross-reference ending in legend (%s)", title => {
    expect(warnings(title)).toEqual([]);
  },
);

it("keeps labels, drawing geometry and an actual legend heading on the same owner", () => {
  expect(warnings("Symbols and abbreviations", true)).toEqual([]);
  expect(warnings("See symbol legend on E1")).toEqual([]);
  expect(warnings("Mounting detail")).toEqual([]);
});

it("explains the native feature search and fallback in the shared agent rules", () => {
  expect(SCRIPT_RULES.rules.native_first).toMatch(/search.*placeLegend.*gap/i);
});
