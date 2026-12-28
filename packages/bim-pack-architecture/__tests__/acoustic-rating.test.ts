/**
 * @jest-environment node
 *
 * Sound class is a rating kind beside fire resistance and smoke barrier
 * (idea #213): `ratingOf(..., "acoustic")` reads `architecture.acoustic_rating`
 * from the element, then its type, as the number of its STC. Text that is not
 * one STC number (NR, No STC, a range) is not a rating.
 *
 * Fails before the change: no "acoustic" rating kind was registered, so
 * `ratingOf` returned null for every wall and door.
 */
import { activePackSet } from "@permitzip/bim-kernel/packs";
import { formatRating, ratingKindRow, ratingOf, RATING_KIND_POINT } from "@permitzip/bim-kernel/rated-routes";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { stcClass } from "../src";

beforeAll(() => installFirstPartyAddOns());

describe("acoustic rating kind", () => {
  it("reads STC from a wall's type and from a door's own value, and leaves an unrated one null", () => {
    const m = twoLevels();
    m.ok({ type: "create_element_type", typeId: "stc50", name: "Partition STC 50", forKinds: ["wall"], values: { "architecture.acoustic_rating": "STC 50", "arch.fire_resistance": 1 } });
    m.ok({ type: "create_element", elementId: "w", kind: "wall", levelId: "L1", typeId: "stc50", placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } } });
    m.ok({ type: "create_hosted", elementId: "d", kind: "opening", openingType: "door", hostId: "w", s: 1500, side: 1, size: { widthMm: 900 }, values: { "architecture.acoustic_rating": "stc 46" } });
    m.ok({ type: "create_hosted", elementId: "d2", kind: "opening", openingType: "door", hostId: "w", s: 4000, side: 1, size: { widthMm: 900 }, values: { "architecture.acoustic_rating": "No STC" } });
    const els = m.head.elements;
    const row = ratingKindRow("acoustic");
    expect(row).toMatchObject({ label: "Sound transmission class", unit: "STC", parameterKeys: ["architecture.acoustic_rating"] });
    expect(ratingOf(els, els["w"]!, "acoustic")).toBe(50);
    expect(ratingOf(els, els["d"]!, "acoustic")).toBe(46);
    expect(ratingOf(els, els["d2"]!, "acoustic")).toBeNull();
    expect(formatRating(row!, 46)).toBe("STC 46");
    // The fire rating on the same type still reads as before.
    expect(ratingOf(els, els["w"]!, "fire_resistance")).toBe(1);
  });

  it("takes one STC number and nothing else", () => {
    expect([stcClass("STC 50"), stcClass("STC-45"), stcClass("45"), stcClass(52), stcClass(" stc40 ")]).toEqual([50, 45, 45, 52, 40]);
    expect([stcClass("NR"), stcClass("No STC; NR"), stcClass("STC 45-50"), stcClass(""), stcClass(0), stcClass(true)]).toEqual([null, null, null, null, null, null]);
  });

  it("is registered beside fire and smoke", () => {
    expect(activePackSet().items(RATING_KIND_POINT).map((r) => r.id)).toEqual(expect.arrayContaining(["fire_resistance", "smoke_barrier", "acoustic"]));
  });
});
