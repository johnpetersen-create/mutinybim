/**
 * @jest-environment node
 *
 * What belongs outside a building and what landed there. A part that touches a roof's edge (rake trim, an end closure)
 * is held up by the roof, as one on a wall's outside face is held up by the wall. One that touches nothing says it
 * belongs outdoors with `site`. Anything else past the roof is still an error.
 */
import { withUpgradePolicy, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { config, engineFor, FT, IN, Model } from "./fixtures";

type Box = readonly [center: readonly [number, number, number], size: readonly [number, number, number]];
type Values = Record<string, string | number | boolean>;

const RISE = 3 / 12;
const THICK = 6 * IN;

/** A 40 x 20 ft shed roof that rises north, 3 in 12, over nothing else. */
function roofed(): Model {
  const m = new Model();
  withUpgradePolicy(() => true, () => m.ok({
    type: "create_element", kind: "architecture.roof", elementId: "roof", levelId: "lvl-roof",
    placement: { kind: "area", outline: [{ x: 0, y: 0 }, { x: 40 * FT, y: 0 }, { x: 40 * FT, y: 20 * FT }, { x: 0, y: 20 * FT }] }, size: { thicknessMm: THICK },
    values: { "architecture.roof_form": "shed", "architecture.slope_rise": RISE, "architecture.slope_direction_deg": 90 },
  }));
  return m;
}

/** A part `x`, `y` ft from the roof's low west corner, its zero `up` mm over the roof's level. */
function place(m: Model, geometry: PartTypeDefinition["geometry"], [x, y, up]: readonly [number, number, number], { category = "generic", hosting, typeValues = {}, values = {} }: { category?: PartTypeDefinition["category"]; hosting?: PartTypeDefinition["hosting"]; typeValues?: Values; values?: Values } = {}): readonly string[] {
  withUpgradePolicy(() => true, () => m.ok({
    type: "place_part", partId: "p", typeId: "test:p", levelId: "lvl-roof", position: { x: x * FT, y: y * FT }, offsetMm: up, mark: "P-1", values,
    partType: { familyName: "Part", typeName: "Test", category, ...(hosting ? { hosting } : {}), typeParams: params(typeValues), typeValues, instanceParams: params(values), connectors: [], tagFields: ["mark"], geometry, symbol: [{ kind: "rect", center: [0, 0], size: [100, 100] }], source: { kind: "builtin", libraryVersion: "test" } },
  }));
  return engineFor(m.head).check({ config: config({ ruleset: "issue" }), onlyRules: ["outside-building", "floating-equipment", "clash-hard"] }).filter((f) => f.elementIds.some((id) => id === "p")).map((f) => `${f.rule}: ${f.message} | ${f.fix?.hint ?? ""}`);
}
const params = (values: Values) => Object.entries(values).map(([name, value]) => ({ name, label: name, kind: typeof value === "boolean" ? "boolean" as const : "text" as const }));
const boxes = (...list: readonly Box[]): PartTypeDefinition["geometry"] => list.map(([center, size]) => ({ kind: "box", center: [...center], size: [...size] }));
/** Trim 1 in. thick and 8 in. deep that runs 20 ft up the rake, its inside face at x = 0. */
const RAKE: PartTypeDefinition["geometry"] = [{ kind: "oriented_extrusion", axis: [0, 1, RISE], z: 0, height: 20 * FT * Math.hypot(1, RISE), profile: [[0, -1 * IN], [1 * IN, -1 * IN], [1 * IN, 7 * IN], [0, 7 * IN]] }];
const LIGHT = boxes([[0, 0, 2000], [150, 150, 4000]]);
const OUTSIDE = /^outside-building: P-1 is outside the modeled footprint/;

describe("a part at a roof's edge", () => {
  it("is held up by the roof when it touches it: rake trim, and a closure at the eave", () => {
    expect(place(roofed(), RAKE, [0, 0, 0])).toEqual([]);
    expect(place(roofed(), boxes([[0, -0.5 * IN, 4 * IN], [12 * IN, 1 * IN, 8 * IN]]), [10, 0, 0])).toEqual([]);
  });

  it("is still outside the building when it is made for a ceiling: neither an edge nor a facade carries a diffuser", () => {
    const closure = boxes([[0, -0.5 * IN, 4 * IN], [12 * IN, 1 * IN, 8 * IN]]);
    expect(place(roofed(), closure, [10, 0, 0], { category: "air_terminal" })).toEqual([expect.stringMatching(OUTSIDE)]);
    expect(place(roofed(), closure, [10, 0, 0], { category: "lighting_fixture", hosting: "ceiling" })).toEqual([expect.stringMatching(OUTSIDE)]);
    expect(place(roofed(), closure, [10, 0, 0], { category: "lighting_fixture" })).toEqual([]);
  });

  it("is outside the building when it only comes near, or passes under or over the edge", () => {
    expect(place(roofed(), RAKE, [-2 / 12, 0, 0])).toEqual([expect.stringMatching(OUTSIDE)]);
    // The low corner of the roof is at 0. These stand well over and under it there, inside the box round the slope.
    expect(place(roofed(), boxes([[-0.5 * IN, 0, 0], [1 * IN, 12 * IN, 6 * IN]]), [0, 2, 36 * IN])).toEqual([expect.stringMatching(OUTSIDE)]);
    expect(place(roofed(), boxes([[-0.5 * IN, 0, 0], [1 * IN, 12 * IN, 6 * IN]]), [0, 18, 12 * IN])).toEqual([expect.stringMatching(OUTSIDE)]);
  });
});

describe("a part that stands clear of the building", () => {
  it("is an error that says how to mark one that belongs outdoors", () => {
    expect(place(roofed(), LIGHT, [70, -30, -200], { category: "lighting_fixture" })).toEqual([expect.stringMatching(/^outside-building: P-1 .* \| .*give its type a `site` parameter set to true/)]);
    // A diffuser that landed 6 ft past the eave.
    expect(place(roofed(), boxes([[0, 0, 50], [600, 600, 100]]), [10, -6, -200], { category: "air_terminal" })).toEqual([expect.stringMatching(OUTSIDE)]);
  });

  it("reads a site location from the type for a free-standing part", () => {
    const standing = { mounting: "grade" };
    const outside = (location: string) => place(roofed(), LIGHT, [70, -30, -200], { typeValues: { ...standing, location } });
    expect(outside("inside")).toEqual(expect.arrayContaining([expect.stringMatching(OUTSIDE), expect.stringMatching(/^floating-equipment:/)]));
    expect(outside("site")).toEqual([]);
    expect(outside("SiTe")).toEqual([]);
  });

  it("keeps checking locations that do not name the site", () => {
    for (const location of ["inside", "yes", true, "offsite"]) {
      expect(place(roofed(), LIGHT, [70, -30, -200], { values: { location } })).toEqual([expect.stringMatching(OUTSIDE)]);
      expect(place(roofed(), LIGHT, [70, -30, -200], { typeValues: { location } })).toEqual([expect.stringMatching(OUTSIDE)]);
    }
  });

  it("is no finding once the part or its type says it belongs on the site", () => {
    const outdoors: readonly { values?: Values; typeValues?: Values }[] = [{ values: { site: true } }, { typeValues: { site: true } }, { values: { location: "site" } }, { typeValues: { location: "site" } }];
    for (const says of outdoors) {
      expect(place(roofed(), LIGHT, [70, -30, -200], { category: "lighting_fixture", ...says })).toEqual([]);
      // A downspout 2 1/2 in. past the eave.
      expect(place(roofed(), boxes([[0, 0, -1500], [75, 75, 3000]]), [10, -2.5 / 12, -300], says)).toEqual([]);
    }
    expect(place(roofed(), LIGHT, [70, -30, -200], { values: { site: false } })).toEqual([expect.stringMatching(OUTSIDE)]);
  });
});
