/**
 * @jest-environment node
 *
 * #2656: a quantity change names a sized pipe row by its size label, then
 * the group's word. A pack material's label already ends in "pipe"
 * ("Reinforced concrete pipe"), so the row read "15\" reinforced concrete
 * pipe pipe". The group's word is now left out when the size already ends
 * with it (in either case, singular or plural); a built-in material still
 * reads "4\" cast iron pipe".
 *
 * Fails on the old code: the reinforced concrete row reads "... pipe pipe".
 */
import { asElementId, MEASURE_RULE_POINT, quantityDeltasBetween, sizedGroupLabel, sizeLabel, type BimElement, type MeasureRuleDef, type RunSegment } from "../src";
import { contribute, definePack, PackSet, withPackSet } from "../src/packs";
import { PIPE_MATERIAL_POINT } from "../src/routing/pipe/materials";

const IN = 25.4;
const FT = 304.8;

const PIPE_RULE: MeasureRuleDef = {
  id: "zz.pipe",
  label: "Pipe",
  kinds: ["run_segment"],
  appliesTo: (el) => el.kind === "run_segment" && el.size.shape === "pipe",
  measures: [{ key: "qto.length", kind: "length", unit: "m", from: "centreline length by size and material", label: "Length", primary: true }],
  sizeGroup: (el) => (el.kind === "run_segment" && el.size.shape === "pipe" ? sizeLabel(el.size) : null),
  measure: (el): Readonly<Record<string, number>> => (el.kind === "run_segment" ? { "qto.length": Math.hypot(el.end.x - el.start.x, el.end.y - el.start.y) / 1000 } : {}),
};

const ADDON = definePack({ id: "zz", name: "Test pipes", version: "1.0.0", kernel: "^1.0.0" }, [
  contribute(PIPE_MATERIAL_POINT, [{ id: "zz.rcp", label: "Reinforced concrete pipe", fallback: "pe" }]),
  contribute(MEASURE_RULE_POINT, [PIPE_RULE]),
]);
const SET = PackSet.create([ADDON]);

function pipe(id: string, size: RunSegment["size"], lengthFt: number): BimElement {
  const record: RunSegment = {
    version: 1, authoredRev: {}, id: asElementId(id), kind: "run_segment", domain: "pipe", systemId: asElementId("storm"), levelId: asElementId("site"),
    start: { x: 0, y: 0, z: 0 }, end: { x: lengthFt * FT, y: 0, z: 0 }, size, links: {}, branches: [], flow: 0,
  };
  return record;
}

const labelsFor = (el: BimElement): string[] =>
  withPackSet(SET, () => quantityDeltasBetween({}, { [el.id]: el }, [el.id]).map((row) => row.label));

describe("quantity change size labels (#2656)", () => {
  it("names a new reinforced concrete pipe once, not 'pipe pipe'", () => {
    const rcp = pipe("st-101", { shape: "pipe", materialId: "zz.rcp", material: "pe", nominalMm: 15 * IN }, 98);
    const labels = labelsFor(rcp);
    expect(labels).toEqual(['+98 ft of 15" reinforced concrete pipe']);
  });

  it("keeps the group's word after a built-in material: '4\" cast iron pipe'", () => {
    const ci = pipe("p-1", { shape: "pipe", material: "cast_iron", nominalMm: 4 * IN }, 20);
    expect(labelsFor(ci)).toEqual(['+20 ft of 4" cast iron pipe']);
  });
});

describe("sizedGroupLabel", () => {
  it("drops the group word when the size group already names it", () => {
    expect(sizedGroupLabel('15" Reinforced concrete pipe', "Pipe")).toBe('15" Reinforced concrete pipe');
    expect(sizedGroupLabel('18" reinforced concrete pipe', "Pipes")).toBe('18" reinforced concrete pipe');
  });

  it("keeps the group word for a built-in material", () => {
    expect(sizedGroupLabel('4" cast iron', "Pipe")).toBe('4" cast iron Pipe');
    expect(sizedGroupLabel('4" PVC', "Pipe")).toBe('4" PVC Pipe');
  });

  it("only matches a whole trailing word", () => {
    expect(sizedGroupLabel('2" standpipe', "Pipe")).toBe('2" standpipe Pipe');
  });
});
