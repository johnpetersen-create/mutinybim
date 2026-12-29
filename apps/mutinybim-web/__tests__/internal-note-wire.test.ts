/**
 * @jest-environment node
 *
 * The hosted wire uses the kernel's audience rule: both legacy `privateNote`
 * and the multi-firm `privateNotes` list stay off frames sent to anyone but
 * the model owner, including inside canonical records in `authored` writes.
 */
import { withoutInternalNotesOnWire } from "../src/internal-note-wire";

const record = {
  id: "det-1", kind: "determination",
  determination: {
    publicNote: "Basis of design accepted.",
    privateNote: "Internal: owner pushed back on cost.",
    privateNotes: [{ partyId: "firm:gc", text: "GC: hold pricing until RFI 12." }, { partyId: "firm:mep-eor", text: "EOR: confirm with utility." }],
  },
};

test("a non-owner frame carries neither note shape, at any depth", () => {
  const frame = JSON.stringify({
    type: "changes",
    elements: { "det-1": record },
    authored: [{ id: "det-1", value: JSON.stringify(record) }],
    privateNoteOrigin: { accountId: "acct-1", ids: ["det-1"] },
  });
  const sent = withoutInternalNotesOnWire(frame);
  expect(sent).not.toContain("privateNote");
  expect(sent).not.toContain("hold pricing");
  expect(sent).not.toContain("confirm with utility");
  expect(sent).toContain("Basis of design accepted.");
});

test("a merge conflict or comparison about a note keeps the field's name, never its contents", () => {
  const notes = record.determination.privateNotes;
  const conflict = { path: "privateNotes", base: null, ours: notes, theirs: [notes[0]] };
  const frame = JSON.stringify({
    type: "merge_preview_result",
    conflicts: [{ elementId: "q-1", words: "Both sides changed it.", fields: [conflict, { path: "text", base: "a", ours: "b", theirs: "c" }] }],
    differences: [{ recordId: "q-1", fields: [
      { key: "privateNotes", before: notes, after: [notes[1]] }, { key: "privateNote", before: "Internal: old", after: "Internal: new" }, { key: "text", before: "a", after: "b" },
    ] }],
  });
  const sent = JSON.parse(withoutInternalNotesOnWire(frame)) as { conflicts: { fields: unknown[] }[]; differences: { fields: unknown[] }[] };
  expect(sent.conflicts[0]!.fields).toEqual([{ path: "privateNotes" }, { path: "text", base: "a", ours: "b", theirs: "c" }]);
  expect(sent.differences[0]!.fields).toEqual([{ key: "privateNotes" }, { key: "privateNote" }, { key: "text", before: "a", after: "b" }]);
  expect(withoutInternalNotesOnWire(frame, true)).toBe(frame);
});

test("the owner keeps notes, but never the internal authorship marker", () => {
  const frame = JSON.stringify({ type: "state", elements: { "det-1": record }, privateNoteOrigin: { accountId: "acct-1", ids: ["det-1"] } });
  const sent = withoutInternalNotesOnWire(frame, true);
  expect(sent).toContain("hold pricing");
  expect(sent).toContain("Internal: owner pushed back");
  expect(sent).not.toContain("privateNoteOrigin");
});

test("frames without notes pass through unchanged", () => {
  const frame = JSON.stringify({ type: "presence", who: "p1" });
  expect(withoutInternalNotesOnWire(frame)).toBe(frame);
});
