/**
 * @jest-environment node
 *
 * Showcase A-1113: three windows and a glazed door whose glass has a material of its own, held to what the sheet's note says.
 */
import { activeClassRegistry, classSolidsOf, validateModel, type ModelState } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "../src";
import { createShowcaseDemoModel } from "../src/seed";
import { BRONZE_GLASS, WINDOW_GLASS_IDS, WINDOW_GLASS_SHEET } from "../src/seed/showcase-storefront";

describe("Showcase A-1113: glass materials", () => {
  let m: ModelState;
  beforeAll(() => {
    installFirstPartyAddOns();
    m = createShowcaseDemoModel();
  });
  const finishes = (id: string, glass: boolean) => {
    const parts = classSolidsOf(m.elements[id]!, { elements: m.elements, floorMm: 0 }, activeClassRegistry()) ?? [];
    return [...new Set(parts.filter((p) => (p.look === "glazing") === glass).map((p) => p.materialId))];
  };

  it.each([
    ["usual", undefined],
    ["clear", "architecture.clear_glazing"],
    ["bronze", BRONZE_GLASS],
    ["door", "architecture.clear_glazing"],
  ] as const)("%s shows the glass its note names, and its frame names none", (key, material) => {
    expect(finishes(WINDOW_GLASS_IDS[key], true)).toEqual([material]);
    expect(finishes(WINDOW_GLASS_IDS[key], false)).toEqual([undefined]);
  });

  it("the clear window's glass is its type's, not its own", () => {
    expect(m.elements[WINDOW_GLASS_IDS.clear]).toMatchObject({ typeId: WINDOW_GLASS_IDS.type });
    expect(JSON.stringify(m.elements[WINDOW_GLASS_IDS.clear])).not.toContain("material.glazing_id");
  });

  it("the sheet is there and the model check finds nothing on them", () => {
    expect(m.elements[WINDOW_GLASS_SHEET]).toMatchObject({ kind: "sheet", number: "A-1113" });
    const ids = new Set<string>(Object.values(WINDOW_GLASS_IDS));
    expect(validateModel(m).filter((i) => i.elementIds?.some((id) => ids.has(id)))).toEqual([]);
  });
});
