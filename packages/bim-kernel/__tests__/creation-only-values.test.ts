/**
 * @jest-environment node
 *
 * Idea #255 from Mike's idea bank: no value is stored that the element never
 * uses. A value a kind reads only when a record is made (a roof's form and
 * slope, a stair's top level, a railing's base offset) was accepted by
 * `set_element_values` and saved, while the record kept its shape: the model
 * said two things. Those keys are now refused, naming the edit that works.
 * Values a record reads every time it is drawn (a stair's risers) still apply.
 */
import { asRoof, asStair, stairGeometry, CREATION_ONLY_VALUES } from "@permitzip/bim-pack-architecture";
import { element, twoLevels } from "./a13a-fixtures";

const RECT = [
  { x: 0, y: 0 },
  { x: 10_000, y: 0 },
  { x: 10_000, y: 8000 },
  { x: 0, y: 8000 },
];

function withRoofStairRailing() {
  const m = twoLevels();
  m.ok({ type: "create_element", elementId: "r", kind: "architecture.roof", levelId: "L2", size: { thicknessMm: 300 }, values: { "architecture.roof_form": "shed", "architecture.slope_rise": 0.25 }, placement: { kind: "area", outline: RECT } });
  m.ok({ type: "create_element", elementId: "s", kind: "architecture.stair", levelId: "L1", size: { widthMm: 1200 }, placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 6160, y: 0 } } });
  m.ok({ type: "create_element", elementId: "g", kind: "architecture.railing", levelId: "L1", placement: { kind: "line", start: { x: 0, y: 2000 }, end: { x: 4000, y: 2000 } } });
  return m;
}

describe("set_element_values refuses a value a kind reads only when it is made", () => {
  it("names each kind's creation-only keys", () => {
    expect(CREATION_ONLY_VALUES["architecture.stair"]).toEqual(["architecture.top_level"]);
    expect(CREATION_ONLY_VALUES["architecture.roof"]).toContain("architecture.roof_form");
    expect(CREATION_ONLY_VALUES["architecture.railing"]).toEqual(["architecture.base_offset_mm"]);
  });

  it("a roof's form and slope: refused, saying to make it again; the roof is unchanged", () => {
    const m = withRoofStairRailing();
    expect(m.refused({ type: "set_element_values", elementIds: ["r"], values: { "architecture.roof_form": "gable" } })).toBe(
      "architecture.roof_form is read only when a roof is made, so setting it now would store a value the roof never uses. To change it, delete the roof and make it again with architecture.roof_form set",
    );
    expect(m.refused({ type: "set_element_values", elementIds: ["r"], values: { "architecture.slope_rise": 0.5 } })).toMatch(/^architecture\.slope_rise is read only when a roof is made/);
    expect(asRoof(element(m.head, "r"))).toMatchObject({ form: "shed", slope: { rise: 0.25 } });
  });

  it("a stair's top level and a railing's base offset: refused", () => {
    const m = withRoofStairRailing();
    expect(m.refused({ type: "set_element_values", elementIds: ["s"], values: { "architecture.top_level": "L1" } })).toMatch(/^architecture\.top_level is read only when a stair is made/);
    expect(m.refused({ type: "set_element_values", elementIds: ["g"], values: { "architecture.base_offset_mm": 300 } })).toMatch(/^architecture\.base_offset_mm is read only when a railing is made/);
  });

  it("lets through what changes nothing, and values the record reads every time", () => {
    const m = withRoofStairRailing();
    // The value it already has, and clearing one: nothing the roof draws changes either way.
    m.ok({ type: "set_element_values", elementIds: ["r"], values: { "architecture.roof_form": "shed" } });
    m.ok({ type: "set_element_values", elementIds: ["r"], values: { "architecture.slope_rise": null } });
    // Other values on the roof are stored as before.
    m.ok({ type: "set_element_values", elementIds: ["r"], values: { "architecture.r_value": 5 } });
    // A stair's risers are read each time it is drawn: the edit applies.
    m.ok({ type: "set_element_values", elementIds: ["s"], values: { "architecture.risers": 28 } });
    const stair = asStair(element(m.head, "s"));
    expect(stair && stairGeometry(stair, m.head.elements)?.risers).toBe(28);
  });
});
