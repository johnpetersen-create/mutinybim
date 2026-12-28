/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/** A rafter end on a wood plate between two studs: its load goes to both by distance, down to each stud's own footing. */
import { installedFirstPartyPacks, PackSet, withPackSet } from "@permitzip/bim-pack";
import { asElementId as id, asRevision, DEFAULT_SETTINGS, type BimElement, type ModelState } from "@permitzip/bim-kernel/types";
import { to } from "@permitzip/bim-units";
import { structuralLoadPath } from "../src";

const IN = 25.4;
const SET = PackSet.create(installedFirstPartyPacks());
const STUD_TOP = 93;
const at = (x: number, y: number) => ({ x: x * IN, y: y * IN });
const base = { version: 1, authoredRev: {} } as const;
const wood = { "material.id": "wood" };

interface Stud { readonly x: number; readonly short?: number; readonly values?: Readonly<Record<string, unknown>>; readonly gone?: boolean; readonly built?: boolean }

/** 0.1 mm, in inches: what rounding a stored position can move it by. */
const OFF = 0.1 / IN;

/**
 * A 10 ft rafter at x = 36 in. from a double-plated stud wall at y = 0 to post P, with a 1,000 lb unit 30 in. from the
 * wall: 750 lb to the wall, 250 lb to P. Each stud has its own footing.
 */
function wall(studs: readonly Stud[], opts: { readonly plate?: Readonly<Record<string, unknown>>; readonly header?: boolean; /** The plates are drawn from their other end. */ readonly reversed?: boolean; readonly plateTo?: number; /** The rafter, the plates and every stud but the `built` ones are there from the existing phase on. */ readonly phased?: boolean } = {}): ModelState {
  const column = (key: string, x: number, y: number, topIn: number, over: Partial<BimElement> = {}): BimElement[] => [
    {
      ...base, id: id(key), kind: "column", material: "timber", position: at(x, y), size: { x: 1.5 * IN, y: 3.5 * IN }, values: { mark: key, ...wood },
      placement: { kind: "line", levelId: id("L"), start: at(x, y), end: at(x, y), startOffsetMm: 0, endOffsetMm: topIn * IN, lateral: "center", vertical: "bottom" }, ...over,
    } as BimElement,
    {
      ...base, id: id(`F-${key}`), kind: "component", category: "footing", typeName: "Pad", position: at(x, y), size: { x: 6 * IN, y: 6 * IN }, rotationDeg: 0, classId: "struct.footing_pad", values: { mark: `F-${key}` },
      placement: { kind: "point", levelId: id("L"), position: at(x, y), offsetMm: 0, rotationDeg: 0 },
    } as BimElement,
  ];
  const beam = (key: string, from: readonly [number, number], end: readonly [number, number], topIn: number, width: number, depth: number, values: Readonly<Record<string, unknown>> = wood): BimElement => ({
    ...base, id: id(key), kind: "beam", start: at(...from), end: at(...end), sectionName: "", widthMm: width * IN, depthMm: depth * IN, values: { mark: key, ...values }, ...(opts.phased ? { phaseCreated: "phase-existing" } : {}),
    placement: { kind: "line", levelId: id("L"), start: at(...from), end: at(...end), startOffsetMm: topIn * IN, endOffsetMm: topIn * IN, lateral: "center", vertical: "top" },
  } as BimElement);
  const type = {
    ...base, id: id("UNIT-T"), kind: "part_type", name: "Synthetic unit",
    definition: { familyName: "Unit", typeName: "Synthetic", category: "mechanical_equipment", typeParams: [], typeValues: {}, instanceParams: [], connectors: [], geometry: [], symbol: [], tagFields: [], source: { kind: "builtin", libraryVersion: "test" } },
  } as BimElement;
  const run = [[0, 0], [opts.plateTo ?? 120, 0]] as const;
  const [plateFrom, plateEnd] = opts.reversed ? [run[1], run[0]] : run;
  const elements: BimElement[] = [
    { ...base, id: id("L"), kind: "level", name: "Level 1", elevationMm: 0 },
    ...studs.flatMap((s) => column(`S${s.x}`, s.x, 0, STUD_TOP - (s.short ?? 0), { ...(s.values ? { values: { ...wood, ...s.values } } : {}), ...(s.gone ? { phaseCreated: "phase-existing", phaseDemolished: "phase-new" } : opts.phased && !s.built ? { phaseCreated: "phase-existing" } : {}) } as Partial<BimElement>)),
    ...column("P", 36, 120, 96),
    beam("PL-1", plateFrom, plateEnd, STUD_TOP + 1.5, 3.5, 1.5), beam("PL-2", plateFrom, plateEnd, STUD_TOP + 3, 3.5, 1.5, { ...wood, ...opts.plate }),
    beam("R", [36, 0], [36, 120], STUD_TOP + 3 + 9.25, 1.5, 9.25),
    ...(opts.header ? [beam("HD", [24, 0], [48, 0], STUD_TOP, 3.5, 9.25)] : []),
    type,
    { ...base, id: id("UNIT"), kind: "part", typeId: type.id, levelId: id("L"), position: at(36, 30), offsetMm: 0, rotationDeg: 0, mark: "UNIT", values: { weight: 1000 }, host: { kind: "element", elementId: id("R"), stationMm: 30 * IN } } as BimElement,
  ];
  return { modelId: "plate-shares", revision: asRevision(1), elements: Object.fromEntries(elements.map((el) => [el.id, el])), connections: [], settings: DEFAULT_SETTINGS };
}

