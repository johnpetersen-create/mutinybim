// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * A floor with no stated weight adds no dead load to the beams under it. The
 * load path names every such floor, not only a metal deck, and works no weight
 * out from the thickness.
 *
 * Hand check (fixture in two-bay-frame.ts), B2 with a 25 ft tributary width:
 *   beam alone, W16X26             26 plf
 *   with a stated 50 psf   26 + 50 × 25 = 1,276 plf
 */
import { asElementId, type ElementTypeElement, type ModelState, type ParamValue } from "@permitzip/bim-kernel/types";
import { METAL_DECK_CLASS, structuralLoadPath } from "../src";
import { twoBayFrame } from "./two-bay-frame";

const WEIGHT = "struct.deck_self_weight";
const FLOORS = ["arch.slab", "struct.floor_deck", "struct.roof_deck", METAL_DECK_CLASS];
const N_PER_M_PER_PLF = 4.4482216152605 / 0.3048;
const NAMED = "DECK-1 has no stated self-weight, so its own weight isn't counted";

/** The two-bay frame with its deck as another kind of floor. */
function floor(classId: string, values: Readonly<Record<string, ParamValue>> = {}, thickness = 137, type?: Readonly<Record<string, ParamValue>>): ModelState {
  const model = twoBayFrame();
  const deck = model.elements["DECK-1"];
  if (deck?.kind !== "slab") throw new Error("DECK-1 is not a slab");
  const typeId = asElementId("type-floor");
  const floorType: ElementTypeElement = { id: typeId, version: 1, authoredRev: {}, kind: "element_type", name: "Floor", classId, values: type ?? {}, forKinds: ["slab"] };
  return { ...model, elements: { ...model.elements, ...(type ? { [typeId]: floorType } : {}), "DECK-1": { ...deck, classId, thickness, values: { ...deck.values, ...values }, ...(type ? { typeId } : {}) } } };
}

function read(model: ModelState) {
  const path = structuralLoadPath(model);
  const beam = path.beams.find((b) => b.id === "B2");
  if (!beam) throw new Error("no B2");
  return { weight: path.problems.filter((p) => p.includes("self-weight")), plf: beam.uniformDead / N_PER_M_PER_PLF };
}

describe("a floor with no stated weight", () => {
  it.each(FLOORS)("is named once, whatever its thickness: %s", (classId) => {
    for (const thickness of [137, 263]) {
      const { weight, plf } = read(floor(classId, {}, thickness));
      expect(weight).toEqual([NAMED]);
      expect(plf).toBeCloseTo(26, 6);
    }
  });

  it.each(FLOORS)("stays quiet and loads the beam once its weight is stated: %s", (classId) => {
    const { weight, plf } = read(floor(classId, { [WEIGHT]: 50 }));
    expect(weight).toEqual([]);
    expect(plf).toBeCloseTo(1276, 6);
  });

  it("reads the weight a floor's type states, and a stated zero is an answer", () => {
    expect(read(floor("arch.slab", {}, 137, { [WEIGHT]: 50 }))).toEqual({ weight: [], plf: expect.closeTo(1276, 6) });
    expect(read(floor("arch.slab", {}, 137, {})).weight).toEqual([NAMED]);
    expect(read(floor("arch.slab", { [WEIGHT]: 0 }))).toEqual({ weight: [], plf: expect.closeTo(26, 6) });
  });

  it("names a weight it can't use: below zero, or text", () => {
    for (const bad of [-50, "50"]) expect(read(floor("arch.slab", { [WEIGHT]: bad }))).toEqual({ weight: [NAMED], plf: expect.closeTo(26, 6) });
  });
});
