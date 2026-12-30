// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Two checks ask whether a part belongs to a ceiling: `no-host` looks for the ceiling it goes in, and
 * `ceiling-no-opening` for one it passes through. Both read `partHosting`, so a part can't be a ceiling part to one
 * and something in the ceiling's way to the other.
 */
import { builtinPartType, withUpgradePolicy, type Command, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { config, engineFor, Model } from "./fixtures";

installFirstPartyAddOns();

const CEILING_MM = 2600;
/** A library type's saved copy from before the library said what it mounts on. */
const blank = (id: string): PartTypeDefinition => {
  const { hosting: _said, ...definition } = builtinPartType(id)!.definition;
  return definition;
};
const TROFFER = "builtin:troffer-2x4-led@1";
const WALL_PACK = "builtin:exterior-wall-pack-led@1";
/** The same type drawn 1 m tall, so it reaches well past both sides of a ceiling it is centred on. */
const tall = (definition: PartTypeDefinition): PartTypeDefinition => ({ ...definition, geometry: [{ kind: "box", center: [0, 0, 0], size: [300, 300, 1000] }] });
const NECK: PartTypeDefinition["connectors"][number] = { id: "neck", label: "Neck", domain: "duct", systemKind: "supply_air", position: [0, 0, 100], direction: [0, 0, 1], shape: "rect", width: 300, height: 150, flowDirection: "in" };
const grille = (direction: [number, number, number]): PartTypeDefinition => ({
  familyName: "Grille", typeName: "12x12", category: "air_terminal", typeParams: [], typeValues: {}, instanceParams: [], tagFields: ["mark"], symbol: [{ kind: "rect", center: [0, 0], size: [300, 300], units: "model" }],
  source: { kind: "script" }, connectors: [{ ...NECK, direction }], geometry: [{ kind: "box", center: [0, 0, 50], size: [300, 300, 100] }],
});
/** A light fixed to the ceiling's face: all of it hangs below. */
const SURFACE: PartTypeDefinition = { ...grille([0, 0, 1]), familyName: "Surface light", category: "lighting_fixture", hosting: "ceiling", connectors: [], geometry: [{ kind: "box", center: [0, 0, -100], size: [300, 300, 200] }] };

/** Places the part at ceiling height, under a ceiling or with nothing overhead, and says which of the two checks report it. */
function reported(typeId: string, partType: PartTypeDefinition, underCeiling: boolean): string[] {
  return withUpgradePolicy(() => true, () => {
    const m = new Model();
    const outline = [{ x: 0, y: 0 }, { x: 6000, y: 0 }, { x: 6000, y: 4000 }, { x: 0, y: 4000 }];
    m.ok({ type: "create_ceiling", ceilings: [{ ceilingId: "board", levelId: "lvl-1", heightMm: CEILING_MM, outline }] });
    m.ok({ type: "place_part", partId: "part", typeId, partType, levelId: "lvl-1", position: { x: underCeiling ? 3000 : 9000, y: 2000 }, offsetMm: CEILING_MM, mark: "P-1" } as Command);
    return engineFor(m.head).check({ config: config(), onlyRules: ["no-host", "ceiling-no-opening"] }).map((f) => f.rule);
  });
}

it.each<[string, string, PartTypeDefinition]>([
  ["a recessed light saved before the library said ceiling", TROFFER, blank(TROFFER)],
  ["that light drawn deep enough to reach through", TROFFER, tall(blank(TROFFER))],
  ["a lay-in grille whose type says nothing", "firm:grille", grille([0, 0, 1])],
  ["that grille drawn deep enough to reach through", "firm:grille", tall(grille([0, 0, 1]))],
  ["a light on the ceiling's face", "firm:surface", SURFACE],
])("%s belongs to its ceiling: missed where there is none, and never in its way", (_, typeId, definition) => {
  expect(reported(typeId, definition, true)).toEqual([]);
  expect(reported(typeId, definition, false)).toEqual(["no-host"]);
});

it("a wall light saved before the library said wall needs no ceiling, and is reported when it runs through one", () => {
  expect(builtinPartType(WALL_PACK)!.definition.hosting).toBe("wall_face");
  expect(reported(WALL_PACK, tall(blank(WALL_PACK)), true)).toEqual(["ceiling-no-opening"]);
  expect(reported(WALL_PACK, tall(blank(WALL_PACK)), false)).toEqual([]);
});

it("a sidewall grille whose type says nothing is guessed at by neither", () => {
  expect(reported("firm:sidewall", tall(grille([0, -1, 0])), true)).toEqual([]);
  expect(reported("firm:sidewall", tall(grille([0, -1, 0])), false)).toEqual([]);
});

it("a VAV box saved before the library said it goes above the ceiling is reported 3 in. below it, and never asked for one", () => {
  const VAV = "builtin:vav-8@2";
  // Placed at ceiling height, the library's box is centred there, so 150 mm of it shows in the room. This one shows 75 mm.
  const shallow = { ...blank(VAV), geometry: [{ kind: "box" as const, center: [0, 0, 75] as [number, number, number], size: [900, 500, 300] as [number, number, number] }] };
  expect(reported(VAV, shallow, true)).toEqual(["ceiling-no-opening"]);
  expect(reported(VAV, blank(VAV), true)).toEqual(["ceiling-no-opening"]);
  expect(reported(VAV, blank(VAV), false)).toEqual([]);
});
