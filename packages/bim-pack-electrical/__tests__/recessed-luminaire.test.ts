/** @jest-environment node */
import type { PartTypeDefinition } from "@permitzip/bim-kernel";
import { Building } from "../../bim-kernel/__tests__/fixtures/electrical-building";
import { ELECTRICAL_MATERIAL as material } from "../src/materials";
import { ELECTRICAL_LAMPS } from "../src/photometrics/lamps";

function lamps(familyName: string, geometry: PartTypeDefinition["geometry"]) {
  const b = new Building();
  b.place("fixture", "light", { voltage: 120, load_va: 30 }, "A", { x: 1000, y: 2000 });
  const part = b.el("fixture");
  const type = b.el("type-light");
  if (part.kind !== "part" || type.kind !== "part_type") throw new Error("missing fixture");
  const placed = { ...part, offsetMm: 2700, rotationDeg: 90 };
  return ELECTRICAL_LAMPS.read(placed, {
    ...b.head.elements,
    [part.id]: placed,
    [type.id]: { ...type, definition: { ...type.definition, familyName, typeName: "Office LED", geometry } },
  });
}

test("a direct/indirect pendant lights the lower diffuser behind the rails and louvers", () => {
  const result = lamps("Linear pendant", [
    { kind: "box", center: [0, 0, 40], size: [1200, 100, 4], material: material.luminaireDiffuser },
    { kind: "box", center: [0, 0, 20], size: [1200, 100, 36], material: material.luminaireHousing },
    { kind: "box", center: [0, -46.7, -5], size: [1200, 8.2, 5.2], material: material.luminaireHousing },
    { kind: "box", center: [0, 46.7, -5], size: [1200, 8.2, 5.2], material: material.luminaireHousing },
    { kind: "box", center: [0, 0, -5], size: [2, 84, 4], material: material.luminaireHousing },
    { kind: "box", center: [0, 0, 0], size: [1200, 84, 4], material: material.luminaireDiffuser },
  ]);
  expect(result).toHaveLength(1);
  expect(result?.[0]).toMatchObject({
    positionMm: [1000, 2000, 2697.75], apertureMm: [1198, 82], direction: [0, 0, -1], rotationDeg: 90,
  });
});

test("a rotated troffer follows the recessed lens center, clear of shallow trim", () => {
  expect(lamps("Troffer", [
    { kind: "box", center: [0, 0, 22], size: [600, 600, 40] },
    { kind: "box", center: [0, 294, -2.6], size: [600, 12, 1.2] },
    { kind: "box", center: [-15, 6, 0], size: [560, 580, 4], material: material.luminaireDiffuser },
  ])?.[0]).toMatchObject({ positionMm: [994, 1985, 2697.75], apertureMm: [558, 578] });
});

test("a lens with only rails below it needs no housing above", () => {
  expect(lamps("Linear pendant", [
    { kind: "box", center: [0, -46.7, -5], size: [1200, 8.2, 5.2] },
    { kind: "box", center: [0, 46.7, -5], size: [1200, 8.2, 5.2] },
    { kind: "box", center: [0, 0, 0], size: [1200, 84, 4], material: material.luminaireDiffuser },
  ])?.[0]).toMatchObject({ positionMm: [1000, 2000, 2697.75], apertureMm: [1198, 82] });
});

test("a suspension above an upper diffuser leaves the unmarked lower face in use", () => {
  expect(lamps("Linear pendant", [
    { kind: "box", center: [0, 0, 15], size: [900, 90, 30] },
    { kind: "box", center: [0, 0, 32], size: [1000, 100, 4], material: material.luminaireDiffuser },
    { kind: "box", center: [0, 0, 234], size: [4, 4, 400] },
  ])?.[0]).toMatchObject({ positionMm: [1000, 2000, 2696], apertureMm: [898, 88] });
});
