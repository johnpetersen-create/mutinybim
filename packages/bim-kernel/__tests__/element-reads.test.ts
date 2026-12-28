/** @jest-environment node */
import {
  asElementId, DEFAULT_PARTITION, directReadsInPass, draftElements, elementsOfKind, freezeElements, hostedIds, ReadIndex, readingKinds, USABLE_SOURCE_POINT, UsableIndex, withElementReads,
  type BimElement, type ElementReads, type ModelState, type Usable, type UsableSourceRow,
} from "../src";
import { lineLevelId } from "../src/joins/rows";
import { contribute, definePack, PACK_CONTRACT_VERSION, PackSet, withPackSet } from "../src/packs";
import { twoLevels } from "./a13a-fixtures";

type Elements = ModelState["elements"];

const model = () => {
  const m = twoLevels("reads");
  for (const [id, y] of [["w1", 0], ["w2", 6000]] as const) {
    m.ok({ type: "create_element", elementId: id, kind: "wall", levelId: "L1", size: { thicknessMm: 200, heightMm: 3000 }, placement: { kind: "line", start: { x: 0, y }, end: { x: 5000, y } } });
  }
  return m.head.elements;
};
const level = (elements: Elements): BimElement => {
  const [first] = elementsOfKind(elements, "level");
  if (!first) throw new Error("the fixture has levels");
  return first;
};
/** The model after an edit. */
function edited(elements: Elements, change: (draft: Record<string, BimElement>) => void): Elements {
  const draft = draftElements(elements);
  change(draft);
  return freezeElements(draft);
}
const change = (was: BimElement | undefined, is: BimElement | undefined) => [{ id: (was ?? is)?.id ?? "", was, is }];

/** What many helpers do: an index of the levels, kept by the model it was given. */
function keptIndex(open: (elements: Elements) => Elements = (elements) => elements) {
  const kept = new WeakMap<Elements, ReadonlyMap<string, string>>();
  const built = { times: 0 };
  const nameOf = (given: Elements, id: string): string => {
    const elements = open(given);
    let names = kept.get(elements);
    if (!names) {
      built.times++;
      kept.set(elements, (names = new Map(elementsOfKind(elements, "level").map((l) => [l.id, l.name]))));
    }
    return names.get(id) ?? "";
  };
  return { nameOf, built };
}

describe("what an answer read", () => {
  it("counts for every answer when a helper keeps an index by the model it was given", () => {
    const elements = model();
    const { id } = level(elements);
    const { nameOf } = keptIndex();
    const index = new ReadIndex();
    for (const answer of ["first", "second", "third"]) index.put(answer, withElementReads(elements, (read) => nameOf(read, id)).reads);
    const was = level(elements);
    expect([...index.touchedBy(change(was, { ...was, version: 99 }))]).toEqual(["first", "second", "third"]);
  });

  it("builds that index once when the helper opens the view, and still counts for every answer", () => {
    const elements = model();
    const was = level(elements);
    const { nameOf, built } = keptIndex((given) => readingKinds(given, ["level"]));
    const index = new ReadIndex();
    for (const answer of ["first", "second", "third"]) index.put(answer, withElementReads(elements, (read) => nameOf(read, was.id)).reads);
    expect(built.times).toBe(1);
    expect(index.touchedBy(change(was, { ...was, version: 99 })).size).toBe(3);
    const wall = Object.values(elements).find((el) => el.kind !== "level");
    expect(wall && index.touchedBy(change(wall, undefined)).size).toBe(0);
  });

  it("reaches both views when one answer is worked out inside another", () => {
    const elements = model();
    const { id } = level(elements);
    const outer = withElementReads(elements, (read) => withElementReads(read, (inner) => [inner[id]?.id, readingKinds(inner, ["wall"]) === elements]));
    expect(outer.result.result).toEqual([id, true]);
    for (const { reads } of [outer, outer.result]) expect([[...reads.ids], [...reads.kinds], reads.all]).toEqual([[id], ["wall"], false]);
  });

  it("tracks newly hosted records, moves and removals without watching unrelated edits", () => {
    const elements = model();
    const index = new ReadIndex();
    for (const wall of ["w1", "w2"]) {
      const { reads, result } = withElementReads(elements, (view) => hostedIds(view, wall));
      expect(result).toEqual([]);
      expect(reads.all).toBe(false);
      index.put(wall, reads);
    }
    const door = { kind: "opening", hostId: "w1" } as const;
    const moved = { ...door, hostId: "w2" };
    const touched = (was?: typeof door | typeof moved, is?: typeof door | typeof moved) =>
      [...index.touchedBy([{ id: "door", was, is }])].sort();
    expect(touched(undefined, door)).toEqual(["w1"]);
    expect(touched(door, moved)).toEqual(["w1", "w2"]);
    expect(touched(moved)).toEqual(["w2"]);
    expect(index.touchedBy(change(level(elements), undefined)).size).toBe(0);
    index.put("w2", null);
    expect(touched(moved)).toEqual([]);
  });

  it("notes a record looked for in any way, found or not", () => {
    const elements = model();
    const { id } = level(elements);
    const looks: Readonly<Record<string, (read: Elements) => unknown>> = {
      get: (read) => read[id],
      in: (read) => id in read,
      hasOwn: (read) => Object.hasOwn(read, id),
      descriptor: (read) => Object.getOwnPropertyDescriptor(read, id),
      missing: (read) => Object.hasOwn(read, "not-there"),
    };
    const noted = Object.fromEntries(Object.entries(looks).map(([how, look]) => [how, [...withElementReads(elements, look).reads.ids]]));
    expect(noted).toEqual({ get: [id], in: [id], hasOwn: [id], descriptor: [id], missing: ["not-there"] });
  });

  it("notes the whole model once when it is listed, and not each record", () => {
    const elements = model();
    const lists: ((read: Elements) => unknown)[] = [
      (read) => Object.keys(read), (read) => Object.values(read), (read) => Object.entries(read), (read) => ({ ...read }),
      (read) => { for (const id in read) void read[asElementId(id)]; },
    ];
    for (const list of lists) {
      const { reads } = withElementReads(elements, (read) => { void read[level(elements).id]; list(read); return read[asElementId("other")]; });
      expect([reads.all, reads.ids.size, reads.kinds.size]).toEqual([true, 0, 0]);
    }
    expect(withElementReads(elements, (read) => Object.keys(read).length).result).toBe(Object.keys(elements).length);
  });

  it("gives back every answer that read what changed, as a plain search finds them", () => {
    let seed = 7;
    const pick = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
    const elements = Object.values(model());
    const kinds = [...new Set(elements.map((el) => el.kind))];
    const index = new ReadIndex();
    const held = new Map<string, ElementReads>();
    for (let step = 0; step < 2000; step++) {
      const answer = `a${pick(40)}`;
      const some = <T>(from: readonly T[]) => new Set(Array.from({ length: pick(4) }, () => from[pick(from.length)]).flatMap((x) => x ?? []));
      const reads = pick(6) ? { ids: some(elements.map((el): string => el.id)), kinds: pick(3) ? new Set<string>() : new Set<string>(kinds.slice(0, pick(2))), all: !pick(20) } : null;
      const before = held.get(answer);
      // Some keep what they read before, for an undo to go back to.
      const adds = reads && before && pick(3) === 0;
      if (adds) index.add(answer, reads);
      else index.put(answer, reads);
      if (adds) held.set(answer, { ids: new Set([...before.ids, ...reads.ids]), kinds: new Set([...before.kinds, ...reads.kinds]), all: before.all || reads.all });
      else if (reads) held.set(answer, reads);
      else held.delete(answer);
      const el = elements[pick(elements.length)];
      // Nothing is asked at first, as when a model is opened and nobody edits it yet.
      if (!el || step < 300) continue;
      const plain = [...held].filter(([, r]) => r.all || r.ids.has(el.id) || r.kinds.has(el.kind)).map(([a]) => a);
      expect([...index.touchedBy(change(el, undefined))].sort()).toEqual(plain.sort());
    }
    expect(index.touchedBy([]).size).toBe(0);
  });
});

