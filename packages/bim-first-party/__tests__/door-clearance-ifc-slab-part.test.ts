/**
 * @jest-environment node
 *
 * A slab brought in from IFC as a part of its exact shape (an IfcSlab the slab and roof records can't hold) is floor to
 * the door clearance check, as a native slab is: a stoop in front of the Showcase's P-109 entry door is not something
 * in its landing. The same plate as a library part still is.
 *
 * Fails before the fix: the IfcSlab plate was an error in the exterior door's landing.
 */
import { executeCommand, withUpgradePolicy, type ModelState, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { DOOR_CLEARANCE_RULES, EXTERIOR_DOOR_LANDING_RULE } from "@permitzip/bim-pack-architecture";
import { installFirstPartyAddOns } from "../src";
import { createShowcaseDemoModel } from "../src/seed";
import { DOOR_CLEARANCE_ENTRY } from "../src/seed/showcase-door-clearance";

/** A stoop 1800 × 1200 mm, 150 thick, from IFC as `entity` (as the import stores it), or a library part. */
function stoop(entity: string | null): PartTypeDefinition {
  return {
    familyName: "Stoop", typeName: entity ?? "Library", category: "generic",
    typeParams: [], typeValues: {}, instanceParams: [], connectors: [], tagFields: ["mark"],
    geometry: [{ kind: "box", center: [0, 0, 75], size: [1800, 1200, 150] }],
    symbol: [{ kind: "rect", center: [0, 0], size: [1800, 1200] }],
    source: entity ? { kind: "ifc", entity, typeName: "Stoop", boundingBoxGeometry: true, exportClass: { occurrence: "FLOOR", type: "FLOOR" } } : { kind: "builtin", libraryVersion: "test" },
  };
}

let m: ModelState;
beforeAll(() => {
  installFirstPartyAddOns();
  m = createShowcaseDemoModel("door-slab-part");
});

/** The door findings on the stoop, placed 150 mm up in front of the entry door (where the trial beam of P-109 goes). */
function hitsOn(entity: string | null) {
  const entry = m.elements[DOOR_CLEARANCE_ENTRY];
  if (entry?.kind !== "opening") throw new Error("Missing P-109 entry");
  const { x, y } = entry.position;
  const trial = withUpgradePolicy(() => true, () => executeCommand(m, {
    type: "place_part", partId: "trial-stoop", typeId: "trial-stoop-type", partType: stoop(entity), levelId: "L1",
    position: { x, y: y - 700 }, offsetMm: 150, mark: "ST-1",
  }));
  if (!trial.ok) throw new Error(trial.error.message);
  const engine = new LintEngine();
  engine.build(trial.model);
  return engine.check({ config: { ...DEFAULT_LINT_CONFIG, ruleset: "coordination" }, onlyRules: DOOR_CLEARANCE_RULES }).filter((f) => f.elementIds.includes("trial-stoop"));
}

it("control: a library part there is in the exterior door's landing", () => {
  expect(hitsOn(null)).toEqual([expect.objectContaining({ rule: EXTERIOR_DOOR_LANDING_RULE, elementIds: expect.arrayContaining([DOOR_CLEARANCE_ENTRY]) })]);
});

it("a slab from IFC there is floor, not in the way", () => {
  expect(hitsOn("IfcSlab")).toEqual([]);
});

it("a part from another IFC entity there is still in the way", () => {
  expect(hitsOn("IfcBuildingElementProxy")).toHaveLength(1);
});
