/** Every light that is off looks off, whatever its shape: in the whole viewer, with the Showcase's own lights. */
import * as THREE from "three";
import { asElementId, LampIndex, type ModelState } from "@permitzip/bim-kernel";
import { withModelPacks } from "@permitzip/bim-kernel/packs";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import type { SceneLightingController } from "../src/scene-lighting";
import { ModelViewer3D } from "../src/viewer";
import { headlessViewer } from "./headless-viewer";

jest.mock("three", () => jest.requireActual("./headless-viewer").headlessThree(jest.requireActual("three")));
jest.mock("@thatopen/fragments", () => jest.requireActual("./headless-viewer").headlessFragments());

/** A ceiling, a wall, a pole and a path light. */
const TYPES = ["showcase:light-lithonia-2gtl4@1", "showcase:light-lithonia-wdge2@1", "elec-site-pole-20ft-led", "elec-site-bollard-led"];

test("what glows on a light is drawn dull while it is off", () => {
  installFirstPartyAddOns();
  const all = createShowcaseDemoModel();
  const kept = Object.values(all.elements).filter((el) => el.kind === "part_type" || el.kind === "level" || (el.kind === "part" && TYPES.includes(el.typeId)));
  const model: ModelState = { ...all, elements: Object.fromEntries(kept.map((el) => [el.id, el])) };
  const lights: string[] = TYPES.map((typeId) => kept.find((el) => el.kind === "part" && el.typeId === typeId)?.id ?? "none");
  const { viewer, dispose } = headlessViewer(ModelViewer3D);
  viewer.setAuthored(model);
  const lamps = withModelPacks(model.modelId, () => new LampIndex().read(model.elements));
  viewer.setLightEmitters(lamps);
  const inside = viewer as unknown as { lightingController: SceneLightingController; lightEmitterRoot: THREE.Group; nativeRoot: THREE.Group; highlightRoot: THREE.Group; solidsById: ReadonlyMap<string, readonly { center: readonly number[]; materialId?: string }[]> };
  inside.lightingController.apply("evening", { is3d: true, shadowsEnabled: false, renderQuality: "standard" });
  // A path light shines from between its rings, never from over its cap.
  const path = lights[3] ?? "";
  const top = Math.max(...(inside.solidsById.get(path) ?? []).map((s) => s.center[1] ?? 0));
  expect(lamps.filter((lamp) => lamp.elementId === path).map((lamp) => lamp.positionMm[2] / 1000 < top)).toEqual([true]);
  const dull = () => {
    const at: string[] = [];
    inside.lightEmitterRoot.traverse((o) => { if (o instanceof THREE.Mesh && o.material instanceof THREE.MeshStandardMaterial) at.push(o.position.toArray().map((n) => n.toFixed(3)).join()); });
    return at.sort();
  };
  inside.lightingController.setEmitterStates((id) => (lights.includes(id) ? "off" : "on"), null, true, "standard");
  const lenses = lights.map((id) => (inside.solidsById.get(id) ?? []).filter((s) => s.materialId === "electrical.luminaire_diffuser").map((s) => s.center.map((n) => n.toFixed(3)).join()));
  expect(lenses.map((each) => each.length > 0)).toEqual([true, true, true, true]);
  expect(dull()).toEqual(lenses.flat().sort());
  inside.lightingController.setEmitterStates(null, null, true, "standard");
  expect(dull()).toEqual([]);

  // Off and on again and again, nothing the building or an outline is drawn with is thrown away.
  const off = () => inside.lightingController.setEmitterStates((id) => (lights.includes(id) ? "off" : "on"), null, true, "standard");
  const shapes = (root: THREE.Object3D) => { const found = new Set<THREE.BufferGeometry>(); root.traverse((o) => { if (o instanceof THREE.Mesh && o.geometry instanceof THREE.BufferGeometry) found.add(o.geometry); }); return found; };
  const thrown = new Set<THREE.BufferGeometry>();
  const watch = (found: ReadonlySet<THREE.BufferGeometry>) => { for (const g of found) g.addEventListener("dispose", () => thrown.add(g)); return found; };
  viewer.setHighlight(new Set(lights));
  const building = [...watch(shapes(inside.nativeRoot)), ...watch(shapes(inside.highlightRoot))];
  expect(building.length).toBeGreaterThan(lights.length);
  const arrays = building.map((g) => Array.from(g.getAttribute("position").array));
  for (let i = 0; i < 3; i++) {
    off();
    const over = watch(shapes(inside.lightEmitterRoot));
    expect(building.filter((g) => over.has(g))).toEqual([]);
    inside.lightingController.setEmitterStates(null, null, true, "standard");
    expect([...over].every((g) => thrown.has(g))).toBe(true);
    expect(building.filter((g) => thrown.has(g))).toEqual([]);
  }
  expect(building.map((g) => Array.from(g.getAttribute("position").array))).toEqual(arrays);

  // Moved while it is off, the dull pieces go along although no lamp was given anew.
  off();
  const [before, light] = [dull(), model.elements[asElementId(path)]];
  if (light?.kind !== "part") throw new Error("no path light");
  const moved = { ...model, elements: { ...model.elements, [path]: { ...light, position: { ...light.position, x: light.position.x + 1000 } } } };
  const over = watch(shapes(inside.lightEmitterRoot));
  viewer.setAuthored(moved);
  const now = Array.from(inside.solidsById.get(path) ?? []).filter((s) => s.materialId === "electrical.luminaire_diffuser").map((s) => s.center.map((n) => n.toFixed(3)).join());
  expect(dull()).toEqual(expect.arrayContaining(now));
  expect([dull().length, dull()]).toEqual([before.length, expect.not.arrayContaining(before)]);
  expect([...shapes(inside.nativeRoot), ...shapes(inside.lightEmitterRoot)].filter((g) => thrown.has(g))).toEqual([]);
  expect([...over].some((g) => thrown.has(g))).toBe(true);
  dispose();
}, 180_000);
