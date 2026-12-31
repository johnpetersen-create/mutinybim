/** @jest-environment node */
/**
 * Walls, slabs, beams and columns go out with their standard base quantity set, holding the takeoff's own values
 * (`measureElement`) in the file's units (mm, m², m³) (#2118).
 *
 * Fails on the old code: the export wrote no quantity set on any of them.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { landImport, measureElement, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { exportIfc, importIfc, readIfcSource } from "../src";
import { twoLevels, type Log } from "../../bim-kernel/__tests__/a13a-fixtures";
import { hostModel, IfcText } from "./i9-fixtures";

beforeAll(() => installFirstPartyAddOns());

const PROJECT = { id: "0f0c1b52-6f5e-4c56-8f0e-1c4c3f2f2118", name: "Base quantities" };

/** Each element's `Qto_*BaseQuantities`, by record id: set name, then value by quantity name, read from the file's text. */
function baseSets(model: ModelState) {
  const out = exportIfc({ model, project: PROJECT, timeStamp: "2026-12-01T00:00:00" });
  const rows = new Map([...out.text.matchAll(/^(#\d+)=(IFC[A-Z0-9]+)\((.*)\);\r?$/gm)].map((m) => [m[1]!, { type: m[2]!, args: m[3]! }]));
  const refs = (args: string) => args.match(/#\d+/g) ?? [];
  const guidOf = (ref: string) => /^'([^']+)'/.exec(rows.get(ref)?.args ?? "")?.[1];
  const byGuid = new Map<string, Record<string, Record<string, number>>>();
  for (const { type, args } of rows.values()) {
    if (type !== "IFCRELDEFINESBYPROPERTIES") continue;
    const all = refs(args);
    const set = rows.get(all[all.length - 1]!);
    const name = /'(Qto_\w+BaseQuantities)'/.exec(set?.args ?? "")?.[1];
    if (set?.type !== "IFCELEMENTQUANTITY" || !name) continue;
    const values = Object.fromEntries(refs(set.args).map((r) => {
      const q = /^'([^']+)',\$,\$,([^,]+),/.exec(rows.get(r)!.args)!;
      return [q[1]!, Number(q[2])];
    }));
    for (const object of all.slice(0, -1)) byGuid.set(guidOf(object)!, { ...byGuid.get(guidOf(object)!), [name]: values });
  }
  return { sets: (id: string) => byGuid.get(out.report.globalIds[id]!), warnings: out.report.warnings };
}

const line = (x1: number, y1: number, x2: number, y2: number) => ({ kind: "line", start: { x: x1, y: y1 }, end: { x: x2, y: y2 } });
const RECT = [{ x: 0, y: 0 }, { x: 6000, y: 0 }, { x: 6000, y: 4000 }, { x: 0, y: 4000 }];

function building(): Log {
  const m = twoLevels("base-quantities");
  m.ok({ type: "create_element", kind: "wall", elementId: "wall", levelId: "L1", placement: line(0, 0, 6000, 0), size: { heightMm: 3000, thicknessMm: 200 } });
  m.ok({ type: "create_hosted", kind: "opening", elementId: "door", openingType: "door", mark: "101", hostId: "wall", s: 2000, side: 1, size: { widthMm: 900, heightMm: 2100 } });
  m.ok({ type: "create_element", kind: "slab", elementId: "slab", levelId: "L1", placement: { kind: "area", outline: RECT }, size: { thicknessMm: 150 } });
  m.ok({ type: "create_element", kind: "beam", elementId: "beam", levelId: "L1", placement: line(0, 0, 6000, 0), baseOffsetMm: 3000, size: { widthMm: 200, depthMm: 400 } });
  m.ok({ type: "create_element", kind: "column", elementId: "column", levelId: "L1", placement: { kind: "point", position: { x: 9000, y: 0 }, rotationDeg: 0 }, size: { widthMm: 300, depthMm: 400, heightMm: 3000 } });
  return m;
}

const measured = (model: ModelState, id: string) => measureElement(model.elements, model.elements[id]!)!.values;

describe("IFC base quantities", () => {
  it("writes each element's set with the takeoff's values in the file's units", () => {
    const m = building().head;
    const { sets } = baseSets(m);
    const wall = measured(m, "wall");
    const slab = measured(m, "slab");
    const beam = measured(m, "beam");
    const column = measured(m, "column");

    expect(Object.keys(sets("wall")!)).toEqual(["Qto_WallBaseQuantities"]);
    const w = sets("wall")!.Qto_WallBaseQuantities!;
    expect(Object.keys(w).sort()).toEqual(["GrossSideArea", "Height", "Length", "NetSideArea", "NetVolume", "Width"]);
    expect(w.Length).toBeCloseTo(wall["qto.length"]! * 1000, 6);
    expect(w.NetSideArea).toBeCloseTo(wall["qto.area_net"]!, 9);
    expect(w.NetVolume).toBeCloseTo(wall["qto.volume"]!, 9);
    // By hand: 6 × 3 m less a 0.9 × 2.1 m door, 0.2 m thick.
    expect(w).toMatchObject({ Length: 6000, Width: 200, Height: 3000, GrossSideArea: 18 });
    expect(w.NetSideArea).toBeCloseTo(16.11, 9);
    expect(w.NetVolume).toBeCloseTo(3.222, 9);

    const s = sets("slab")!.Qto_SlabBaseQuantities!;
    expect(s.NetArea).toBeCloseTo(slab["qto.area"]!, 9);
    expect(s.NetVolume).toBeCloseTo(slab["qto.volume"]!, 9);
    expect(s).toEqual({ Depth: 150, NetArea: 24, NetVolume: expect.closeTo(3.6, 9) });

    const b = sets("beam")!.Qto_BeamBaseQuantities!;
    expect(b.Length).toBeCloseTo(beam["qto.length"]! * 1000, 6);
    expect(b.NetVolume).toBeCloseTo(beam["qto.volume"]!, 9);
    expect(b).toEqual({ Length: 6000, CrossSectionArea: expect.closeTo(0.08, 9), NetVolume: expect.closeTo(0.48, 9) });

    const c = sets("column")!.Qto_ColumnBaseQuantities!;
    expect(c.Length).toBeCloseTo(column["qto.length"]! * 1000, 6);
    expect(c.NetVolume).toBeCloseTo(column["qto.volume"]!, 9);
    expect(c).toEqual({ Length: 3000, CrossSectionArea: expect.closeTo(0.12, 9), NetVolume: expect.closeTo(0.36, 9) });
  });

  it("preserves mapped wall width and flags a discrepancy with the body used for volume", () => {
    const m = building();
    m.ok({ type: "set_element_values", elementIds: ["wall"], values: { "architecture.total_thickness": 250 } });
    const { sets, warnings } = baseSets(m.head);
    expect(sets("wall")!.Qto_WallBaseQuantities).toMatchObject({ Width: 250, NetVolume: expect.closeTo(3.222, 9) });
    expect(warnings).toContain("wall: mapped Width (250 mm) differs from the wall body (200 mm). NetVolume uses the body thickness.");
  });

  it("writes no height for a wall whose top slopes, and its area and volume from the profile", () => {
    const m = building().head;
    const wall = { ...m.elements.wall!, height: 3000, bodyProfile: [{ atMm: 0, baseMm: 0, topMm: 2000 }, { atMm: 6000, baseMm: 0, topMm: 3000 }] } as BimElement;
    const { door: _door, ...rest } = m.elements;
    const w = baseSets({ ...m, elements: { ...rest, wall } }).sets("wall")!.Qto_WallBaseQuantities!;
    expect(w).toEqual({ Length: 6000, Width: 200, GrossSideArea: 15, NetSideArea: 15, NetVolume: expect.closeTo(3, 9) });
  });

  it("writes only what is known: a beam with no stated size has a length and nothing else", () => {
    const m = building();
    m.ok({ type: "create_element", kind: "beam", elementId: "unsized", levelId: "L1", placement: line(0, 8000, 5000, 8000), baseOffsetMm: 3000 });
    expect(measured(m.head, "unsized")["qto.volume"]).toBeUndefined();
    expect(baseSets(m.head).sets("unsized")!.Qto_BeamBaseQuantities).toEqual({ Length: 5000 });
  });

  it("gives a sloped beam the section area square to its line", () => {
    const m = building();
    // 6 m up in 8 m of plan, so 10 m along its line. Its depth is plumb, so the section square to it is 0.8 of 0.2 × 0.4 m.
    m.ok({ type: "create_element", kind: "beam", elementId: "sloped", levelId: "L1", placement: line(0, 8000, 8000, 8000), baseOffsetMm: 3000, endOffsetMm: 9000, size: { widthMm: 200, depthMm: 400 } });
    expect(baseSets(m.head).sets("sloped")!.Qto_BeamBaseQuantities).toEqual({ Length: 10000, CrossSectionArea: expect.closeTo(0.064, 9), NetVolume: expect.closeTo(0.64, 9) });
  });

  it("counts a slab's turned-down edge in its volume, as the takeoff does, and says the edge isn't drawn", () => {
    const m = building();
    m.ok({ type: "set_slab_edge_thickening", slabId: "slab", thickeningId: "t1", thickening: { edge: 0, widthMm: 300, depthMm: 400 } });
    const { sets, warnings } = baseSets(m.head);
    // 24 m² × 0.15 m, and 6 × 0.3 × 0.4 m below it.
    expect(sets("slab")!.Qto_SlabBaseQuantities).toEqual({ Depth: 150, NetArea: 24, NetVolume: expect.closeTo(3.6 + 0.72, 9) });
    expect(warnings.some((w) => w.includes("slab: its 1 turned-down edge") && w.includes("NetVolume quantity counts"))).toBe(true);
  });

  it("keeps an imported wall's own set whole until the wall is edited, then writes the takeoff's", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    const wall = f.wall("Level 1", "Wall 1", [0, 0], 4000, 200, 3000);
    const area = f.add("IFCQUANTITYAREA", "'NetSideArea',$,$,11.5,$");
    const qto = f.add("IFCELEMENTQUANTITY", `${f.guid()},$,'Qto_WallBaseQuantities',$,$,(#${area})`);
    f.add("IFCRELDEFINESBYPROPERTIES", `${f.guid()},$,$,$,(#${wall}),#${qto}`);
    const opts = { model: hostModel(), referenceId: "ref", sourceKey: "v1", sourceId: "ver-1", label: "Kept", disciplines: ["architecture"] };
    const model = landImport(opts.model, importIfc(f.text(), opts).records).model;
    const got = Object.values(model.elements).find((el) => el.kind === "wall" && !opts.model.elements[el.id])!;
    expect(baseSets(model).sets(got.id)!.Qto_WallBaseQuantities).toEqual({ NetSideArea: 11.5 });

    const taller = { ...got, height: 3500 } as BimElement;
    const after = { ...model, elements: { ...model.elements, [got.id]: taller } };
    expect(baseSets(after).sets(got.id)!.Qto_WallBaseQuantities).toEqual({ Length: 4000, Width: 200, Height: 3500, GrossSideArea: 14, NetSideArea: 14, NetVolume: expect.closeTo(2.8, 9) });
  });
});

