/**
 * @jest-environment node
 *
 * #286 in the checks: a sleeve centred on a wall's top is a hole for the pipe through it, not a misplaced opening. It
 * still says the wall's top edge is cut. Holes that share a name may overlap; two that don't are still an error.
 */
import { withUpgradePolicy, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { config, engineFor } from "./fixtures";

type Raw = { readonly type: string } & Readonly<Record<string, unknown>>;
const HIGH = 2800;
const wall: Raw = { type: "create_element", elementId: "w", kind: "wall", levelId: "L1", placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } }, size: { thicknessMm: 200, heightMm: HIGH } };
const hole = (elementId: string, s: number, widthMm: number, sill: number, values: object = {}): Raw => ({
  type: "create_hosted", elementId, kind: "opening", openingType: "opening", hostId: "w", s, side: 1, mark: elementId.toUpperCase(), size: { widthMm, heightMm: widthMm }, values: { "opening.sill_mm": sill, ...values },
});
const sleeve = (s: number, diameter = 200) => hole("s", s, diameter, HIGH - diameter / 2, { "opening.shape": "round", "opening.past_top": true });
/** Across the wall at x = 3000, its centre level with the wall's top. */
const pipe: Raw = {
  type: "route_run", idPrefix: "p", levelId: "L1", domain: "pipe", size: { shape: "pipe", nominalMm: 101.6, material: "copper" }, elevationMm: HIGH,
  system: { id: "cw", kind: "domestic_cold_water", name: "Cold water" }, points: [{ x: 3000, y: -1000 }, { x: 3000, y: 1000 }],
};
const model = (...commands: Raw[]): ModelState => withUpgradePolicy(() => true, () => { const m = twoLevels("wall-head-286"); for (const c of [wall, ...commands]) m.ok(c); return m.head; });
const found = (m: ModelState) => engineFor(m).check({ config: config(), onlyRules: ["clash-hard", "penetration", "envelope-opening-geometry", "envelope-opening-past-top"] }).map((f) => ({ rule: f.rule, severity: f.severity, message: f.message, elementIds: f.elementIds }));

describe("a pipe along a wall's top line", () => {
  it("clashes with the wall without a sleeve", () => {
    expect(found(model(pipe))).toMatchObject([{ rule: "clash-hard" }]);
  });

  it("goes through a sleeve centred there, and the cut top edge is a warning", () => {
    const out = found(model(sleeve(3000), pipe));
    expect(out.filter((f) => f.rule === "clash-hard")).toEqual([]);
    expect(out.filter((f) => f.rule === "envelope-opening-geometry")).toEqual([]);
    expect(out.filter((f) => f.rule === "envelope-opening-past-top")).toMatchObject([{ severity: "warning", elementIds: ["s", "w"], message: expect.stringMatching(/runs .* past the top of .*, so the wall's top edge is cut through there/) }]);
    expect(out.filter((f) => f.rule === "penetration")).toHaveLength(1);
  });

  it("does not warn when an allowed sleeve stays entirely below the wall head", () => {
    const below = hole("s", 3000, 200, HIGH - 300, { "opening.shape": "round", "opening.past_top": true });
    expect(found(model(below))).toEqual([]);
  });

  it("still clashes when the sleeve is too small or off to one side", () => {
    expect(found(model(sleeve(3000, 90), pipe)).filter((f) => f.rule === "clash-hard")).toHaveLength(1);
    expect(found(model(sleeve(3080), pipe)).filter((f) => f.rule === "clash-hard")).toHaveLength(1);
  });
});

describe("what a merge or an import left", () => {
  const edited = (m: ModelState, id: string, values: Record<string, unknown>): ModelState => {
    const el = m.elements[id] as BimElement & { values?: Record<string, unknown> };
    return { ...m, elements: { ...m.elements, [id]: { ...el, values: { ...el.values, ...values } } as BimElement } };
  };
  const errors = (m: ModelState) => found(m).filter((f) => f.rule === "envelope-opening-geometry" && f.severity === "error").map((f) => f.message);

  it("an opening above the top that never asked for it, or that cuts nothing, is still an error", () => {
    expect(errors(edited(model(sleeve(3000)), "s", { "opening.past_top": undefined }))).toEqual([expect.stringMatching(/extends above .* top/)]);
    expect(errors(edited(model(sleeve(3000)), "s", { "opening.sill_mm": HIGH + 100 }))).toEqual([expect.stringMatching(/extends above .* top/)]);
  });

  it("two openings that overlap are an error unless they share a name", () => {
    const m = model(hole("a", 2000, 400, 1000, { "opening.combine": "louver" }), hole("b", 2300, 400, 1000, { "opening.combine": "louver" }));
    expect(errors(m)).toEqual([]);
    expect(errors(edited(m, "b", { "opening.combine": "other" }))[0]).toMatch(/overlap on/);
  });
});
