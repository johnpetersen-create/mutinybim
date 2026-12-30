/**
 * @jest-environment node
 *
 * A session in the server's own process gets the model as records instead of
 * text. It must see what the text would have told it, and be unable to reach
 * the server's copy.
 */
import { draftElements, elementValues, freezeElements, inProcessModel, ownRecordOf, withoutInternalNotesOnWire, type BimElement, type ModelState } from "../src";
import { createShowcaseDemoModel } from "../../bim-first-party/src/seed";

type Records = Pick<ModelState, "elements" | "connections">;
const committed = (model: ModelState): ModelState => ({ ...model, elements: freezeElements(model.elements) });
/** The same records as every other session gets them: written out, the note rule applied, read back. */
const overText = ({ elements, connections }: Records, notes: boolean) => JSON.parse(withoutInternalNotesOnWire(JSON.stringify({ elements, connections }), notes)) as Records;
const odd = (id: string, extra: object): BimElement => ({ id, kind: "level", name: id, ...extra }) as unknown as BimElement;

const NOTE = "Hold pricing until the review";
const ODD: readonly BimElement[] = [
  odd("plain", { list: [1, [2, { deep: true }]], none: null }),
  odd("undefined-field", { gone: undefined, list: [undefined, 1] }),
  odd("numbers", { nan: Number.NaN, far: Infinity, zero: -0 }),
  odd("class", { at: new Date(0), map: new Map([[1, 2]]) }),
  odd("list-extra", { list: Object.assign([1, 2], { hidden: NOTE }) }),
  odd("hidden", Object.defineProperty({ [Symbol("s")]: NOTE }, "quiet", { value: NOTE, enumerable: false })),
  odd("note", { deep: [{ privateNote: NOTE, publicNote: "Agreed" }] }),
  odd("party-notes", { privateNotes: [{ partyId: "firm:gc", text: NOTE }] }),
  odd("origin", { privateNoteOrigin: { accountId: "a-1" } }),
  odd("note-field-change", { changes: [{ key: "x.privateNote", before: NOTE, after: NOTE }, { path: "privateNotes[0]", ours: NOTE }] }),
  odd("authored", { authored: [{ id: "n", value: JSON.stringify({ privateNote: NOTE, publicNote: "Agreed" }) }, { value: `privateNote ${NOTE}` }] }),
  odd("privateNote", { text: NOTE }),
  odd("privateNotes", { text: "the rule drops a list by this name, not a record" }),
  odd("7", {}),
  odd("__proto__", { text: "an id like any other" }),
];
const oddElements = freezeElements(Object.fromEntries(ODD.map((el) => [el.id, el])));
const showcase = committed(createShowcaseDemoModel("in-process-model-test"));

describe.each([["the owner", true], ["anyone else", false]] as const)("a model handed to %s in this process", (_who, notes) => {
  test("holds what its text would have said, in the same order", () => {
    for (const model of [showcase, { ...showcase, elements: oddElements }]) {
      const [handed, text] = [inProcessModel(model, notes), overText(model, notes)];
      expect(Object.keys(handed.elements)).toEqual(Object.keys(text.elements));
      // Strict: an undefined field, a class or a -0 that the text could not carry is a difference.
      expect(Object.entries(handed.elements)).toStrictEqual(Object.entries(text.elements));
      expect(handed.connections).toStrictEqual(text.connections);
      expect(JSON.stringify(handed)).toBe(JSON.stringify(text));
      expect(JSON.stringify(handed).includes("privateNoteOrigin")).toBe(false);
      if (!notes) expect(JSON.stringify(handed)).not.toMatch(/"privateNote":|"privateNotes":\[|Hold pricing/);
    }
  });

  test("can't be used to change the server's copy, or another reader's", () => {
    const before = JSON.stringify(showcase);
    const [mine, theirs] = [inProcessModel(showcase, notes), inProcessModel(showcase, notes)];
    const frozen = (value: unknown): boolean => typeof value !== "object" || value === null || (Object.isFrozen(value) && Object.values(value).every(frozen));
    expect(elementValues(mine.elements).every(frozen) && mine.connections.every(frozen)).toBe(true);
    const wall = elementValues(mine.elements)[0]!;
    expect(() => { (wall as { name?: string }).name = "Changed"; }).toThrow(TypeError);
    // The record and the list are the reader's own, as they were when it parsed them.
    delete (mine.elements as Record<string, BimElement>)[wall.id];
    (mine.connections as unknown[]).length = 0;
    expect(theirs.elements[wall.id]).toBeDefined();
    expect(theirs.connections).toHaveLength(showcase.connections.length);
    expect(JSON.stringify(showcase)).toBe(before);
  });
});

test("an edit is handed over at once: a replaced record is never served from what was kept", () => {
  const model = { ...showcase, elements: oddElements };
  expect(JSON.stringify(inProcessModel(model, true))).toContain(NOTE);
  const draft = draftElements(oddElements);
  draft.plain = odd("plain", { list: [9] });
  draft.note = odd("note", { deep: [{ privateNote: "Second thought", publicNote: "Agreed" }] });
  delete draft.numbers;
  const next = { ...model, elements: freezeElements(draft) };
  for (const notes of [true, false]) expect(JSON.stringify(inProcessModel(next, notes))).toBe(JSON.stringify(overText(next, notes)));
  expect(inProcessModel(next, true).elements.note).toMatchObject({ deep: [{ privateNote: "Second thought" }] });
});

test("the same record costs its check once, and is one object for every reader and revision", () => {
  const [first, again, outside] = [inProcessModel(showcase, true), inProcessModel(showcase, true), inProcessModel(showcase, false)];
  const shared = elementValues(first.elements).filter((el) => el === showcase.elements[el.id]);
  expect(shared.length).toBeGreaterThan(elementValues(first.elements).length / 2);
  expect(elementValues(again.elements).every((el, i) => el === elementValues(first.elements)[i])).toBe(true);
  expect(shared.every((el) => outside.elements[el.id] === el)).toBe(true);
});

test("a record of one's own reads the same through its index as through its keys", () => {
  const own = ownRecordOf(oddElements, (id, el) => (id === "class" ? undefined : el));
  expect(Object.keys(own)).toEqual(Object.keys(oddElements).filter((id) => id !== "class"));
  expect(elementValues(own)).toEqual(Object.values(own));
  expect(Object.getPrototypeOf(own)).toBe(Object.prototype);
});
