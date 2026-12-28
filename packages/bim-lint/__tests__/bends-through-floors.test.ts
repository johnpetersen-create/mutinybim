// SPDX-License-Identifier: Apache-2.0
// A bend that turns up through a slab on grade and its stone base is part of the riser on it: listed for a sleeve, no
// clash, as the straight pipe above it is. One whose level pipe lies in the slab is a clash.
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { DEFAULT_LINT_CONFIG, LintEngine } from "../src";

const FT = 304.8;
const IN = 25.4;

/** A 4 in. slab over 4 in. of stone, and what the tests put through them. `hole`: an opening in the slab, inches across. */
function floor(hole?: number) {
  const m = twoLevels("bends-through-floors");
  const square = (half: number) => [{ x: -half, y: -half }, { x: half, y: -half }, { x: half, y: half }, { x: -half, y: half }];
  for (const [elementId, top] of [["slab", 0], ["stone", -4]] as const) {
    m.ok({ type: "create_element", kind: "slab", elementId, levelId: "L1", placement: { kind: "area", outline: square(10 * FT), ...(hole && elementId === "slab" ? { holes: [square((hole / 2) * IN)] } : {}) }, baseOffsetMm: top * IN, size: { thicknessMm: 4 * IN } });
  }
  /** A 3 in. drain that drops through the floor and turns level `centreIn` from its top. */
  const drain = (points: readonly (readonly [x: number, zIn: number])[], inches = 3) =>
    m.ok({ type: "route_run", idPrefix: "d", levelId: "L1", domain: "pipe", size: { shape: "pipe", nominalMm: inches * IN, material: "pvc" }, elevationMm: (points[0]?.[1] ?? 0) * IN, system: { id: "san", kind: "sanitary", name: "Sanitary" }, points: points.map(([x, z]) => ({ x: x * FT, y: 0, elevationMm: z * IN })) });
  const found = () => {
    const engine = new LintEngine();
    engine.build(m.head);
    return engine.check({ config: DEFAULT_LINT_CONFIG, onlyRules: ["clash-hard", "clash-soft", "penetration"] })
      .filter((f) => f.elementIds.some((id) => id === "slab" || id === "stone"))
      .map((f) => `${f.rule} ${[...f.elementIds].sort().join(" ")}`).sort();
  };
  return { m, drain, found };
}
const closetBend = (centreIn: number) => [[0, 12], [0, centreIn], [-3, centreIn]] as const;

describe("a bend that turns up through a floor", () => {
  it("is listed once for each layer it passes, and clashes with neither", () => {
    const w = floor();
    w.drain(closetBend(-12));
    // The bend is in both layers. The riser above it reaches the slab alone, and speaks for it.
    expect(w.found()).toEqual(["penetration d-f1 stone", "penetration d-s1 slab"]);
  });

  it("lists neither the riser nor its bend against floors removed before the new work", () => {
    const w = floor();
    w.m.ok({ type: "set_element_phases", ids: ["slab", "stone"], phaseCreated: "phase-existing", phaseDemolished: "phase-new" });
    w.drain(closetBend(-12));
    expect(w.found()).toEqual([]);
  });

  it("lists the bend when its connecting riser was removed before the new floor", () => {
    const w = floor();
    w.drain(closetBend(-12));
    w.m.ok({ type: "set_element_phases", ids: ["d-s1"], phaseCreated: "phase-existing", phaseDemolished: "phase-new" });
    expect(w.found()).toEqual(["penetration d-f1 slab", "penetration d-f1 stone"]);
  });

  it("is listed itself where no riser passes the layer", () => {
    const w = floor();
    w.drain(closetBend(-11));
    expect(w.found().filter((f) => f.startsWith("clash-hard"))).toEqual([]);
    expect(w.found()).toContain("penetration d-f1 stone");
  });

  it("is still a clash in the layer its level pipe lies in", () => {
    const w = floor();
    w.drain(closetBend(-6));
    expect(w.found().filter((f) => f.startsWith("clash-hard"))).toEqual(["clash-hard d-f1 stone", "clash-hard d-s2 stone"]);
  });

  it("is still a clash when it turns level inside the slab, or never turns up", () => {
    const inSlab = floor();
    inSlab.drain(closetBend(-2));
    expect(inSlab.found()).toEqual(expect.arrayContaining(["clash-hard d-f1 slab", "clash-hard d-s2 slab"]));
    const flat = floor();
    flat.m.ok({ type: "route_run", idPrefix: "d", levelId: "L1", domain: "pipe", size: { shape: "pipe", nominalMm: 1 * IN, material: "copper" }, elevationMm: -2 * IN, system: { id: "dcw", kind: "domestic_cold_water" }, points: [{ x: 0, y: 0 }, { x: 3 * FT, y: 0 }, { x: 3 * FT, y: 3 * FT }] });
    expect(flat.found()).toEqual(expect.arrayContaining(["clash-hard d-f1 slab", "clash-hard d-s1 slab", "clash-hard d-s2 slab"]));
  });

  it("is still a clash with the edge of an opening it doesn't fit", () => {
    const tight = floor(3);
    tight.drain(closetBend(-12));
    expect(tight.found()).toEqual(expect.arrayContaining(["clash-hard d-s1 slab"]));
    const clear = floor(24);
    clear.drain(closetBend(-12));
    expect(clear.found()).toEqual(["penetration d-f1 stone"]);
  });
});
