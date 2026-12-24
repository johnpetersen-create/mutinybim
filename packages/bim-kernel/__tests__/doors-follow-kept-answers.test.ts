/**
 * @jest-environment node
 *
 * An answer kept across edits is worked out again when a neighbour's move
 * rewrites a door's distance along its wall. Each kept answer notes what it
 * read, and only the ones an edit touched are redone, so a door the move
 * rewrote has to count as changed.
 */
import { canonicalJson, changesBetween, ReadIndex, takeoffTotals, withElementReads, type BimElement, type ModelState } from "../src";
import { elementSolid } from "../src/drawing/solids";
import { openingDirection } from "../src/hosting/rows";
import { hostVoidsOf, planGapsOf } from "../src/hosting/voids";
import { element, Log, twoLevels } from "./a13a-fixtures";

type Elements = ModelState["elements"];

/** What a door or a wall gives a 3D view, a plan and a quantity. */
function answerOf(model: ModelState, id: string, elements: Elements): string {
  const el: BimElement | undefined = elements[id as keyof Elements];
  if (!el) return "none";
  return canonicalJson({
    solid: elementSolid({ ...model, elements }, el, 0),
    ...(el.kind === "opening" ? { at: el.position, along: openingDirection(el, elements) } : { voids: hostVoidsOf(elements, id), gaps: planGapsOf(elements, id) }),
  });
}

/** Answers kept from one revision to the next, and how many the last edit redid. */
class Kept {
  readonly answers = new Map<string, string>();
  redone: string[] = [];
  private readonly reads = new ReadIndex();
  private at: ModelState;

  constructor(model: ModelState, readonly ids: readonly string[]) {
    this.at = model;
    for (const id of ids) this.ask(model, id);
  }

  private ask(model: ModelState, id: string): void {
    const { result, reads } = withElementReads(model.elements, (elements) => answerOf(model, id, elements));
    this.answers.set(id, result);
    this.reads.put(id, reads);
  }

  follow(model: ModelState): void {
    const touched = this.reads.touchedBy(changesBetween(this.at.elements, model.elements));
    this.redone = this.ids.filter((id) => touched.has(id));
    for (const id of this.redone) this.ask(model, id);
    this.at = model;
  }
}

const IDS = ["w-1", "w-2", "w-3", "w-4", "d1", "d2", "d3", "d4", "win"];

/** Four joined walls with a door in each, a plain opening among them, and a window. */
function room(): Log {
  const m = twoLevels("doors-kept");
  const points = [{ x: 0, y: 0 }, { x: 8000, y: 0 }, { x: 8000, y: 6000 }, { x: 0, y: 6000 }];
  m.ok({ type: "create_elements", idPrefix: "w", kind: "wall", levelId: "L1", points, closed: true, size: { thicknessMm: 200 } });
  for (const [id, hostId, s, openingType] of [["d1", "w-1", 3000, "door"], ["d2", "w-2", 2500, "opening"], ["d3", "w-3", 4000, "door"], ["d4", "w-4", 3000, "door"], ["win", "w-1", 5500, "window"]] as const) {
    m.ok({ type: "create_hosted", elementId: id, kind: "opening", openingType, mark: id.toUpperCase(), hostId, s, side: 1, size: { widthMm: 800, heightMm: 2000 } });
  }
  return m;
}
const offset = (m: Log, id: string): number => {
  const el = element(m.head, id);
  if (el.kind !== "opening") throw new Error(`${id} is not an opening`);
  return el.offset;
};
/** Sorted and to six decimals: a carried takeoff can list and add the same amounts in another order. */
const totals = (elements: Elements) => takeoffTotals(elements).map((t) => [t.key, t.value.toFixed(6)].join(" ")).sort();
const fresh = (model: ModelState) => new Map(IDS.map((id) => [id, answerOf(model, id, { ...model.elements })]));

it("redoes the moved wall, the wall that follows and its doors, and leaves the rest", () => {
  const m = room();
  const kept = new Kept(m.head, IDS);
  m.ok({ type: "move_wall", wallId: "w-4", delta: { x: 500, y: 0 } });
  expect(offset(m, "d1")).toBe(2500);
  kept.follow(m.head);
  expect(kept.redone).toEqual(expect.arrayContaining(["w-1", "w-3", "w-4", "d1", "win", "d3"]));
  expect(kept.answers).toEqual(fresh(m.head));
});

it("matches a fresh answer after every one of 120 random moves, undos included", () => {
  const m = room();
  const kept = new Kept(m.head, IDS);
  void takeoffTotals(m.head.elements);
  let seed = 11;
  const pick = (n: number) => Math.floor((seed = (seed * 48271) % 2147483647) / 16) % n;
  let rewritten = 0;
  let took = 0;
  let turned = false;
  for (let step = 0; step < 120; step++) {
    const before = ["d1", "d2", "d3", "d4", "win"].map((id) => offset(m, id));
    const by = (pick(13) - 6) * 100;
    const wallId = `w-${pick(4) + 1}`;
    const last = m.log[m.log.length - 1];
    // A move that turns walls is undone next, so most moves slide ends along walls that run straight.
    const turns = pick(4) === 0;
    const back: number | null = turned && last ? last.revision : null;
    const done = back !== null ? m.submit({ type: "undo", revision: back })
      : turns && pick(2) ? m.submit({ type: "move_line_end", elementId: wallId, end: "end", to: { x: pick(80) * 100, y: pick(60) * 100 } })
        : m.submit({ type: "move_wall", wallId, delta: turns ? { x: by, y: by + 100 } : wallId === "w-1" || wallId === "w-3" ? { x: 0, y: by } : { x: by, y: 0 } });
    if (done.ok) turned = back === null && turns;
    if (!done.ok) continue;
    took++;
    if (["d1", "d2", "d3", "d4", "win"].some((id, i) => offset(m, id) !== before[i])) rewritten++;
    kept.follow(m.head);
    expect(kept.answers).toEqual(fresh(m.head));
    expect(totals(m.head.elements)).toEqual(totals({ ...m.head.elements }));
  }
  expect(took).toBeGreaterThan(60);
  expect(rewritten).toBeGreaterThan(20);
});
