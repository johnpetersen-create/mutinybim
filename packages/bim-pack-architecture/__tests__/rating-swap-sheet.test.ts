/**
 * @jest-environment node
 *
 * `architecture.rating_swap` (#2324): the live block a sheet places on one
 * element. It prints every rating now and with a proposed type, the host's
 * ratings and the losses, and names what it read so an edit to any of them
 * redraws it. Bad input is refused in words, never printed as "not rated".
 */
import { asElementId, type BimElement } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { ratingSwapSheetSpec, RATING_SWAP_SHEET_ID, RATING_SWAP_SHEET } from "../src";

beforeAll(() => installFirstPartyAddOns());

function fixture() {
  const m = twoLevels("rating-swap-sheet");
  m.ok({ type: "create_element_type", typeId: "wt", name: "Partition 1 h STC 50", forKinds: ["wall"], values: { "arch.fire_resistance": 1, "architecture.acoustic_rating": "STC 50" } });
  m.ok({ type: "create_element_type", typeId: "dt-46", name: "HM 45 min STC 46", forKinds: ["opening"], values: { "arch.fire_rating": "45 min", "architecture.acoustic_rating": "STC 46" } });
  m.ok({ type: "create_element_type", typeId: "dt-45", name: "HM 45 min", forKinds: ["opening"], values: { "arch.fire_rating": "45 min" } });
  m.ok({ type: "create_element", elementId: "w", kind: "wall", levelId: "L1", typeId: "wt", placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } } });
  m.ok({ type: "create_hosted", elementId: "d", kind: "opening", openingType: "door", hostId: "w", s: 1500, side: 1, size: { widthMm: 900 }, typeId: "dt-46", mark: "D1" });
  return m.head;
}

describe("rating swap block", () => {
  it("prints now, with the proposed type, the host and the losses, and names everything it read", () => {
    const model = fixture();
    const spec = ratingSwapSheetSpec(model, { subjectId: asElementId("d"), options: { typeId: "dt-45" } });
    if ("refused" in spec) throw new Error(spec.refused);
    expect(spec.template).toBe(RATING_SWAP_SHEET_ID);
    expect(spec.title).toBe('D1 swapped to "HM 45 min": 1 rating lost or lowered');
    const rows = Object.fromEntries((spec.sections ?? []).map((s) => [s.title, s.rows]));
    expect(rows["Ratings now and with the proposed type"]).toEqual(expect.arrayContaining([["Fire resistance", "45-minute", "45-minute", "kept"], ["Sound transmission class", "STC 46", "not rated", "LOST"]]));
    expect(rows["Host wall w"]).toEqual(expect.arrayContaining([["Fire resistance", "1-hour"], ["Sound transmission class", "STC 50"]]));
    expect(rows["What the swap loses"]).toEqual([["1", 'Sound transmission class: STC 46 now, none with "HM 45 min".']]);
    expect([...(spec.reads ?? [])].sort()).toEqual(["d", "dt-45", "dt-46", "w", "wt"]);
  });

  it("binds a selected door and compares an existing type without enumerating the model", () => {
    expect(RATING_SWAP_SHEET.subjectKinds).toEqual(expect.arrayContaining(["opening", "wall"]));
    const model = fixture();
    const elements = new Proxy(model.elements, { ownKeys() { throw new Error("full traversal"); } });
    const result = ratingSwapSheetSpec({ ...model, elements }, { subjectId: asElementId("d"), options: { typeId: "dt-45" } });
    expect(result).not.toHaveProperty("refused");
  });

  it("without a typeId lists the ratings now only", () => {
    const spec = ratingSwapSheetSpec(fixture(), { subjectId: asElementId("w") });
    if ("refused" in spec) throw new Error(spec.refused);
    expect(spec.title).toBe("w: every rating");
    expect(spec.sections?.map((s) => s.title)).toEqual(["Ratings now"]);
  });

  it("refuses bad input in words", () => {
    const model = fixture();
    const refusal = (request: Parameters<typeof ratingSwapSheetSpec>[1], m = model) => {
      const out = ratingSwapSheetSpec(m, request);
      return "refused" in out ? out.refused : "";
    };
    expect(refusal({ options: { typeId: "dt-45" } })).toMatch(/Place the rating swap block on an element/);
    expect(refusal({ subjectId: asElementId("gone"), options: {} })).toMatch(/gone is not in the model/);
    expect(refusal({ subjectId: asElementId("d"), options: { typeID: "dt-45" } })).toMatch(/typeID is not an option/);
    expect(refusal({ subjectId: asElementId("d"), options: { typeId: "" } })).toMatch(/typeId is the id of the type/);
    expect(refusal({ subjectId: asElementId("d"), options: { typeId: "nope" } })).toMatch(/No element type nope/);
    expect(refusal({ subjectId: asElementId("d"), options: { typeId: "wt" } })).toMatch(/Partition 1 h STC 50 is a type for walls; D1 is a opening/);
    expect(refusal({ subjectId: asElementId("d"), options: { typeId: "architecture.type.window_fixed_3040" } })).toMatch(/for a window.*is a door/);
    // A type the element names but the model lacks is refused, not read as unrated.
    const withoutType = { ...model, elements: Object.fromEntries(Object.entries(model.elements).filter(([id]) => id !== "dt-46")) as Record<string, BimElement> };
    expect(refusal({ subjectId: asElementId("d"), options: { typeId: "dt-45" } }, withoutType)).toMatch(/D1's type dt-46 is not in the model/);
  });
});