function read(model: ModelState) {
  const path = withPackSet(SET, () => structuralLoadPath(model));
  const rafter = path.beams.find((b) => b.id === "R");
  if (!rafter) throw new Error("The rafter is missing");
  const lb = (rows: readonly { readonly id: string; readonly load: { readonly equipment: Parameters<typeof to>[0] } | null }[], key: string) => Math.round(to(rows.find((r) => r.id === key)?.load?.equipment as never, "lbf") * 1000) / 1000;
  const unsupported = path.unsupportedBeamEnds.filter((u) => u.beamId === "R").map((u) => u.end);
  return { rafter, unsupported, problems: path.problems, stud: (x: number) => lb(path.columns, `S${x}`), footing: (x: number) => lb(path.footings, `F-S${x}`) };
}

describe("a rafter end on a plate between two studs", () => {
  it.each([
    ["halfway", 28, 44, 375, 375],
    ["nearer one of them", 32, 48, 562.5, 187.5],
    ["with studs 24 in. apart", 18, 42, 187.5, 562.5],
    ["both near enough to take all of it", 33, 39, 375, 375],
    ["both near enough, one of them nearer", 34, 39, 450, 300],
  ])("gives each stud its part of the 750 lb, and its footing the same: %s", (_, a, b, left, right) => {
    const { rafter, unsupported, stud, footing } = read(wall([{ x: a }, { x: b }]));
    expect([stud(a), stud(b)]).toEqual([left, right]);
    expect([footing(a), footing(b)]).toEqual([left, right]);
    expect(stud(a) + stud(b)).toBe(750);
    expect(unsupported).toEqual([]);
    expect(rafter.startColumnId).toBeNull();
    expect(rafter.startSupport).toMatchObject({ kind: "plate", id: "PL-2", columns: [{ id: `S${a}` }, { id: `S${b}` }] });
  });

  it("gives a stud right under the end all of it, and its neighbours none", () => {
    const { rafter, stud, footing } = read(wall([{ x: 20 }, { x: 36 }, { x: 52 }]));
    expect([footing(20), footing(36), footing(52)]).toEqual([0, 750, 0]);
    expect([stud(20), stud(36), stud(52)]).toEqual([0, 750, 0]);
    expect(rafter.startSupport).toEqual({ kind: "column", id: "S36" });
  });

  it.each([33, 39])("gives only the centred stud the reaction with a near neighbour at %i in", (x) => {
    const { rafter, unsupported, stud, footing } = read(wall([{ x: 36 }, { x }]));
    expect(unsupported).toEqual([]);
    expect(rafter.startSupport).toEqual({ kind: "column", id: "S36" });
    expect([stud(36), stud(x)]).toEqual([750, 0]);
    // At 3 in centres both 6 in pads touch each stud. Do not choose a pad on a tie.
    expect([footing(36), footing(x)]).toEqual([0, 0]);
  });

  // Stored positions are rounded, so "right under" is the stud's own body under the end's centre line, not an exact match.
  it.each([
    ["0.1 mm left", 36 - OFF, [33, 39]], ["0.1 mm right", 36 + OFF, [33, 39]],
    ["1/2 in. left", 35.5, [33, 39]], ["1/2 in. right", 36.5, [33, 39]],
  ] as const)("gives all of it to a stud that covers the end's centre line, %s of it, whichever way the plate runs", (_, under, beside) => {
    for (const reversed of [false, true]) {
      for (const others of [[beside[0]], [beside[1]], beside]) {
        const { rafter, unsupported, problems, stud } = read(wall([{ x: under }, ...others.map((x) => ({ x }))], { reversed }));
        expect(rafter.startSupport).toEqual({ kind: "column", id: `S${under}` });
        expect([stud(under), ...others.map(stud)]).toEqual([750, ...others.map(() => 0)]);
        expect(unsupported).toEqual([]);
        expect(problems.filter((p) => p.startsWith("R's start"))).toEqual([]);
      }
    }
  });

  it.each([["as drawn", 0], ["0.1 mm left", -OFF], ["0.1 mm right", OFF]])("shares between doubled studs that meet at the end's centre line: %s", (_, off) => {
    const [a, b] = [35.25 + off, 36.75 + off];
    const { rafter, stud } = read(wall([{ x: a }, { x: b }]));
    expect(rafter.startSupport).toMatchObject({ kind: "plate", columns: [{ id: `S${a}` }, { id: `S${b}` }] });
    expect(Math.abs(stud(a) - 375)).toBeLessThan(2.5);
    expect(stud(a) + stud(b)).toBeCloseTo(750, 2);
  });

  it.each([[36.8, 39], [35.2, 33]])("gives all of it to the only stud under the rafter's width, at %d in., not one beside it", (under, beside) => {
    const { rafter, stud } = read(wall([{ x: under }, { x: beside }]));
    expect(rafter.startSupport).toEqual({ kind: "column", id: `S${under}` });
    expect([stud(under), stud(beside)]).toEqual([750, 0]);
  });

  it.each([[28, true], [28, false], [36, true], [36, false]] as const)("does not choose between coincident studs at %i in (duplicate first: %s)", (x, first) => {
    const model = wall([{ x }, { x: 44 }]);
    const original = model.elements[`S${x}`];
    if (!original) throw new Error("Missing test stud");
    const duplicate = { ...original, id: id("second") };
    const elements = first ? { second: duplicate, ...model.elements } : { ...model.elements, second: duplicate };
    const { rafter, problems, unsupported } = read({ ...model, elements });
    expect(rafter.startSupport).toBeNull();
    expect(unsupported).toEqual(["start"]);
    expect(problems).toContainEqual(expect.stringMatching(/equally near studs/));
  });

  it("picks the nearest stud on each side of four at uneven spacing", () => {
    const { stud } = read(wall([{ x: 4 }, { x: 26 }, { x: 41 }, { x: 50 }]));
    expect([stud(4), stud(26), stud(41), stud(50)]).toEqual([0, 250, 500, 0]);
  });

  it.each([
    ["another separation group", { values: { "struct.separation_group": "B" } }],
    ["another phase", { gone: true }],
    ["1/4 in. short of the plate", { short: 0.25 }],
  ])("gives nothing to a stud in %s, and goes on to the next one", (_, change) => {
    const { stud } = read(wall([{ x: 28 }, { x: 44, ...change }, { x: 60 }], { plate: { "struct.separation_group": "A" } }));
    expect([stud(28), stud(44), stud(60)]).toEqual([562.5, 0, 187.5]);
  });

  it.each([
    ["one side has no stud", [{ x: 24 }], {}],
    ["the next stud is over 4 ft away", [{ x: 28 }, { x: 85 }], {}],
    ["the stud right under it is 1/4 in. short", [{ x: 24 }, { x: 36, short: 0.25 }, { x: 48 }], {}],
    ["a header carries the plate first", [{ x: 12 }, { x: 60 }], { header: true }],
    ["the stud on one side stands just past the plate's end", [{ x: 28 }, { x: 48 }], { plateTo: 47 }],
    ["one stud goes as the other is built", [{ x: 28, gone: true }, { x: 44, built: true }], { phased: true }],
    ["the two studs are in different groups", [{ x: 28, values: { "struct.separation_group": "A" } }, { x: 44, values: { "struct.separation_group": "B" } }], {}],
    ["the plate is steel", [{ x: 28 }, { x: 44 }], { plate: { "material.id": "steel" } }],
  ] as const)("shares nothing and says the end has no support when %s", (_, studs, opts) => {
    const { rafter, unsupported } = read(wall(studs, opts));
    expect(rafter.startSupport).toBeNull();
    expect(unsupported).toEqual(["start"]);
  });

  it.each([
    ["phases", [{ x: 28, gone: true }, { x: 44, gone: true }, { x: 30, built: true }, { x: 46, built: true }], { phased: true }],
    ["groups", [{ x: 28, values: { "struct.separation_group": "A" } }, { x: 44, values: { "struct.separation_group": "A" } }, { x: 26, values: { "struct.separation_group": "B" } }, { x: 46, values: { "struct.separation_group": "B" } }], {}],
  ] as const)("says why it shares nothing when different %s have different pairs", (_, studs, opts) => {
    const { rafter, problems } = read(wall(studs, opts));
    expect(rafter.startSupport).toBeNull();
    expect(problems).toContainEqual(expect.stringMatching(/^R's start rests on a plate between different studs in different phases or separation groups/));
  });

  it("shares with a pair that stands in one phase only, as a single column would take it", () => {
    const { stud } = read(wall([{ x: 28 }, { x: 44, built: true }], { phased: true }));
    expect([stud(28), stud(44)]).toEqual([375, 375]);
  });
});
