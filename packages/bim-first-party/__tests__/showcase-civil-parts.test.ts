// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import {
  instanceValueIssues, partTypeDefinitionSchema, partTypeIssues, resolveConnectors, resolveGeometry, resolveSymbol,
} from "@permitzip/bim-kernel";
import {
  FDC_TYPE, FIRE_HYDRANT_TYPE, GATE_VALVE_TYPE, MANHOLE_TYPE, OUTFALL_TYPE, PIV_TYPE,
  SANITARY_CLEANOUT_TYPE, SANITARY_MANHOLE_TYPE, STORM_INLET_TYPE, TAPPING_SLEEVE_TYPE, UTILITY_SERVICE, WATER_METER_VAULT_TYPE,
} from "@permitzip/bim-pack-civil";
import { installFirstPartyAddOns } from "../src";
import { showcaseCivilTypes } from "../src/seed/showcase-civil-parts";

installFirstPartyAddOns();
const types = new Map(showcaseCivilTypes().map(({ typeId, definition }) => [typeId, partTypeDefinitionSchema.parse(definition)]));

test("site studies distinguish project work from published component references", () => {
  expect(types.size).toBe(20);
  for (const [id, def] of types) {
    expect(partTypeIssues(def)).toEqual([]);
    expect(def.typeValues.design_basis).toBeTruthy();
    expect(def.typeValues.reference_scope).toBeTruthy();
    if (id !== "civil-dumpster-enclosure") expect(def.typeValues.cut_sheet).toMatch(/^https:\/\//);
    expect(resolveSymbol(def).length).toBeGreaterThan(0);
    expect(resolveGeometry(def).length).toBeGreaterThan(1);
  }
});

test("all existing site connection IDs retain their route coordinates and directions", () => {
  const pairs = {
    "civil-inlet-grate": STORM_INLET_TYPE, "civil-manhole-48": MANHOLE_TYPE, "civil-outfall-hw": OUTFALL_TYPE,
    "civil-fire-hydrant": FIRE_HYDRANT_TYPE, "civil-gate-valve": GATE_VALVE_TYPE, "civil-fire-gate-valve": GATE_VALVE_TYPE,
    "civil-fdc": FDC_TYPE, "civil-piv": PIV_TYPE, "civil-tapping-sleeve": TAPPING_SLEEVE_TYPE,
    "civil-water-meter-vault": WATER_METER_VAULT_TYPE, "civil-sanitary-manhole": SANITARY_MANHOLE_TYPE,
    "civil-sanitary-cleanout": SANITARY_CLEANOUT_TYPE,
  };
  for (const [type, base] of Object.entries(pairs)) {
    const ports = resolveConnectors(types.get(type)!);
    for (const { id, position, direction } of resolveConnectors(base)) {
      expect(ports.find(port => port.id === id)).toMatchObject({ position, direction });
    }
  }
  expect(resolveConnectors(types.get("civil-tapping-sleeve")!).find(p => p.id === "branch")?.diameter).toBeCloseTo(4 * 25.4);
  expect(resolveConnectors(types.get("civil-fire-gate-valve")!).every(p => p.systemKind === UTILITY_SERVICE.fireWater)).toBe(true);
  const valve = resolveGeometry(types.get("civil-gate-valve")!);
  expect(valve[0]).toMatchObject({ kind: "cylinder", axis: "x", height: 10.5 * 25.4 });
  expect(valve[2]).toMatchObject({ kind: "cylinder", radius: 6.34 * 25.4 });
});

test("hydrant and FDC nozzles move with grade and leave their service leads fixed", () => {
  for (const id of ["civil-fire-hydrant", "civil-fdc"]) {
    const hydrant = id === "civil-fire-hydrant";
    const def = types.get(id)!;
    const ports = resolveConnectors(def);
    const higher = resolveConnectors(def, { bury: 1807 });
    expect(ports).toHaveLength(hydrant ? 4 : 3);
    expect(ports[0]).toMatchObject({ flowDirection: hydrant ? "in" : "out", diameter: (hydrant ? 6 : 4) * 25.4 });
    expect(higher[0]).toEqual(ports[0]);
    ports.slice(1).forEach((port, index) => {
      expect(port).toMatchObject({ flowDirection: hydrant ? "out" : "in", openAsDesigned: true, systemKind: UTILITY_SERVICE.fireWater });
      expect(higher[index + 1]!.position[2]).toBeCloseTo(port.position[2] + 100);
    });
  }
});

test("rim height and canopy edits affect the intended geometry, including planting symbols", () => {
  const inlet = types.get("civil-inlet-grate")!;
  expect(resolveConnectors(inlet, { barrel_height: 3000 })).toEqual(resolveConnectors(inlet));
  expect(resolveGeometry(inlet, { barrel_height: 3000 })).not.toEqual(resolveGeometry(inlet));
  const tree = types.get("civil-tree-deciduous")!;
  const spread = { canopy_width: 7620 };
  expect(instanceValueIssues(tree, spread)).toEqual([]);
  expect(instanceValueIssues(tree, { canopy_width: -1 }).length).toBeGreaterThan(0);
  expect(resolveGeometry(tree, spread)).toContainEqual(expect.objectContaining({ radius: 3810 }));
  expect(resolveSymbol(tree, spread)).not.toEqual(resolveSymbol(tree));
});
