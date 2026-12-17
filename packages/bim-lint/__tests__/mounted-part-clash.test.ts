/**
 * @jest-environment node
 *
 * Clash reads a mounted part where its mount puts it. A diffuser is drawn
 * face down with its body above the insertion point; turned over, the body
 * hangs below it, and on its side it stands up beside it. Fails before the
 * fix: the clash box and pieces were taken from the part as drawn, so a duct
 * through a turned-over part was missed and a duct through the empty space
 * where it would have been as drawn was reported. And a prism stood on its
 * side is still a prism, not its box.
 */
import type { PartTypeDefinition } from "@permitzip/bim-kernel";
import { DIFFUSER, FT, IN, Model, rulesFired, SUPPLY } from "./fixtures";

const small = { shape: "rect", width: 6 * IN, height: 4 * IN } as const;

/** The diffuser at (20 ft, 20 ft), 5 ft up, with a duct running east-west through its place at `ductFt` above the level. */
function withDiffuser(mount: "turned_over" | "on_side" | undefined, ductFt: number): string[] {
  if (!DIFFUSER) throw new Error("starter library is missing the diffuser");
  const m = new Model();
  m.ok({ type: "place_part", partId: "d-1", typeId: DIFFUSER.id, partType: DIFFUSER.definition, levelId: "lvl-1", position: { x: 20 * FT, y: 20 * FT }, offsetMm: 5 * FT, mark: "D-1", ...(mount ? { mount } : {}) });
  m.duct("sa", SUPPLY, [[17, 20], [23, 20]], ductFt, small, "lvl-1");
  return (rulesFired(m.head, []).get("clash-hard") ?? []).filter((message) => /D-1/.test(message));
}

/** As drawn the body is the 150 mm above the insertion point; a 4 in. duct centred 3 in. either side sits wholly above or below it. */
const ABOVE = 5 + 3 / 12;
const BELOW = 5 - 3 / 12;
/** Above the body as drawn, inside the 24 in. face stood on its side. */
const HIGH = 5 + 9 / 12;

describe("mounted-part-clash", () => {
  it("as drawn, the body is above the insertion point", () => {
    expect(withDiffuser(undefined, ABOVE).length).toBeGreaterThan(0);
    expect(withDiffuser(undefined, BELOW)).toEqual([]);
    expect(withDiffuser(undefined, HIGH)).toEqual([]);
  });

  it("turned over, the body is below it", () => {
    expect(withDiffuser("turned_over", BELOW).length).toBeGreaterThan(0);
    expect(withDiffuser("turned_over", ABOVE)).toEqual([]);
  });

  it("on its side, the face stands up", () => {
    expect(withDiffuser("on_side", HIGH).length).toBeGreaterThan(0);
  });

  it("on its side, a prism stays a prism: nothing clashes in the empty half of its box", () => {
    if (!DIFFUSER) throw new Error("starter library is missing the diffuser");
    // A right-angled wedge 1000 mm a side, 100 mm thick. On its side, (x, y, z) -> (-z, y, x): it stands in x from -100 to 0,
    // and fills y + z <= 1000 there. A 2 in. duct along x at y = z = 900 is inside its box and well outside the wedge.
    const wedge: PartTypeDefinition = { ...DIFFUSER.definition, typeName: "Wedge", model: undefined, geometry: [{ kind: "extrusion", profile: [[0, 0], [1000, 0], [0, 1000]], z: 0, height: 100 }] };
    const at = (yzMm: number): string[] => {
      const m = new Model();
      m.ok({ type: "place_part", partId: "w-1", typeId: "wedge", partType: wedge, levelId: "lvl-1", position: { x: 20 * FT, y: 20 * FT }, mount: "on_side", mark: "W-1" });
      m.duct("sa", SUPPLY, [[19, 20 + yzMm / FT], [21, 20 + yzMm / FT]], yzMm / FT, { shape: "rect", width: 2 * IN, height: 2 * IN }, "lvl-1");
      return (rulesFired(m.head, []).get("clash-hard") ?? []).filter((message) => /W-1/.test(message));
    };
    expect(at(900)).toEqual([]);
    expect(at(200).length).toBeGreaterThan(0);
  });

  it("a concave profile: a duct into solid material clashes wherever it crosses, seam included; upright the notch is open, on its side it is filled (accepted)", () => {
    if (!DIFFUSER) throw new Error("starter library is missing the diffuser");
    // An L 1000 mm a side with 200 mm legs, 100 mm thick. Split into convex pieces, it has a seam inside solid material at
    // y = 200, and a 20 mm duct on that seam read as two 10 mm overlaps, under the 1/2 in. tolerance: a hard clash hidden.
    const ell: PartTypeDefinition = { ...DIFFUSER.definition, typeName: "Ell", model: undefined, geometry: [{ kind: "extrusion", profile: [[0, 0], [1000, 0], [1000, 200], [200, 200], [200, 1000], [0, 1000]], z: 0, height: 100 }] };
    const duct = { shape: "rect", width: 20, height: 20 } as const;
    const clashes = (mount: "on_side" | undefined, from: readonly [number, number], to: readonly [number, number], zMm: number): string[] => {
      const m = new Model();
      m.ok({ type: "place_part", partId: "l-1", typeId: "ell", partType: ell, levelId: "lvl-1", position: { x: 20 * FT, y: 20 * FT }, offsetMm: 0, mark: "L-1", ...(mount ? { mount } : {}) });
      m.duct("sa", SUPPLY, [[20 + from[0] / FT, 20 + from[1] / FT], [20 + to[0] / FT, 20 + to[1] / FT]], zMm / FT, duct, "lvl-1");
      return (rulesFired(m.head, []).get("clash-hard") ?? []).filter((message) => /L-1/.test(message));
    };
    for (const y of [180, 200, 220]) {
      // Upright, the L lies flat 0 to 100 mm up: a duct 50 mm up runs in along x and stops 150 mm into its left leg.
      expect(clashes(undefined, [-300, y], [150, y], 50).length).toBeGreaterThan(0);
      // On its side it stands in x from -100 to 0, the left leg z from 0 to 200: a duct along x crosses it at z = 100.
      expect(clashes("on_side", [-300, y], [300, y], 100).length).toBeGreaterThan(0);
    }
    // Upright, the L is split into convex pieces (as a slab's footprint is), so a duct wholly in the notch is clear.
    expect(clashes(undefined, [300, 400], [900, 400], 50)).toEqual([]);
    // Accepted false positive (design): on its side the hull fills the notch, so a duct wholly in it reads as a clash. A
    // hidden hard clash in solid material is worse than a reported one in an empty notch.
    expect(clashes("on_side", [-300, 400], [300, 400], 400).length).toBeGreaterThan(0);
  });
});