it("carries the takeoff's assumption with the footing volume, only while the thickness is unstated", () => {
  const m = twoLevels("footing-volume");
  m.ok({ type: "create_element", kind: "component", category: "footing", classId: "struct.footing_pad", elementId: "pad", levelId: "L1",
    placement: { kind: "point", position: { x: 0, y: 0 } }, size: { widthMm: 2000, depthMm: 2000 } });
  const quantity = () => {
    const out = exportIfc({ model: m.head, project: PROJECT, timeStamp: "2026-12-01T00:00:00" });
    const source = readIfcSource(out.text, { sourceId: "pad", label: "Footings", disciplines: ["structure"] });
    const pad = source.products.find((p) => p.sourceId === out.report.globalIds.pad);
    const set = pad?.keptSets?.find((q) => q.kind === "quantities" && q.name === "Qto_FootingBaseQuantities");
    return set?.properties.find((p) => p.name === "NetVolume");
  };
  const expected = { kind: "quantity", quantity: "volume", value: expect.closeTo(1.8288, 8) };
  const basis = measureElement(m.head.elements, m.head.elements.pad!)?.assumed?.["qto.volume"];
  expect(basis).toContain("18 in.");
  expect(quantity()).toMatchObject({ description: basis, value: expected });
  m.ok({ type: "set_element_values", elementIds: ["pad"], values: { "struct.footing_thickness_mm": 457.2 } });
  const stated = quantity();
  expect(stated?.value).toMatchObject(expected);
  expect(stated).not.toHaveProperty("description");
});
