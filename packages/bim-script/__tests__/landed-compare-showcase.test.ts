/** @jest-environment node */
// The check after a save compares every record with the one before it. It reads the values themselves: writing each record out as text took most of a second on a large model.
import { canonicalJson, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { withShowcaseFixture } from "../../bim-first-party/testing/showcase";
import { landedDiff } from "../src";

const freshShowcase = withShowcaseFixture();

/** The model as a fresh session reads it: every record a new object, its keys in another order. */
function readAgain(model: ModelState): ModelState {
  const turned = (value: unknown): unknown => Array.isArray(value) ? value.map(turned)
    : value !== null && typeof value === "object" ? Object.fromEntries(Object.entries(value).reverse().map(([k, v]) => [k, turned(v)])) : value;
  return { ...model, elements: turned(JSON.parse(JSON.stringify(model.elements))) as ModelState["elements"] };
}

/** One number, word or switch deep in the record changed, a different one for each `at`. */
function withOneValueChanged(record: BimElement, at: number): BimElement {
  const copy = JSON.parse(JSON.stringify(record)) as BimElement;
  const leaves: (() => void)[] = [];
  const walk = (holder: Record<string, unknown>) => {
    for (const [k, v] of Object.entries(holder)) {
      if (v !== null && typeof v === "object") walk(v as Record<string, unknown>);
      else if (k !== "id" && k !== "kind" && k !== "deleted") leaves.push(() => { holder[k] = typeof v === "number" ? v + 1 : typeof v === "string" ? `${v}.` : !v; });
    }
  };
  walk(copy as unknown as Record<string, unknown>);
  leaves[at % leaves.length]?.();
  return copy;
}

it("finds on the Showcase exactly the records whose text differs, without writing any text", () => {
  const before = freshShowcase();
  const same = readAgain(before);
  const elements: Record<string, BimElement> = { ...same.elements };
  const edited = Object.keys(elements).filter((_, i) => i % 7 === 0);
  for (const [i, id] of edited.entries()) {
    const record = elements[id];
    if (record) elements[id] = withOneValueChanged(record, i);
  }
  const after: ModelState = { ...same, elements };
  const byText = (now: ModelState) => Object.keys(now.elements).filter((id) => canonicalJson(before.elements[id]) !== canonicalJson(now.elements[id])).sort();
  expect(byText(same)).toEqual([]);
  expect(byText(after)).toEqual([...edited].sort());

  const written = jest.spyOn(JSON, "stringify");
  let unchanged, found, texts;
  try {
    unchanged = landedDiff(before, same);
    found = landedDiff(before, after);
    texts = written.mock.calls.length;
  } finally {
    written.mockRestore();
  }
  expect(unchanged).toEqual({ created: [], changed: [], deleted: [], stillDeleted: [] });
  expect([...found.changed, ...found.stillDeleted].sort()).toEqual([...edited].sort());
  expect(found).toMatchObject({ created: [], deleted: [] });
  expect(texts).toBe(0);
}, 120_000);
