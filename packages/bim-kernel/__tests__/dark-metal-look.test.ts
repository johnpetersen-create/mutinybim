/**
 * In a view meant to look real, a dark metal is the coat on it. No bare metal is
 * dark, so one drawn as metal is black in any room. Drawings and files keep the
 * number the material has.
 */
import { surfaceLook, type MaterialDef } from "@permitzip/bim-kernel";

const metal = (color: string, more: Partial<MaterialDef> = {}): MaterialDef => ({ id: "t.metal", name: "Metal", color, metalness: 0.9, roughness: 0.3, ...more });
const real = (m: MaterialDef | null, group = "structure") => surfaceLook({ group }, m, true).metalness;

it("takes dark bronze, primed steel and an unnamed frame as coated", () => {
  expect(["#3c322b", "#4a545e", "#52606d"].map((c) => real(metal(c)))).toEqual([0, 0, 0].map((n) => expect.closeTo(n, 2)));
  expect(real(null, "filler")).toBe(0);
});

it("leaves stainless, galvanized steel, copper and brass bare", () => {
  expect(["#d6dee6", "#c2cbd4", "#b87344", "#c5a25b"].map((c) => real(metal(c)))).toEqual([0.9, 0.9, 0.9, 0.9]);
});

it("believes a picture that says where it is bare, and changes no drawing or file", () => {
  expect(real(metal("#3c322b", { textures: { metalness: "/metal.webp" } }))).toBe(0.9);
  expect(surfaceLook({ group: "structure" }, metal("#3c322b")).metalness).toBe(0.9);
});
