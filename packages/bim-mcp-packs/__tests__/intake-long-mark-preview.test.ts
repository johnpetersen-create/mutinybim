/** @jest-environment node */
import type { IntakeProposal } from "@permitzip/bim-kernel/intake";
import { previewRows } from "../src/models/intake";

// The model keeps a mark of up to 255 characters (MARK_MAX_LENGTH, IFC's Tag length); it was 40.
const prefix = "A".repeat(255);

function previewMark(mark: string) {
  const proposal: IntakeProposal = {
    source: { kind: "document", name: "synthetic-schedule.pdf" },
    columns: [{ index: 0, heading: "Mark", field: "mark" }],
    rows: [{
      key: "p0r1", page: 0, sure: true, values: { mark },
      cells: [{ column: 0, heading: "Mark", field: "mark", text: mark, value: mark, confidence: 0.99, sure: true }],
    }],
    threshold: 0.8, notes: [],
  };
  return previewRows(proposal).rows[0];
}

it.each([40, 41, 255])("keeps a high-confidence %i-character mark whole and selected without warning", (n) => {
  const mark = prefix.slice(0, n - 5) + "-EAST";
  expect(previewMark(mark)).toMatchObject({ mark, ticked: true, check_this: [] });
});

it.each(["-EAST", "-WEST"])("asks for review before a long mark loses its %s suffix", (suffix) => {
  const original = prefix + suffix;
  const row = previewMark(original);
  expect(row?.page).toBe(1);
  expect({ ticked: row?.ticked, kept: row?.mark, showsOriginal: row?.check_this.some((message) => message.includes(original) && message.includes("255 characters")) })
    .toEqual({ ticked: false, kept: prefix, showsOriginal: true });
});
