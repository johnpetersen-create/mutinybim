/** @jest-environment node */
/**
 * A guest's copy follows an edit for every record that read what it changed.
 * All of them once read through one view of the model, so an index the first
 * one built answered the rest, and nothing noted that they had read it too.
 */
import { asElementId, DEFAULT_PARTITION, draftElements, elementsOfKind, elementKeys, freezeElements, hostedIds, PLAY_VALUES_POINT, playCopy, updatePlayCopy, type BimElement, type ModelState } from "../src";
import { contribute, definePack, PACK_CONTRACT_VERSION, PackSet, withPackSet } from "../src/packs";
import { twoLevels } from "./a13a-fixtures";

type Elements = ModelState["elements"];
const CLASS = "arch.component";
const KEY = "counts.said";
/** What each record says it read, by how it looks. `asked` counts how often it was worked out. */
const LOOKS: Readonly<Record<string, (elements: Elements) => number>> = {
  kind: (elements) => elementsOfKind(elements, "opening").length,
  keys: (elements) => elementKeys(elements).filter((id) => id.startsWith("d")).length,
  hosted: (elements) => hostedIds(elements, "w1").length,
  notes: (elements) => elementsOfKind(elements, "determination").length,
};
const asked = new Map<string, number>();
const row = {
  id: "counts.values", keys: [],
  forClass: { classId: CLASS, keys: [KEY], read: (el: BimElement, elements: Elements): Record<string, number> => {
    asked.set(el.id, (asked.get(el.id) ?? 0) + 1);
    return { [KEY]: LOOKS[el.id.split("-")[0] ?? ""]?.(elements) ?? -1 };
  } },
};
const packs = PackSet.create([definePack({ id: "counts", name: "Counts (test)", version: "1.0.0", kernel: `^${PACK_CONTRACT_VERSION}` }, [contribute(PLAY_VALUES_POINT, [row])])]);

const record = (el: object): BimElement => ({ version: 1, partition: DEFAULT_PARTITION, ...el }) as unknown as BimElement;
const component = (id: string) => record({ id, kind: "component", classId: CLASS, levelId: "L1", category: "furniture", typeName: "t", position: { x: 0, y: 0 }, size: { x: 1, y: 1 }, rotationDeg: 0, values: { secret: "stays" } });
const door = (id: string, hostId = "w1") => record({ id, kind: "opening", openingType: "door", hostId, offset: 1000, width: 900, height: 2100 });
/** A guest gets none of these. */
const note = (id: string) => record({ id, kind: "determination", determination: { key: "k" } });

const edited = (model: ModelState, change: (draft: Record<string, BimElement>) => void): ModelState => {
  const draft = draftElements(model.elements);
  change(draft);
  return { ...model, elements: freezeElements(draft) };
};
// Two of each look: whichever comes second is the one that was forgotten.
const counters = Object.keys(LOOKS).flatMap((look) => [`${look}-1`, `${look}-2`]);
const start = (): ModelState => {
  const log = twoLevels("play-reads");
  for (const [id, y] of [["w1", 0], ["w2", 6000]] as const) log.ok({ type: "create_element", elementId: id, kind: "wall", levelId: "L1", size: { thicknessMm: 200, heightMm: 3000 }, placement: { kind: "line", start: { x: 0, y }, end: { x: 5000, y } } });
  return edited(log.head, (draft) => { for (const el of [...counters.map(component), door("d1"), note("n1")]) draft[el.id] = el; });
};
const said = (model: ModelState) => Object.fromEntries(counters.map((id) => [id, (model.elements[asElementId(id)] as { values?: Record<string, unknown> } | undefined)?.values]));

describe("a guest's copy after an edit", () => {
  const steps: readonly (readonly [string, string, (draft: Record<string, BimElement>) => void])[] = [
    ["a door is added", "d2", (draft) => { draft.d2 = door("d2"); }],
    ["it moves to another wall", "d2", (draft) => { draft.d2 = door("d2", "w2"); }],
    ["the first door goes", "d1", (draft) => { delete draft.d1; }],
    ["a record guests don't get is added", "n2", (draft) => { draft.n2 = note("n2"); }],
    ["one they didn't get goes", "n1", (draft) => { delete draft.n1; }],
    ["and becomes another kind", "n2", (draft) => { draft.n2 = door("n2"); }],
  ];

  it("is the one they would get afresh, for every record that listed what changed", () => withPackSet(packs, () => {
    let model = start();
    let copy = playCopy(model);
    expect(said(copy.model)).toEqual(Object.fromEntries(counters.map((id) => [id, { [KEY]: 1 }])));
    for (const [what, id, change] of steps) {
      model = edited(model, change);
      const next = updatePlayCopy(copy, model, [id]);
      if (!next) throw new Error(`${what}: a new copy isn't needed`);
      copy = next.copy;
      expect([what, said(copy.model)]).toEqual([what, said(playCopy(model).model)]);
    }
  }));

  it("works out again only the records that could tell", () => withPackSet(packs, () => {
    const model = start();
    const again = (id: string, change: (draft: Record<string, BimElement>) => void) => {
      const copy = playCopy(model);
      asked.clear();
      updatePlayCopy(copy, edited(model, change), [id]);
      return [...asked.keys()].sort();
    };
    const keys = ["keys-1", "keys-2"];
    // Who listed the whole model can always tell.
    expect(again("w2", (draft) => { draft.w2 = { ...draft.w2, version: 9 } as BimElement; })).toEqual(keys);
    // The same door, still on its wall: whoever listed that wall is asked again too.
    expect(again("d1", (draft) => { draft.d1 = { ...draft.d1, width: 800 } as unknown as BimElement; })).toEqual([...keys, "hosted-1", "hosted-2", "kind-1", "kind-2"].sort());
    expect(again("d2", (draft) => { draft.d2 = door("d2", "w2"); })).toEqual([...keys, "kind-1", "kind-2"].sort());
    expect(again("d2", (draft) => { draft.d2 = door("d2"); })).toEqual([...keys, "hosted-1", "hosted-2", "kind-1", "kind-2"].sort());
    expect(again("n1", (draft) => { delete draft.n1; })).toEqual([...keys, "notes-1", "notes-2"].sort());
  }));
});
