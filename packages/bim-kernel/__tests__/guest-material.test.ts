import { materialDefOfEntry, projectMaterialEntrySchema } from "../src/materials/project";
import { playMaterial } from "../src/play/material";
import { isGlazingMaterial } from "../src/spatial-occlusion";

it("keeps a pane transparent when only its category identifies it", () => {
  const pane = { id: "project.pane", name: "South panel", category: "glazing", color: "#8899aa" };
  expect(isGlazingMaterial(pane)).toBe(true);
  const guest = playMaterial(pane);
  expect(isGlazingMaterial(guest)).toBe(true);
  expect(guest.name).toBe("Material");
});

it("does not send an arbitrary material category or name to a guest", () => {
  const guest = playMaterial({ id: "project.solid", name: "South panel", category: "Private order", color: "#8899aa" });
  expect(guest).toEqual({ id: "project.solid", name: "Material", color: "#8899aa" });
  expect(isGlazingMaterial(guest)).toBe(false);
});

const LEAVES = { scan: true, scanColor: "#112233", topped: "project.blades", tufts: { stem: "project.bark" } } as const;

it("sends what a finish says about leaves, but for its picture's address, with each id it names as it is: a guest has a finish of the project under the same one", () => {
  expect(playMaterial({ id: "test.crown", name: "Crown", color: "#223344", textures: { albedo: "/leaves.webp", ...LEAVES } }).textures).toEqual(LEAVES);
});

it("has no stored finish with leaves yet, for the host or a guest, so none can name one that isn't sent", () => {
  const entry = { type: "material", id: "project.crown", name: "Crown", color: "#223344", textures: LEAVES };
  expect(projectMaterialEntrySchema.safeParse(entry).success).toBe(false);
  expect(materialDefOfEntry(entry)).toEqual({ id: "project.crown", name: "Crown", color: "#223344" });
});
