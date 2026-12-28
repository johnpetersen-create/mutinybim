/**
 * @jest-environment node
 *
 * Showcase S-625: two buildings framed as the whole-house setup proposes, the house's roof load carried to its footings.
 */
import { sheetProof, playCopy } from "@permitzip/bim-kernel";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { gravityTransferOf, isWallFraming, proposeHouseFraming, readFramingSettings, roofFramingOf } from "@permitzip/bim-pack-structural";
import { GUEST_STUDY, guestStudy } from "../testing/showcase";
import { HOUSE_SETUP_LOADS_GROUP, HOUSE_SETUP_IDS as ids, HOUSE_SETUP_SHEET } from "../src/seed/showcase-house-setup";

const model = guestStudy("showcase-s625", HOUSE_SETUP_LOADS_GROUP);
const roles = (id: string) => { const r = withModelStatePacks(model, () => roofFramingOf(model.elements, model.elements[id]!, "imperial")!); return { complete: r.complete, roles: new Set(r.members.map((m) => m.role as string)) }; };

describe("Showcase S-625: house framing setup", () => {
  it("frames the crossing gables with valley rafters, and the garage with ties and a built-over gable", () => {
    const house = roles(ids.house);
    expect(house.complete).toBe(true);
    expect([...house.roles]).toEqual(expect.arrayContaining(["valley_rafter", "jack_rafter", "ridge_beam", "post"]));
    const garage = roles(ids.garage);
    expect(garage.complete).toBe(true);
    expect([...garage.roles]).toEqual(expect.arrayContaining(["valley_plate", "ridge_board", "rafter_tie", "collar_tie"]));
  });
  it("carries 15 psf and 25 psf over 1,274 sq ft to the footings", () => {
    const g = withModelStatePacks(model, () => gravityTransferOf(model.elements, model.elements[ids.transfer]!, "imperial")!);
    expect(g.findings.filter((f) => f.severity === "error").map((f) => f.message)).toEqual([]);
    expect(g.complete).toBe(true);
    expect(g.result.equilibrium.atFoundations.dead / 4.4482216152605).toBeCloseTo(19_110, -1);
    expect(g.result.equilibrium.atFoundations.snow / 4.4482216152605).toBeCloseTo(31_850, -1);
  });
  it("frames the walls that carry rafters as bearing, and proposes nothing new the second time", () => {
    const sets = Object.values(model.elements).filter((e) => isWallFraming(e) && e.id.startsWith("s625-"));
    expect(sets).toHaveLength(5);
    expect(sets.every((e) => readFramingSettings(e).settings.bearing === "bearing")).toBe(true);
    const again = withModelStatePacks(model, () => proposeHouseFraming(model.elements, { roofs: { rafterSize: "2x8", spacingMm: 406.4, ridge: "board", ridgeSize: "2x10" }, only: ids.roofs }, "imperial"));
    expect(again.map((i) => i.action)).toEqual(["keep", "keep"]);
  });
  it("prints clean on its sheet, and a guest's copy holds no load or source", () => {
    expect(sheetProof(model, HOUSE_SETUP_SHEET, { projectName: "Showcase" }).findings.map((f) => f.message)).toEqual([]);
    expect(JSON.stringify(playCopy(model, GUEST_STUDY).model.elements[ids.transfer] ?? {})).not.toMatch(/Synthetic/);
  });
});
