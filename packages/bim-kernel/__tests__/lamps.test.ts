/**
 * @jest-environment node
 * @mutinybim-bare-kernel
 *
 * The lamps in a model, for any add-on (kernel `lamps/`): asked about once,
 * and again only after something an answer read has changed.
 */
import { asElementId, DEFAULT_SETTINGS, draftElements, EFFECT_SOURCE_POINT, effectLinksOf, freezeElements, LAMP_SOURCE_POINT, LampIndex, lampReads, lampSourceRowProblems, playCopy, updatePlayCopy, type BimElement, type EffectSourceRow, type Lamp, type LampSourceRow, type ModelState } from "@permitzip/bim-kernel";
import { bindModelPacks, contribute, definePack, PACK_CONTRACT_VERSION, PackSet, withPackSet } from "@permitzip/bim-kernel/packs";

type Elements = ModelState["elements"];

/** An add-on nobody here has heard of: its beacons take their color from the pole they stand on. */
const read = jest.fn((record: BimElement, elements: Elements): readonly Lamp[] | null => {
  const { pole, broken } = record as unknown as { pole?: string; broken?: true };
  if (broken) throw new Error("no such bulb");
  const from = pole === undefined ? undefined : (elements[asElementId(pole)] as unknown as { color?: number } | undefined);
  return from?.color === undefined ? null : [{ id: record.id, elementId: record.id, positionMm: [0, 0, 3000], direction: [0, 0, -1], intensityCandela: 900, lumens: 2000, colorHex: from.color, beamAngleDeg: 90, penumbra: 0.5, rangeMm: 5000, apertureMm: [200, 200] }];
});
const BEACONS: LampSourceRow = { id: "acme.beacons", label: "Beacons", kinds: ["acme.beacon"], read };
const PACKS = PackSet.create([definePack({ id: "acme", name: "Acme (test)", version: "1.0.0", kernel: `^${PACK_CONTRACT_VERSION}` }, [contribute(LAMP_SOURCE_POINT, [BEACONS])])]);

const beacon = (id: string, more: object) => [id, { id, kind: "acme.beacon", version: 1, authoredRev: {}, ...more }] as const;
const start = freezeElements(Object.fromEntries([
  ["red", { id: "red", kind: "acme.pole", version: 1, authoredRev: {}, color: 0xff0000 }], ["green", { id: "green", kind: "acme.pole", version: 1, authoredRev: {}, color: 0x00ff00 }],
  beacon("b2", { pole: "red" }), beacon("b1", { pole: "red" }), beacon("b3", { pole: "green" }), beacon("b4", {}),
]) as unknown as Elements);

function edited(from: Elements, id: string, next: object | null): Elements {
  const draft = draftElements(from) as Record<string, unknown>;
  if (next) draft[id] = { ...(from[asElementId(id)] ?? { id, version: 1, authoredRev: {} }), ...next };
  else delete draft[id];
  return freezeElements(draft as unknown as Elements);
}
const inPack = <T>(work: () => T): T => withPackSet(PACKS, work);

it("asks again only about what an edit touched, and gives the very same list when no lamp changes", () => {
  const index = new LampIndex();
  const lamps = inPack(() => index.read(start));
  expect([lamps.map((lamp) => lamp.id), index.asked]).toEqual([["b1", "b2", "b3"], 4]);
  expect(lamps).toEqual([...inPack(() => lampReads(BEACONS, start))].sort((a, b) => (a.id < b.id ? -1 : 1)));

  const note = edited(start, "note", { kind: "acme.note", text: "x" });
  expect([inPack(() => index.read(note)) === lamps, index.asked]).toEqual([true, 0]);
  // A field of the pole that no lamp shows.
  const painted = edited(note, "red", { height: 9 });
  expect([inPack(() => index.read(painted)) === lamps, index.asked]).toEqual([true, 2]);
  const blue = edited(painted, "red", { color: 0x0000ff });
  expect([inPack(() => index.read(blue)).map((lamp) => lamp.colorHex), index.asked]).toEqual([[0x0000ff, 0x0000ff, 0x00ff00], 2]);
  const gone = edited(edited(blue, "b1", null), "b4", { pole: "green" });
  expect([inPack(() => index.read(gone)).map((lamp) => lamp.id), index.asked]).toEqual([["b2", "b3", "b4"], 2]);
  // An undo goes back to what it was.
  expect(inPack(() => index.read(start))).toEqual(lamps);
});