describe("the level a wall names", () => {
  it("counts as read by every wall, though the model looks its levels up once", () => {
    const elements = model();
    const was = level(elements);
    const [wall] = elementsOfKind(elements, "wall");
    if (!wall || was.kind !== "level") throw new Error("the fixture has a wall and a level");
    const { placement: _placement, ...rest } = wall;
    const named = { ...rest, partition: { ...DEFAULT_PARTITION, level: was.name } };
    const index = new ReadIndex();
    for (const answer of ["first", "second"]) {
      const { result, reads } = withElementReads(elements, (read) => lineLevelId(named, read));
      expect(result).toBe(was.id);
      index.put(answer, reads);
    }
    for (const now of [{ ...was, name: "Renamed" }, undefined]) expect([...index.touchedBy(change(was, now))]).toEqual(["first", "second"]);
  });
});

describe("an add-on that keeps its own index by the model", () => {
  const { nameOf } = keptIndex();
  const row: UsableSourceRow = {
    id: "named.walls", label: "Named after its level", kinds: ["wall"],
    ofElement: (el, elements): readonly Usable[] => (el.kind === "wall" ? [{ id: "push", name: nameOf(elements, lineLevelId(el, elements)), trigger: "use", seconds: 1, states: [{ name: "Out", values: {} }, { name: "In", values: {} }] }] : []),
  };
  const packs = PackSet.create([definePack({ id: "named", name: "Named walls (test)", version: "1.0.0", kernel: `^${PACK_CONTRACT_VERSION}` }, [contribute(USABLE_SOURCE_POINT, [row])])]);

  it("is asked again about everything that index was read for", () => {
    withPackSet(packs, () => {
      const base = model();
      const was = level(base);
      const [wall] = elementsOfKind(base, "wall");
      if (!wall || was.kind !== "level") throw new Error("the fixture has a wall");
      const before = edited(base, (draft) => { for (let i = 0; i < 5; i++) draft[`w-${i}`] = { ...wall, id: asElementId(`w-${i}`) }; });
      const after = edited(before, (draft) => { draft[was.id] = { ...was, name: "Roof garden" }; });
      const index = new UsableIndex();
      index.read(before);
      index.read(after);
      expect([0, 1, 2, 3, 4].map((i) => index.usesOf(`w-${i}`)[0]?.name)).toEqual(Array(5).fill("Roof garden"));
      const fresh = new UsableIndex();
      fresh.read(after);
      expect([...index.ids()].sort().map((of) => [of, index.usesOf(of)])).toEqual([...fresh.ids()].sort().map((of) => [of, fresh.usesOf(of)]));
    });
  });
});

it("shares a kind index while tracking direct ids and host queries separately in a pass", () => {
  const { nameOf, built } = keptIndex();
  const read = directReadsInPass(model());
  const query = (id: string) => read(elements => {
    nameOf(elements, "L1");
    expect(elements[id]?.kind).toBe("wall");
    hostedIds(elements, id);
  });
  const first = query("w1"), second = query("w2");
  expect(built.times).toBe(1);
  for (const [id, answer] of [["w1", first], ["w2", second]] as const) {
    expect(answer.ids).toEqual(new Set([id]));
    expect(answer.hosts).toEqual(new Set([id]));
    expect(answer.kinds).toEqual(new Set(["level"]));
  }
});
