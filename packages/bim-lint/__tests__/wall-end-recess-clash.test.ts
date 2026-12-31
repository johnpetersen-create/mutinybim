// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import type { PartTypeDefinition } from "@permitzip/bim-kernel";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { DEFAULT_LINT_CONFIG, LintEngine } from "../src";

const IN = 25.4;

const recessedBox = (withDeclaredRecess: boolean): PartTypeDefinition => ({
  familyName: "Recessed Device",
  typeName: withDeclaredRecess ? "Pocket" : "Plain",
  category: "electrical_device",
  hosting: "wall_face",
  typeParams: withDeclaredRecess
    ? [
        { name: "wall_recess_width", label: "Recess width", kind: "length", unit: "mm" },
        { name: "wall_recess_height", label: "Recess height", kind: "length", unit: "mm" },
        { name: "wall_recess_depth", label: "Recess depth", kind: "length", unit: "mm" },
      ]
    : [],
  typeValues: withDeclaredRecess ? { wall_recess_width: 70, wall_recess_height: 110, wall_recess_depth: 50 } : {},
  instanceParams: [],
  tagFields: ["mark"],
  connectors: [],
  geometry: [
    // Back box extends 50 mm into the wall (-Y); trim plate sits 4 mm proud (+Y).
    { kind: "box", center: [0, -25, 0], size: [65, 50, 100] },
    { kind: "box", center: [0, 2, 0], size: [78, 4, 118] },
  ],
  symbol: [{ kind: "rect", center: [0, 4], size: [78, 8] }],
  source: { kind: "script" },
});

function hardClashes(side: 1 | "end", withDeclaredRecess: boolean): readonly string[] {
  const m = twoLevels("wall-end-recess-clash");
  for (const id of ["gyp", "stud"]) {
    m.ok({
      type: "save_catalog_entry",
      entry: { type: "material", id: `project.${id}`, name: id === "gyp" ? "gypsum board" : "stud layer", category: "finish", color: "#cccccc" },
    });
  }
  const gyp = { materialId: "project.gyp", thicknessMm: 0.625 * IN };
  m.ok({
    type: "save_catalog_entry",
    entry: {
      type: "material_layer_set",
      id: "project.stud_wall",
      name: "Stud wall",
      layers: [gyp, { materialId: "project.stud", thicknessMm: 3.5 * IN, function: "structure", studSpace: true }, gyp],
    },
  });
  m.ok({
    type: "create_element",
    kind: "wall",
    elementId: "wall",
    levelId: "L1",
    values: { "material.layer_set": "project.stud_wall" },
    placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 4000, y: 0 } },
    size: { thicknessMm: 121, heightMm: 3000 },
  });
  m.ok({
    type: "place_part",
    partId: "dev",
    typeId: "test:recessed-device",
    partType: recessedBox(withDeclaredRecess),
    levelId: "L1",
    position: { x: 0, y: 0 },
    offsetMm: 1200,
    mark: "SW-1",
    host: { kind: "wall_face", elementId: "wall", stationMm: side === 1 ? 2000 : 0, side },
  });
  const engine = new LintEngine();
  engine.build(m.head);
  return engine.check({ config: DEFAULT_LINT_CONFIG, onlyRules: ["clash-hard"] }).map((f) => f.message);
}

describe("wall-end recessed boxes stay hard clashes (#4527)", () => {
  it("excuses a recessed box on a long face via pocket or stud space, but keeps a hard clash on a wall end", () => {
    // Control: on the long face, both declared pocket and stud-space checks excuse the box.
    expect(hardClashes(1, true)).toEqual([]);
    expect(hardClashes(1, false)).toEqual([]);

    // On the wall's narrow end, neither pocket nor stud-space excuses a recessed box: it stays a hard clash.
    expect(hardClashes("end", true).length).toBeGreaterThan(0);
    expect(hardClashes("end", false).length).toBeGreaterThan(0);
  });
});
