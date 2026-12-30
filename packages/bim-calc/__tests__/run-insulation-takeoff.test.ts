/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/** #230: insulation on duct and pipe runs. Every area is worked by hand as girth times length. */
import { pipeDims, type BimElement } from "@permitzip/bim-kernel";
import { runInsulationTakeoff } from "../src";

const el = (e: Record<string, unknown>) => ({ version: 0, authoredRev: {}, ...e }) as unknown as BimElement;
const TRUNK = { shape: "rect", width: 600, height: 300 };
const system = (id: string, name: string, domain = "duct") => el({ id, kind: "mep_system", name, systemKind: "test", domain });
const seg = (id: string, systemId: string, size: unknown, lengthMm: number, insulation?: object, extra: Record<string, unknown> = {}) =>
  el({ id, kind: "run_segment", domain: "duct", systemId, levelId: "L1", start: { x: 0, y: 0, z: 3000 }, end: { x: lengthMm, y: 0, z: 3000 }, size, links: {}, branches: [], flow: 0, ...(insulation ? { insulation } : {}), ...extra });
const fit = (id: string, systemId: string, insulation?: object) =>
  el({ id, kind: "run_fitting", fittingType: "elbow", label: "Elbow", domain: "duct", systemId, levelId: "L1", position: { x: 0, y: 0, z: 0 }, ports: [], ...(insulation ? { insulation } : {}) });
const model = (...els: readonly BimElement[]): Record<string, BimElement> => Object.fromEntries([system("sa", "Supply"), system("ra", "Return"), ...els].map((e) => [e.id, e]));
const LINER = { kind: "liner", thicknessMm: 25 }, WRAP = { kind: "wrap", thicknessMm: 50, material: "blanket" };