it("says which record an add-on failed on, and keeps the lamps of the rest", () => {
  const failed = jest.fn();
  const bad = edited(start, "b1", { broken: true });
  expect(inPack(() => new LampIndex(failed).read(bad)).map((lamp) => lamp.id)).toEqual(["b2", "b3"]);
  expect(failed).toHaveBeenCalledWith(BEACONS, "b1", expect.any(Error));
});

it("goes from one model to the next, whose records have the same ids and are something else", () => {
  // `b1` is a beacon in both, `red` a pole in one and a beacon in the other, and `b2` no beacon any more.
  const next = freezeElements(Object.fromEntries([
    beacon("b1", { pole: "green" }), beacon("red", { pole: "green" }), ["green", { id: "green", kind: "acme.pole", version: 1, authoredRev: {}, color: 0x123456 }], ["b2", { id: "b2", kind: "acme.pole", version: 1, authoredRev: {}, color: 1 }],
  ]) as unknown as Elements);
  const index = new LampIndex();
  const fresh = (of: Elements) => inPack(() => new LampIndex().read(of));
  for (const of of [start, next, start]) expect(inPack(() => index.read(of))).toEqual(fresh(of));
  expect(fresh(next).map((lamp) => [lamp.id, lamp.colorHex])).toEqual([["b1", 0x123456], ["red", 0x123456]]);
});

describe("in a guest's copy", () => {
  /** One name for both of an add-on's rows, over the same records. */
  const SWITCHED: EffectSourceRow = {
    id: BEACONS.id, label: "Beacons", kinds: ["acme.beacon"],
    read: ({ id }) => ({ nodes: [{ id: `acme:${id}`, name: "Beacon" }], uses: [{ elementId: id, node: `acme:${id}`, as: "supply" }], handles: [{ elementId: id, node: `acme:${id}`, name: "Beacon" }] }),
  };
  const both = PackSet.create([definePack({ id: "acme", name: "Acme (test)", version: "1.0.0", kernel: `^${PACK_CONTRACT_VERSION}` }, [contribute(LAMP_SOURCE_POINT, [BEACONS]), contribute(EFFECT_SOURCE_POINT, [SWITCHED])])]);
  const modelOf = (elements: Elements): ModelState => ({ modelId: "beacons", revision: 1, elements, connections: [], settings: DEFAULT_SETTINGS }) as unknown as ModelState;
  bindModelPacks("beacons", both);
  const seen = (elements: Elements) => ({ lamps: new LampIndex().read(elements).map((lamp) => [lamp.id, lamp.colorHex]), worked: ["b1", "b2", "b3", "b4"].filter((id) => effectLinksOf(elements).graph.hasHandles(id)) });

  it("keeps the two answers about one record apart, also after an edit to it", () => {
    const copy = withPackSet(both, () => playCopy(modelOf(start)));
    expect(withPackSet(both, () => seen(copy.model.elements))).toEqual({ lamps: [["b1", 0xff0000], ["b2", 0xff0000], ["b3", 0x00ff00]], worked: ["b1", "b2", "b3", "b4"] });
    const next = edited(start, "b1", { pole: "green" });
    const after = withPackSet(both, () => updatePlayCopy(copy, modelOf(next), ["b1"]));
    expect(withPackSet(both, () => seen(after?.copy.model.elements ?? {}))).toEqual({ lamps: [["b1", 0x00ff00], ["b2", 0xff0000], ["b3", 0x00ff00]], worked: ["b1", "b2", "b3", "b4"] });
  });
});

it("has no lamps once the add-on is off", () => {
  const index = new LampIndex();
  expect(inPack(() => index.read(start)).length).toBe(3);
  expect(withPackSet(PackSet.create([]), () => index.read(start))).toEqual([]);
});

it("says in words what is wrong with a row", () => {
  expect(lampSourceRowProblems([BEACONS])).toEqual([]);
  expect(lampSourceRowProblems([{ ...BEACONS, label: " ", kinds: [] }])).toEqual(["lamp source acme.beacons has no label", "lamp source acme.beacons names no kinds of record it reads"]);
});
