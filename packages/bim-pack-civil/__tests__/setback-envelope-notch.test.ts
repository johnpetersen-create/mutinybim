/** @jest-environment node */
import { DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { PackSet, runPackLint } from "@permitzip/bim-pack";
import { CIVIL_PACK, SITE_LAYOUT_CLASS, evaluateSiteStatistics } from "../src";

// A setback envelope shaped like a U: a 100 ft square with a 40 ft wide notch, 60 ft deep, cut into its north side.
const FT = 304.8;
const set = PackSet.create([CIVIL_PACK]);
type Outline = readonly (readonly [number, number])[];
const ENVELOPE: Outline = [[0, 0], [100, 0], [100, 100], [70, 100], [70, 40], [30, 40], [30, 100], [0, 100]];
const rect = (x0: number, y0: number, x1: number, y1: number): Outline => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];

function site(building: Outline, deg: number, envelope: Outline = ENVELOPE): ModelState {
  const c = Math.cos((deg * Math.PI) / 180), s = Math.sin((deg * Math.PI) / 180);
  const turned = (outline: Outline) => outline.map(([x, y]) => ({ x: (x * c - y * s) * FT, y: (x * s + y * c) * FT }));
  const commands: Command[] = [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    { type: "create_element_type", typeId: "slab-type", name: "Slab", forKinds: ["slab"], values: {} },
    { type: "create_zone", zoneId: "setback", name: "Setback", purpose: SITE_LAYOUT_CLASS.setback, outline: { levelId: "L1", outline: turned(envelope) } },
    { type: "create_element", elementId: "building", levelId: "L1", kind: "slab", typeId: "slab-type", placement: { kind: "area", outline: turned(building) }, size: { thicknessMm: 150 } },
  ];
  return withUpgradePolicy(() => true, () => commands.reduce<ModelState>((model, command) => {
    const next = executeCommand(model, command);
    if (!next.ok) throw new Error(`${command.type}: ${next.error.message}`);
    return next.model;
  }, { modelId: "notched-lot", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS }));
}

describe.each([0, 17, 45, 133.7])("a notched setback envelope turned %d degrees", (deg) => {
  const outside = (building: Outline) => evaluateSiteStatistics(site(building, deg)).setbacks.encroachments.map((e) => e.buildingId);

  test.each([
    ["in the south part", rect(10, 5, 90, 35)],
    ["with its sides on the setback lines", rect(0, 0, 100, 40)],
    ["filling one leg", rect(0, 0, 30, 100)],
    ["the same shape as the envelope", ENVELOPE],
  ])("a building %s is inside", (_, building) => expect(outside(building)).toEqual([]));

  test("finds an asymmetric notch outside tolerance even when its midpoint passes", () => {
    // At y=2 mm the notch spans x=0…20 mm. The midpoint is 0.995 mm
    // from one edge, but x=1.8 mm is over 1 mm from both edges.
    const notch: Outline = [[-20, -10], [20, -10], [20, 1], [10, 1], [0, 0], [0, 1], [-20, 1]];
    const crossing = (yMm: number) => evaluateSiteStatistics(site(rect(-16, -5, 16, yMm / FT), deg, notch))
      .setbacks.encroachments.map((e) => e.buildingId);
    expect(crossing(2)).toEqual(["building"]);
    expect(crossing(1)).toEqual([]);
  });

  test("a building with a corner in the notch is outside", () => expect(outside(rect(10, 60, 50, 80))).toEqual(["building"]));

  test.each([
    ["straight across the notch", rect(10, 60, 90, 80)],
    ["across the mouth of the notch, flush with the north line", rect(0, 90, 100, 100)],
    ["from one leg to the other, through an inner corner of the notch", [[0, 10], [10, 0], [98, 88], [88, 98]] as Outline],
  ])("a building %s is outside, though every corner is inside", (_, building) => expect(outside(building)).toEqual(["building"]));
});

test("the check names the building that bridges the notch", () => {
  const found = runPackLint(site(rect(10, 60, 90, 80), 0), set).filter((f) => f.rule === "civil.setback_encroachment");
  expect(found.map((f) => f.elementIds)).toEqual([["building", "setback"]]);
});
