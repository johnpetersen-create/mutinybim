/**
 * @jest-environment node
 *
 * A placed part's connector outside its body, or pointing the wrong way (#409). The type's own check ran only where a
 * type is made, at its catalogue size: a type saved inside an edit, or resized as it was placed, was piped without a
 * word, and nothing looked for a connector on the right face that points along it. One clear outside the part is
 * refused; the wrong way is reported with the direction to give; one on a face, recessed or on a drawn stub is fine.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { partConnectorWarnings, placedConnectorProblems, validateModel, type Command, type LibraryEntry, type PartTypeDefinition } from "../src";
import { K15Model } from "./k15-fixtures";

installFirstPartyAddOns();

const FT = 304.8;
const IN = 25.4;
const SERVICES = {
  sanitary: { kind: "sanitary" as const, domain: "pipe" as const, size: { shape: "pipe" as const, nominalMm: 4 * IN, material: "pvc" as const } },
  "chilled water": { kind: "chilled_water_supply" as const, domain: "pipe" as const, size: { shape: "pipe" as const, nominalMm: 4 * IN, material: "steel" as const } },
  "supply air": { kind: "supply_air" as const, domain: "duct" as const, size: { shape: "round" as const, diameter: 4 * IN } },
};
type Service = keyof typeof SERVICES;
const EVERY = Object.keys(SERVICES) as Service[];

type Dims = PartTypeDefinition["connectors"][number]["position"];
/** A 3 ft square pit whose depth is set where it is placed (4 ft unless it says so), its base at the bottom. */
const sump = (service: Service, position: Dims, more: Partial<PartTypeDefinition> = {}, direction: [number, number, number] = [-1, 0, 0]): LibraryEntry => ({ id: "test:sump@1", definition: {
  familyName: "Synthetic sump", typeName: "3 ft square", category: "mechanical_equipment", typeParams: [], typeValues: {},
  instanceParams: [{ name: "depth", label: "Depth", kind: "length", default: 4 * FT }],
  connectors: [{ id: "in", label: "Inlet", domain: SERVICES[service].domain, systemKind: SERVICES[service].kind, position, direction, shape: "round", diameter: 4 * IN }],
  geometry: [{ kind: "box", center: [0, 0, { formula: "0 - depth / 2" }], size: [3 * FT, 3 * FT, { param: "depth" }] }],
  symbol: [{ kind: "rect", center: [0, 0], size: [3 * FT, 3 * FT] }], tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "demo" },
  ...more,
} });
const FACE = -1.5 * FT;
/** 3 ft down whatever the depth: right in a 4 ft pit, 1 ft under a 2 ft one. */
const FIXED: Dims = [FACE, 0, -3 * FT];
/** Always halfway down. */
const FOLLOWS: Dims = [FACE, 0, { formula: "0 - depth / 2" }];

function placed(entry: LibraryEntry, depthFt = 4, rotationDeg = 0): K15Model {
  const m = new K15Model();
  m.ok({ type: "place_part", partId: "S", typeId: entry.id, partType: entry.definition, levelId: "lvl-1", position: { x: 0, y: 0 }, offsetMm: 0, rotationDeg, mark: "SP-1", values: { depth: depthFt * FT } });
  return m;
}
/** A run straight out of the inlet, the way the turned part faces. */
const pipe = (service: Service, z: number, rotationDeg = 0): Command => {
  const a = (rotationDeg * Math.PI) / 180;
  const out = (r: number) => ({ x: -r * Math.cos(a), y: -r * Math.sin(a) });
  const { kind, domain, size } = SERVICES[service];
  return { type: "route_run", levelId: "lvl-1", domain, size, idPrefix: "r", elevationMm: z, system: { id: "s", kind, name: "Service" }, from: { kind: "part", partId: "S", connectorId: "in" }, points: [out(1.5 * FT), out(8 * FT)] };
};
const def = (m: K15Model): PartTypeDefinition => {
  const type = m.el("test:sump@1");
  if (type.kind !== "part_type") throw new Error("no type");
  return type.definition;
};
const problems = (m: K15Model) => placedConnectorProblems(def(m), m.part("S").values).map((p) => `${p.label} ${p.message}`);

