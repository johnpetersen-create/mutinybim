/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { DEFAULT_SETTINGS, type ModelState } from "@permitzip/bim-kernel";
import { joinPieces, writeInPieces } from "@permitzip/bim-sync";
import { withoutInternalNotesOnWire } from "../src/internal-note-wire";

const note = { publicNote: "Seen by all.", privateNote: "SECRET-A", privateNotes: [{ partyId: "firm:a", text: "SECRET-B" }] };
const plain = (id: string) => ({ id, kind: "part", mark: `mark ${id}`, at: [1.5, null, -0], text: "\"quoted\" } , { \u2028 \ud83d\ude00" });

/** Records whose ids or fields could confuse a writer or a filter that works in pieces. */
function awkward(records: number): ModelState {
  const elements: Record<string, unknown> = {};
  for (let i = 0; i < records; i += 1) elements[`p-${i}`] = plain(`p-${i}`);
  Object.assign(elements, {
    "7": plain("7"), "12": plain("12"),
    "det-1": { id: "det-1", kind: "determination", determination: note },
    "det-2": { id: "det-2", kind: "determination", authored: [{ id: "det-1", value: JSON.stringify(note) }, { id: "x", value: "{privateNote" }], privateNoteOrigin: { accountId: "acct-1" } },
    "c-1": { id: "c-1", fields: [{ path: "a.privateNote", ours: "SECRET-C", theirs: "SECRET-D" }, { key: "privateNotes", before: ["SECRET-E"], after: [] }] },
    privateNote: plain("privateNote"), privateNotes: plain("privateNotes"), authored: plain("authored"), key: plain("key"), path: plain("path"), elements: plain("elements"),
    gone: undefined,
  });
  return { modelId: "m-made-up", revision: 3, elements, connections: [], settings: DEFAULT_SETTINGS } as unknown as ModelState;
}

test.each([0, 1, 249, 600])("a model of %i more records, filtered in pieces, is the same text as filtered whole", (records) => {
  const message = { type: "welcome", privateNoteOrigin: { accountId: "acct-1" }, model: awkward(records), durableRevision: 3 };
  const whole = JSON.stringify(message);
  expect(joinPieces(writeInPieces(message))).toBe(whole);
  for (const owner of [false, true]) {
    const sent = joinPieces(writeInPieces(message).map((piece) => withoutInternalNotesOnWire(piece, owner)));
    expect(sent).toBe(withoutInternalNotesOnWire(whole, owner));
    expect(sent.includes("SECRET")).toBe(owner);
    expect(sent).not.toContain("privateNoteOrigin");
  }
});

test("a model with no records", () => {
  const message = { type: "welcome", model: { ...awkward(0), elements: {} } };
  expect(joinPieces(writeInPieces(message))).toBe(JSON.stringify(message));
});
