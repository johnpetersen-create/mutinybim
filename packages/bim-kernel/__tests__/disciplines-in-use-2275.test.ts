/**
 * #2275: which disciplines a model draws, read from each element's class.
 * The kernel alone: no add-on, so walls take the shared building class
 * (discipline "general"); records no class covers are counted by kind.
 */
import { disciplinesInUse, elementDiscipline, listDisciplines, type BimElement, type ModelState } from "../src";
import { twoLevels } from "./a13a-fixtures";

function withRecords(m: ModelState, records: readonly Record<string, unknown>[]): ModelState {
  const elements = { ...m.elements };
  for (const r of records) elements[r.id as string] = r as unknown as BimElement;
  return { ...m, elements };
}

describe("disciplinesInUse", () => {
  it("an empty model draws nothing and has nothing unclassified", () => {
    const empty: ModelState = { ...twoLevels().head, elements: {} };
    expect(disciplinesInUse(empty.elements)).toEqual({ disciplines: [], unclassified: { elements: 0, kinds: [] } });
  });

  it("counts each element once, by its class's discipline, in registry order", () => {
    const m = twoLevels();
    m.ok({ type: "create_element", elementId: "w", kind: "wall", levelId: "L1", placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 3000, y: 0 } } });
    const read = disciplinesInUse(m.head.elements);
    // Two levels and a wall, all classed "general" with no add-on installed.
    const total = read.disciplines.reduce((n, d) => n + d.elements, 0) + read.unclassified.elements;
    expect(total).toBe(Object.keys(m.head.elements).length);
    for (const el of Object.values(m.head.elements)) {
      const d = elementDiscipline(m.head.elements, el);
      if (d !== null) expect(read.disciplines.find((x) => x.discipline === d)?.elements).toBeGreaterThan(0);
    }
    const order = listDisciplines().map((r) => r.id);
    const ranks = read.disciplines.map((d) => order.indexOf(d.discipline)).filter((i) => i >= 0);
    expect(ranks).toEqual([...ranks].sort((a, b) => a - b));
  });

  it("reports records no class covers by kind instead of dropping them, and leaves removed records out", () => {
    const base = twoLevels().head;
    const before = disciplinesInUse(base.elements);
    const m = withRecords(base, [
      { id: "t1", kind: "part_type" },
      { id: "t2", kind: "part_type" },
      { id: "o1", kind: "organization" },
      { id: "gone", kind: "part_type", deleted: true },
    ]);
    const read = disciplinesInUse(m.elements);
    expect(read.disciplines).toEqual(before.disciplines);
    expect(read.unclassified).toEqual({ elements: before.unclassified.elements + 3, kinds: expect.arrayContaining([{ kind: "part_type", elements: 2 }, { kind: "organization", elements: 1 }]) });
    // Most first.
    expect(read.unclassified.kinds[0]).toEqual({ kind: "part_type", elements: 2 });
  });
});
