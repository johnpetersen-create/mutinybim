/**
 * @jest-environment jsdom
 *
 * A system's color tells its runs apart in a drawing. A Realistic picture
 * shows what they are made of.
 */
import * as THREE from "three";
import { materialOf, surfaceGroupLook } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { ModelViewer3D, type ViewerVisualStyle } from "../src/viewer";

installFirstPartyAddOns();

interface Drawing {
  material(group: string, tint?: number, of?: { materialId?: string }): THREE.MeshStandardMaterial;
}
const drawing = (visualStyle: ViewerVisualStyle) => Object.assign(Object.create(ModelViewer3D.prototype) as Drawing, { visualStyle, materials: new Map(), tieStep: 0, authoredDraw: 1, lastAuthored: null });
/** The color a flat patch of it shows: its texture carries the color where it has one. */
const shown = (m: THREE.MeshStandardMaterial) => (typeof m.userData.surfaceColor === "number" ? m.userData.surfaceColor : m.color.getHex());
const PURPLE = 0x7a5bd8;

it("a duct on a system is its system's color in a drawing and bare metal in a Realistic picture", () => {
  const duct = { materialId: "mechanical.galvanized_duct" };
  expect(shown(drawing("shaded").material("duct", PURPLE, duct))).toBe(PURPLE);
  const real = drawing("realistic").material("duct", PURPLE, duct);
  expect(shown(real)).not.toBe(PURPLE);
  expect(real.metalness).toBeCloseTo(materialOf("mechanical.galvanized_duct")?.metalness ?? NaN);
});

it("a light with no finish of its own is painted, not drawing orange", () => {
  expect(drawing("realistic").material("electrical").color.getHex()).toBe(surfaceGroupLook("electrical", true).color);
  expect(drawing("shaded").material("electrical").color.getHex()).toBe(surfaceGroupLook("electrical").color);
});

it("a group with one look keeps it in both", () => {
  expect(surfaceGroupLook("wall", true)).toBe(surfaceGroupLook("wall"));
});

it("a lamp's frosted lens doesn't have the whole scene drawn twice, as clear glass does", () => {
  const refracts = (materialId: string) => {
    const made = drawing("realistic").material("electrical", undefined, { materialId });
    return made instanceof THREE.MeshPhysicalMaterial && made.transmission > 0;
  };
  expect([refracts("architecture.clear_glazing"), refracts("electrical.luminaire_diffuser")]).toEqual([true, false]);
});
