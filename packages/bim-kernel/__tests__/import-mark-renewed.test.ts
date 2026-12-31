/**
 * @jest-environment node
 *
 * Landing takes a joint to a refused record off its neighbour. The neighbour's import mark is renewed then: nobody
 * edited it, so the quantities it kept from its file still describe it.
 *
 * Fails before the fix: the mark no longer fits, and the untouched neighbour reads as edited.
 */
import { asElementId, keptQuantitiesHold, withoutDropped, type BimElement, type Opening, type PartInstance, type RunSegment, type Wall } from "@permitzip/bim-kernel";
import { withKeptSets } from "../src/import/kept-sets";
import { withMarkRenewed } from "../src/import/renewed-marks";

const provenance = { ifcGlobalId: "0000000000000000000001", source: "ver-1" };
const partition = { level: "Level 1", zone: "Z1", discipline: "mechanical" };
const sets = [{ name: "Qto", kind: "quantities", values: [] }] as unknown as Parameters<typeof withKeptSets>[1];
const id = asElementId;
const common = { version: 0, authoredRev: {}, partition, provenance } as const;

const run = (name: string, x: number, links: RunSegment["links"]): RunSegment => ({ ...common, id: id(name), kind: "run_segment", domain: "duct", systemId: id("s"), levelId: id("L1"), start: { x, y: 0, z: 3000 }, end: { x: x + 2000, y: 0, z: 3000 }, size: { shape: "round", diameter: 200 }, links, branches: [], flow: 0 });
const marked = <T extends BimElement>(el: T, records: readonly BimElement[] = []): T => withKeptSets(el, sets, records);
const holds = (el: BimElement | undefined, all: readonly BimElement[]): boolean => !!el && keptQuantitiesHold(el, Object.fromEntries(all.map((e) => [e.id, e])));

const a = marked(run("a", 0, { end: { elementId: id("b"), port: "start" } }));
const b = run("b", 2000, { start: { elementId: id("a"), port: "end" } });

it("renews the mark of a run that loses a joint to a refused record", () => {
  const kept = withoutDropped([a, b], new Set([b.id]));
  expect(kept).toHaveLength(1);
  expect(kept[0]).toMatchObject({ id: "a", links: {} });
  expect(holds(kept[0], kept)).toBe(true);
});

it("renews the mark of equipment that loses a joint to a refused record, and keeps its other joints", () => {
  const plain: PartInstance = {
    ...common, id: id("ahu"), kind: "part", typeId: id("t"), levelId: id("L1"), position: { x: -500, y: 0 }, offsetMm: 0, rotationDeg: 0, mark: "AHU-1", values: {},
    links: { supply: { elementId: b.id, port: "start" }, return: { elementId: a.id, port: "end" } }, feeds: [b.id], served: { supply: b.id },
  };
  const equipment = marked(plain);
  const kept = withoutDropped([equipment, a, b], new Set([b.id]));
  const now = kept.find((r) => r.id === "ahu");
  expect(now).toMatchObject({ links: { return: { elementId: "a", port: "end" } } });
  expect(now).not.toHaveProperty("links.supply");
  expect(now).not.toHaveProperty("feeds");
  expect(now).not.toHaveProperty("served");
  expect(holds(now, kept)).toBe(true);
  // Moved after that, it reads as edited.
  expect(holds({ ...now, position: { x: 0, y: 0 } } as BimElement, kept)).toBe(false);
});

it("leaves everything else as it was: a record that loses nothing is the same record", () => {
  const alone = marked(run("c", 9000, {}));
  expect(withoutDropped([a, b, alone], new Set([b.id])).find((r) => r.id === "c")).toBe(alone);
});

it("doesn't renew a mark that didn't fit before, or give one to a record without", () => {
  const edited: RunSegment = { ...a, size: { shape: "round", diameter: 250 } };
  expect(holds(withoutDropped([edited, b], new Set([b.id]))[0], [])).toBe(false);
  const history = withKeptSets(run("a", 0, a.links), sets, [], true);
  const [kept] = withoutDropped([history, b], new Set([b.id]));
  expect(kept && "provenance" in kept ? kept.provenance?.ifcSetsOf : "gone").toBeUndefined();
});

it("doesn't renew the mark of a run whose end moves too", () => {
  const moved: RunSegment = { ...a, end: { ...a.end, x: 1950 }, links: {} };
  expect(withMarkRenewed(a, moved, [a, b])).toBe(moved);
});

it("keeps the old mark of a wall that loses a refused door, since its net area changed", () => {
  const plain: Wall = { ...common, id: id("w"), kind: "wall", start: { x: 0, y: 0 }, end: { x: 4000, y: 0 }, thickness: 200, height: 3000, wallType: "Imported" };
  const door: Opening = { ...common, id: id("o"), kind: "opening", hostId: plain.id, openingType: "door", offset: 1000, width: 900, height: 2100, mark: "D1", position: { x: 1000, y: 0 } };
  const wall = marked(plain, [plain, door]);
  expect(holds(wall, [wall, door])).toBe(true);
  const kept = withoutDropped([wall, door], new Set([door.id]));
  expect(kept).toEqual([wall]);
  expect(holds(kept[0], kept)).toBe(false);
});