describe.each(EVERY)("a %s inlet that stays put when the pit is made shallower", (service) => {
  it("passes at the catalogue size, which is all the type's own check reads", () => {
    const m = placed(sump(service, FIXED));
    expect(partConnectorWarnings(def(m))).toEqual([]);
    expect(problems(m)).toEqual([]);
    const saved = m.ok(pipe(service, -3 * FT));
    expect(validateModel(m.head)).toEqual([]);
    expect(m.part("S").links?.in?.elementId).toBe("r-s1");
    m.ok({ type: "undo", revision: saved.revision });
    expect(m.part("S").links?.in).toBeUndefined();
    expect(m.segs()).toHaveLength(0);
  });

  it.each([0, 90, 37])("is reported and can't be piped at 2 ft deep, turned %d degrees, and nothing changes", (turn) => {
    const m = placed(sump(service, FIXED), 2, turn);
    expect(problems(m)).toEqual(["Inlet is 12 in outside the part's own body; put it on a face, or draw the stub it stands on"]);
    const kept = JSON.stringify(m.head);
    const said = m.refused(pipe(service, -3 * FT, turn));
    expect(said).toMatch(/^SP-1's inlet is 1'-0" off the part's own body, so a run joined there would end in the air\. In 3 ft square, move Inlet onto a face/);
    expect(JSON.stringify(m.head)).toBe(kept);
  });

  it.each([[2, 0], [2, 90], [6, 0], [6, 37]])("is fine when it follows the depth (%d ft deep, turned %d degrees)", (depth, turn) => {
    const m = placed(sump(service, FOLLOWS), depth, turn);
    expect(problems(m)).toEqual([]);
    m.ok(pipe(service, (-depth / 2) * FT, turn));
    expect(validateModel(m.head)).toEqual([]);
  });

  it("won't take another run's end either", () => {
    const m = placed(sump(service, FIXED), 2);
    const { kind, domain, size } = SERVICES[service];
    m.ok({ type: "route_run", levelId: "lvl-1", domain, size, idPrefix: "main", elevationMm: -3 * FT, system: { id: "s", kind, name: "Service" }, points: [{ x: -8 * FT, y: -8 * FT }, { x: -8 * FT, y: 8 * FT }] });
    const kept = JSON.stringify(m.head);
    expect(m.refused({ type: "connect_into", from: [{ elementId: "S", port: "in" }], into: "main-s1", idPrefix: "j" })).toContain("off the part's own body");
    expect(JSON.stringify(m.head)).toBe(kept);
  });
});

describe("connectors that are meant to be where they are", () => {
  const joins = (entry: LibraryEntry, x: number, z: number) => {
    const m = placed(entry);
    const { kind, domain, size } = SERVICES.sanitary;
    m.ok({ type: "route_run", levelId: "lvl-1", domain, size, idPrefix: "r", elevationMm: z, system: { id: "s", kind, name: "Service" }, from: { kind: "part", partId: "S", connectorId: "in" }, points: [{ x, y: 0 }, { x: -8 * FT, y: 0 }] });
    expect(m.part("S").links?.in).toBeDefined();
    return problems(m);
  };
  const box = (center: [number, number, number], size: [number, number, number]) => ({ kind: "box" as const, center, size });

  it("takes one on a stub drawn 10 in. out from the body", () => {
    const stub = { kind: "cylinder" as const, center: [FACE - 5 * IN, 0, -2 * FT] as [number, number, number], radius: 2 * IN, height: 10 * IN, axis: "x" as const };
    const entry = sump("sanitary", [FACE - 10 * IN, 0, -2 * FT], { geometry: [box([0, 0, -2 * FT], [3 * FT, 3 * FT, 4 * FT]), stub] });
    expect(joins(entry, FACE - 10 * IN, -2 * FT)).toEqual([]);
  });

  it("refuses the same place with no stub drawn", () => {
    const m = placed(sump("sanitary", [FACE - 10 * IN, 0, -2 * FT]));
    expect(problems(m)).toEqual([expect.stringMatching(/^Inlet is 10 in outside the part's own body/)]);
    const { kind, domain, size } = SERVICES.sanitary;
    expect(m.refused({ type: "route_run", levelId: "lvl-1", domain, size, idPrefix: "r", elevationMm: -2 * FT, system: { id: "s", kind, name: "Service" }, from: { kind: "part", partId: "S", connectorId: "in" }, points: [{ x: FACE - 10 * IN, y: 0 }, { x: -8 * FT, y: 0 }] })).toContain("10\" off");
  });

  it("takes one recessed between two side panels", () => {
    // The body stops 6 in. short of the face; two 1 in. cheeks carry on past the inlet.
    const back = -1 * FT;
    const cheek = (y: number) => box([(FACE + back) / 2, y, -2 * FT], [6 * IN, 1 * IN, 4 * FT]);
    const entry = sump("sanitary", [back, 0, -2 * FT], { geometry: [box([0.25 * FT, 0, -2 * FT], [2.5 * FT, 3 * FT, 4 * FT]), cheek(-17.5 * IN), cheek(17.5 * IN)] });
    expect(joins(entry, back, -2 * FT)).toEqual([]);
  });

  it("takes one whose rim touches the body though its centre is just outside", () => {
    expect(joins(sump("sanitary", [FACE - 1 * IN, 0, -2 * FT]), FACE - 1 * IN, -2 * FT)).toEqual([expect.stringMatching(/^Inlet is 1 in outside/)]);
  });

  it("takes one in the open space between two pieces, as a fixture's supply often is", () => {
    const entry = sump("sanitary", [-2 * FT, 0, -2 * FT], { geometry: [box([-3 * FT, 0, -2 * FT], [1 * FT, 1 * FT, 4 * FT]), box([3 * FT, 0, -2 * FT], [1 * FT, 1 * FT, 4 * FT])] });
    expect(joins(entry, -2 * FT, -2 * FT)).toEqual([]);
  });

  it("says nothing about a part with no shape drawn", () => {
    expect(placedConnectorProblems(sump("sanitary", FIXED, { geometry: [] }).definition)).toEqual([]);
  });
});

describe("which way a connector on a face points", () => {
  const R = 1.5 * FT;
  const turned = (deg: number): [number, number, number] => [-Math.cos((deg * Math.PI) / 180), Math.sin((deg * Math.PI) / 180), 0];
  const box = { kind: "box" as const, center: [0, 0, -2 * FT] as [number, number, number], size: [2 * R, 2 * R, 4 * FT] as [number, number, number] };
  const drum = { kind: "cylinder" as const, center: [0, 0, -2 * FT] as [number, number, number], radius: R, height: 4 * FT, axis: "z" as const };
  const said = (direction: [number, number, number], geometry: PartTypeDefinition["geometry"], position: Dims = [FACE, 0, -2 * FT], service: Service = "sanitary", turn = 0) =>
    problems(placed(sump(service, position, { geometry }, direction), 4, turn));

  // 90 is straight out of the face, 0 along it, -90 straight in.
  it.each([[0, null], [30, null], [60, null], [74, null], [75, null], [80, "along"], [90, "along"], [104, "along"], [105, "into"], [106, "into"], [180, "into"]] as const)("turned %d degrees from straight out: %s, on a flat side and a round one", (deg, wrong) => {
    for (const geometry of [[box], [drum]]) {
      const found = said(turned(deg), geometry);
      if (wrong === null) expect(found).toEqual([]);
      else expect(found).toEqual([expect.stringMatching(wrong === "along" ? /^Inlet points along its face \(\d+ degrees off it\), so a run would follow the wall; point it outward: direction \(-1, 0, 0\)$/ : /^Inlet faces into the part, .* direction \(-1, 0, 0\)$/)]);
    }
  });

  it.each(EVERY)("is found on %s however the part is turned, and the direction it gives puts it right", (service) => {
    for (const turn of [0, 90, 37]) {
      const [found] = said([0, 1, 0], [box], undefined, service, turn);
      const fix = /direction \(([^)]+)\)$/.exec(found ?? "")?.[1]?.split(", ").map(Number) as [number, number, number];
      expect(said(fix, [box], undefined, service, turn)).toEqual([]);
    }
  });

  it("reads the normal where the connector stands on a round wall, and on its cap", () => {
    const a = Math.PI / 5;
    const on: Dims = [R * Math.cos(a), R * Math.sin(a), -2 * FT];
    expect(said([Math.cos(a), Math.sin(a), 0], [drum], on)).toEqual([]);
    expect(said([-Math.sin(a), Math.cos(a), 0], [drum], on)).toEqual([expect.stringContaining("direction (0.809, 0.588, 0)")]);
    expect(said([1, 0, 0], [drum], [0, 0, 0])).toEqual([expect.stringContaining("direction (0, 0, 1)")]);
    expect(said([0, 0, 1], [drum], [0, 0, 0])).toEqual([]);
  });

  it("takes one that runs along a face but is clear of the body almost at once", () => {
    // On the top edge of the pit, and across the cap of a body no wider than the pipe, as a sprinkler's inlet is drawn.
    expect(said([-1, 0, 0], [box], [FACE, 0, 0])).toEqual([]);
    expect(said([1, 0, 0], [{ kind: "cylinder", center: [0, 0, -1 * IN], radius: 1 * IN, height: 2 * IN, axis: "z" }], [0, 0, 0])).toEqual([]);
  });

  it("reports a connector aimed through a thin body even if the pipe soon exits the other side", () => {
    const plate = { ...box, center: [FACE + IN / 2, 0, -2 * FT] as [number, number, number], size: [IN, 2 * R, 4 * FT] as [number, number, number] };
    expect(said([1, 0, 0], [plate])).toEqual([expect.stringContaining("faces into the part")]);
    expect(said([-1, 0, 0], [plate])).toEqual([]);
  });

  it("takes the face it leaves best where two pieces meet, so a stub's end passes", () => {
    const stub = { kind: "cylinder" as const, center: [FACE - 5 * IN, 0, -2 * FT] as [number, number, number], radius: 2 * IN, height: 10 * IN, axis: "x" as const };
    expect(said([-1, 0, 0], [box, stub], [FACE - 10 * IN, 0, -2 * FT])).toEqual([]);
    expect(said([0, 1, 0], [box, stub], [FACE - 10 * IN, 0, -2 * FT])).toEqual([]);
  });

  it("is told where the type is made too, and leaves joining it to the person", () => {
    const entry = sump("sanitary", [FACE, 0, -2 * FT], {}, [0, 1, 0]);
    expect(partConnectorWarnings(entry.definition)).toEqual([expect.stringMatching(/^3 ft square: Inlet points along its face \(0 degrees off it\)/)]);
    const m = placed(entry);
    m.ok({ type: "route_run", levelId: "lvl-1", domain: "pipe", size: SERVICES.sanitary.size, idPrefix: "r", elevationMm: -2 * FT, system: { id: "s", kind: "sanitary", name: "Service" }, from: { kind: "part", partId: "S", connectorId: "in" }, points: [{ x: FACE, y: 0 }, { x: FACE, y: 8 * FT }] });
    expect(problems(m)).toHaveLength(1);
  });
});