describe("runInsulationTakeoff", () => {
  it("gives both faces of a liner and of a wrap", () => {
    const t = runInsulationTakeoff(model(seg("a", "sa", TRUNK, 10_000, LINER), seg("b", "sa", TRUNK, 10_000, WRAP), seg("c", "sa", { shape: "round", diameter: 250 }, 5000, WRAP)));
    // 600 x 300: 1.8 m round. A 25 mm liner leaves 550 x 250, 1.6 m. A 50 mm wrap makes 700 x 400, 2.2 m.
    expect(t.lines).toMatchObject([
      { kind: "liner", material: null, lengthM: 10, onMetalM2: 18, exposedM2: 16, withWaste: null, segmentIds: ["a"] },
      { kind: "wrap", material: "blanket", lengthM: 10, onMetalM2: 18, exposedM2: 22, segmentIds: ["b"] },
      { kind: "wrap", lengthM: 5, onMetalM2: 3.927, exposedM2: 5.498, segmentIds: ["c"] },
    ]);
  });

  it("takes a flat-oval duct by its flats and half circles, and a pipe at its outside diameter", () => {
    const pipe = { shape: "pipe", nominalMm: 25.4, material: "copper" };
    const t = runInsulationTakeoff(model(seg("o", "sa", { shape: "oval", width: 500, height: 200 }, 1000, { kind: "wrap", thicknessMm: 25 }), system("hw", "Hot water", "pipe"), seg("p", "hw", pipe, 20_000, { kind: "wrap", thicknessMm: 25 }, { domain: "pipe" })));
    const od = pipeDims(pipe as never).odMm;
    expect(od).toBeGreaterThan(25.4);
    const [hot, oval] = t.lines;
    expect(hot).toMatchObject({ system: "Hot water", domain: "pipe", lengthM: 20 });
    expect(hot?.onMetalM2).toBeCloseTo((Math.PI * od * 20) / 1000, 3);
    expect(hot?.exposedM2).toBeCloseTo((Math.PI * (od + 50) * 20) / 1000, 3);
    expect(oval?.onMetalM2).toBeCloseTo((2 * 300 + Math.PI * 200) / 1000, 3);
    expect(oval?.exposedM2).toBeCloseTo((2 * 300 + Math.PI * 250) / 1000, 3);
  });

  it("adds runs that match and keeps apart those that differ by system, thickness, material, R-value or size", () => {
    const t = runInsulationTakeoff(model(
      seg("a1", "sa", TRUNK, 4000, LINER), seg("a2", "sa", TRUNK, 6000, LINER), seg("r", "ra", TRUNK, 1000, LINER),
      seg("t", "sa", TRUNK, 1000, { ...LINER, thicknessMm: 50 }), seg("m", "sa", TRUNK, 1000, { ...LINER, material: "foam" }), seg("v", "sa", TRUNK, 1000, { ...LINER, rValue: 6 }), seg("s", "sa", { ...TRUNK, width: 500 }, 1000, LINER),
    ));
    expect(t.lines).toHaveLength(6);
    expect(t.lines.find((l) => l.segmentIds.includes("a1"))).toMatchObject({ lengthM: 10, onMetalM2: 18, segmentIds: ["a1", "a2"] });
    expect(t.lines[0]?.system).toBe("Return");
  });

  it("keeps distinct round sizes apart even when their printed inch labels match", () => {
    const t = runInsulationTakeoff(model(
      seg("a", "sa", { shape: "round", diameter: 250 }, 1000, WRAP),
      seg("b", "sa", { shape: "round", diameter: 251 }, 1000, WRAP),
      seg("c", "sa", { diameter: 250, shape: "round" }, 1000, WRAP),
    ));
    expect(t.lines).toHaveLength(2);
    expect(t.lines[0]?.size).toBe(t.lines[1]?.size);
    expect(t.lines[0]).toMatchObject({ segmentIds: ["a", "c"], runSize: { diameter: 250 }, lengthM: 2, onMetalM2: 1.571 });
    expect(t.lines[1]).toMatchObject({ segmentIds: ["b"], runSize: { diameter: 251 }, lengthM: 1, onMetalM2: 0.789 });
  });

  it("keeps spray-coated liners separate and defaults an unstated surface to faced", () => {
    const t = runInsulationTakeoff(model(
      seg("a", "sa", TRUNK, 1000, LINER),
      seg("b", "sa", TRUNK, 1000, { ...LINER, surface: "faced" }),
      seg("c", "sa", TRUNK, 1000, { ...LINER, surface: "spray_coated" }),
    ));
    expect(t.lines).toMatchObject([
      { surface: "faced", segmentIds: ["a", "b"] },
      { surface: "spray_coated", segmentIds: ["c"] },
    ]);
  });

  it("reports unreadable sizes and lengths instead of ordering a collapsed liner or returning NaN", () => {
    const t = runInsulationTakeoff(model(
      seg("bad", "sa", undefined, 1000, WRAP),
      seg("bare", "sa", TRUNK, NaN),
      seg("collapsed", "sa", { ...TRUNK, height: 40 }, 1000, LINER),
      seg("invalid", "sa", { ...TRUNK, height: -20 }, 1000, WRAP),
      seg("wrong", "sa", TRUNK, 1000, WRAP, { domain: "pipe" }),
    ));
    expect(t.lines).toEqual([]);
    expect(t.bare).toEqual([]);
    expect(t.notMeasured).toEqual(["bad", "bare", "collapsed", "invalid", "wrong"].map((elementId) => ({ elementId, reason: "no_size" })));
    const deleted = { ...system("sa", "Supply"), deleted: true };
    expect(() => runInsulationTakeoff(model(deleted), { systemIds: ["sa"] })).toThrow(/"sa" isn't a system/);
  });

  it("adds only the waste it is given, once", () => {
    const m = model(seg("a", "sa", TRUNK, 10_000, LINER));
    expect(runInsulationTakeoff(m, { wasteRatio: 0.1 }).lines[0]).toMatchObject({ onMetalM2: 18, withWaste: { lengthM: 11, onMetalM2: 19.8, exposedM2: 17.6 } });
    expect(runInsulationTakeoff(m, { wasteRatio: 0 }).lines[0]?.withWaste).toEqual({ lengthM: 10, onMetalM2: 18, exposedM2: 16 });
    for (const wasteRatio of [-0.1, NaN, 11]) expect(() => runInsulationTakeoff(m, { wasteRatio })).toThrow(/Waste must be 0 to 1000 %/);
  });

  it("lists what it leaves out: bare runs, insulated fittings and runs being taken out", () => {
    const t = runInsulationTakeoff(model(
      seg("bare", "sa", TRUNK, 3000), seg("gone", "sa", TRUNK, 3000, LINER, { phaseDemolished: "phase-new" }), seg("gone-bare", "sa", TRUNK, 3000, undefined, { phaseDemolished: "phase-new" }),
      fit("e1", "sa", LINER), fit("e2", "sa", LINER), fit("e3", "sa"),
      seg("tray", "sa", TRUNK, 3000, undefined, { domain: "profile" }),
    ));
    expect(t).toEqual({
      lines: [], bare: [{ systemId: "sa", system: "Supply", domain: "duct", lengthM: 3, segmentIds: ["bare"] }],
      fittingsNotMeasured: [{ systemId: "sa", system: "Supply", fittingType: "elbow", count: 2, ids: ["e1", "e2"] }],
      notMeasured: [{ elementId: "gone", reason: "demolished" }],
    });
  });

  it("takes only the systems named, and follows an edit", () => {
    const m = model(seg("a", "sa", TRUNK, 10_000, LINER), seg("r", "ra", TRUNK, 1000, LINER));
    expect(runInsulationTakeoff(m, { systemIds: ["ra"] }).lines.map((l) => l.systemId)).toEqual(["ra"]);
    expect(() => runInsulationTakeoff(m, { systemIds: ["a"] })).toThrow(/"a" isn't a system/);
    expect(runInsulationTakeoff({ ...m, a: seg("a", "sa", TRUNK, 5000, LINER) }, { systemIds: ["sa"] }).lines[0]).toMatchObject({ lengthM: 5, onMetalM2: 9 });
  });
});
