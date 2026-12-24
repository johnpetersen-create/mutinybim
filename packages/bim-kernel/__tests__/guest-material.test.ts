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
