/** A light the view hides shows no glowing face either, and goes on lighting the room: in the whole viewer, with the Showcase's own lights. */
import * as THREE from "three";
import { asElementId, elementViewCategory, LampIndex, type ModelState } from "@permitzip/bim-kernel";
import { withModelPacks } from "@permitzip/bim-kernel/packs";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import type { EmitterState, SceneLightingController } from "../src/scene-lighting";
import { ModelViewer3D } from "../src/viewer";
import { headlessViewer } from "./headless-viewer";

jest.mock("three", () => jest.requireActual("./headless-viewer").headlessThree(jest.requireActual("three")));
jest.mock("@thatopen/fragments", () => jest.requireActual("./headless-viewer").headlessFragments());

/** A ceiling and a wall light. */
const TYPES = ["showcase:light-lithonia-2gtl4@1", "showcase:light-lithonia-wdge2@1"];

let all: ModelState;
beforeAll(() => {
  installFirstPartyAddOns();
  all = createShowcaseDemoModel();
}, 180_000);

test("a hidden light draws no face, on or off, and still lights the room", () => {
  const lights = TYPES.map((typeId) => Object.values(all.elements).find((el) => el.kind === "part" && el.typeId === typeId)?.id ?? asElementId("none"));
  const [first = ""] = lights;
  const model: ModelState = { ...all, elements: Object.fromEntries(Object.values(all.elements).filter((el) => el.kind === "part_type" || el.kind === "level" || lights.includes(el.id)).map((el) => [el.id, el])) };
  const { viewer, dispose } = headlessViewer(ModelViewer3D);
  viewer.setAuthored(model);
  const lamps = withModelPacks(model.modelId, () => new LampIndex().read(model.elements));
  const inside = viewer as unknown as { lightingController: SceneLightingController; lightEmitterRoot: THREE.Group; solidsById: ReadonlyMap<string, readonly { center: readonly number[] }[]>; piecesByElement: ReadonlyMap<string, readonly unknown[]> };
  // All in one quality: the viewer without a graphics card would draw them in draft, with fewer lights.
  const give = (list: Parameters<typeof viewer.setLightEmitters>[0]) => inside.lightingController.setEmitters(list, true, "standard");
  const preset = (name: "evening" | "night" | "no_shadows") => inside.lightingController.apply(name, { is3d: true, shadowsEnabled: false, renderQuality: "standard" });
  const at = new Map(lights.map((id) => [id as string, inside.solidsById.get(id)?.[0]?.center ?? []]));
  /** What is drawn over each light: a face that glows, a cover over its own glowing pieces while it is off, or a dull face. */
  const faces = () => {
    const found = new Set<string>();
    inside.lightEmitterRoot.traverseVisible((o) => {
      if (!(o instanceof THREE.Mesh)) return;
      const near = [...at].sort(([, a], [, b]) => o.position.distanceTo(new THREE.Vector3(a[0], a[1], a[2])) - o.position.distanceTo(new THREE.Vector3(b[0], b[1], b[2])))[0]?.[0];
      found.add(`${near === first ? "first" : "second"} ${o.material instanceof THREE.MeshBasicMaterial ? "glows" : o.material.polygonOffset ? "covered" : "dull"}`);
    });
    return [...found].sort();
  };
  const spots = () => {
    const found: string[] = [];
    inside.lightEmitterRoot.traverse((o) => { if (o instanceof THREE.SpotLight) found.push([...o.position.toArray(), ...o.target.position.toArray(), o.intensity, o.distance, o.angle, o.penumbra].map((n) => n.toFixed(2)).join(" ") + ` ${o.color.getHexString()} ${o.castShadow}`); });
    return found.sort();
  };
  const show = (props: object | null, of = model) => { viewer.setCategoryView(props && { id: "v", props } as Parameters<typeof viewer.setCategoryView>[0]); viewer.setAuthored(of); };
  const switchAll = (state: EmitterState | null) => inside.lightingController.setEmitterStates(state && (() => state), null, true, "standard");
  const BOTH = ["first glows", "second glows"];

  give(lamps);
  preset("evening");
  const lit = spots();
  expect([faces(), lit.length > 0]).toEqual([BOTH, true]);

  // By hand, by category, by level: the face goes and comes back with its light, and the room is lit the same.
  show({ hiddenElementIds: [first] });
  expect([faces(), spots()]).toEqual([["second glows"], lit]);
  show(null);
  expect([faces(), spots()]).toEqual([BOTH, lit]);
  const light = model.elements[asElementId(first)];
  if (!light) throw new Error("no light");
  const category = elementViewCategory(model.elements, light);
  expect(category).not.toBeNull();
  show({ hiddenCategories: [category] });
  expect([faces(), spots()]).toEqual([[], lit]);
  // Left out by whose work it is, and shown again by naming that.
  show({ showOnlyDisciplines: ["plumbing"] });
  expect([faces(), spots()]).toEqual([[], lit]);
  show({ showOnlyDisciplines: ["electrical"] });
  expect([faces(), spots()]).toEqual([BOTH, lit]);
  viewer.setAuthoredLevels(new Set(["nowhere"]));
  show(null);
  expect([faces(), spots()]).toEqual([[], lit]);
  viewer.setAuthoredLevels(null);
  expect([faces(), spots()]).toEqual([BOTH, lit]);

  // Another preset or a dimmer while it is hidden draws the lamps anew, and doesn't bring the face back.
  show({ hiddenElementIds: [first] });
  preset("night");
  inside.lightingController.setEmitterOverrides({ dimmer: 0.5 }, true, "standard");
  expect(faces()).toEqual(["second glows"]);
  show(null);
  expect(faces()).toEqual(BOTH);

  // Hidden, lit otherwise and shown again by undo: the model and view from before come back, with the new light.
  preset("evening");
  inside.lightingController.setEmitterOverrides({ dimmer: 1 }, true, "standard");
  expect([faces(), spots()]).toEqual([BOTH, lit]);

  // Not drawn isn't hidden. Its shape isn't here yet, or it stands aside for a preview: the face stays as it was.
  const { [light.kind === "part" ? light.typeId : ""]: _type, ...without } = model.elements;
  show(null, { ...model, elements: without });
  expect([inside.solidsById.has(first), faces()]).toEqual([false, BOTH]);
  show(null);
  expect([viewer.setPositionPreview(first, { values: {} }), faces()]).toEqual([null, BOTH]);
  viewer.setPositionPreview(first, null);

  // One of thousands drawn together is hidden like any other.
  const copies = Array.from({ length: 4001 }, (_, i) => ({ ...light, id: asElementId(`copy-${i}`) }));
  const crowd = { ...model, elements: { ...model.elements, ...Object.fromEntries(copies.map((el) => [el.id, el])) } };
  show(null, crowd);
  expect(faces()).toEqual(BOTH);
  expect(inside.piecesByElement.get(first)?.length).toBeGreaterThan(0);
  show({ hiddenElementIds: [first] }, crowd);
  expect(faces()).toEqual(["second glows"]);
  show(null);

  // A lamp an add-on gives for something with no record of its own, or for nothing, glows as before.
  const { [asElementId(first)]: _light, ...seen } = model.elements;
  const renamed = (id: string | undefined) => give(lamps.map((lamp) => {
    if (lamp.elementId !== first) return lamp;
    const { elementId: _was, ...rest } = lamp;
    return id === undefined ? rest : { ...rest, elementId: id };
  }));
  show(null, { ...model, elements: seen });
  for (const id of [first, `${first}/copy`, undefined]) {
    renamed(id);
    expect([id, faces().length, spots()]).toEqual([id, 2, lit]);
  }

  // A guest's copy has no record of a light their view hides either, but says so by its name (`isUnseen`).
  renamed("unseen-1");
  expect([faces(), spots()]).toEqual([["second glows"], lit]);
  give(lamps);
  show(null);
  expect(faces()).toEqual(BOTH);

  // Off in a walk, what covers the glow goes too. Hidden while it is switched, it comes back as it was left.
  switchAll("off");
  expect(faces()).toEqual(["first covered", "second covered"]);
  show({ hiddenElementIds: [first] });
  expect(faces()).toEqual(["second covered"]);
  switchAll(null);
  expect(faces()).toEqual(["second glows"]);
  viewer.setAuthoredLevels(new Set(["nowhere"]));
  switchAll("off");
  expect(faces()).toEqual([]);
  viewer.setAuthoredLevels(null);
  show(null);
  expect(faces()).toEqual(["first covered", "second covered"]);
  dispose();
}, 180_000);

test("a hidden exit sign loses both its faces, and one with a record is shown whatever its id", () => {
  const sign = all.elements[asElementId("exit-1")];
  if (sign?.kind !== "part") throw new Error("no exit sign");
  // An id can be any text, also what a guest's copy calls the things it hides.
  const other = { ...sign, id: asElementId("unseen-door"), position: { ...sign.position, x: sign.position.x + 5000 } };
  const model: ModelState = { ...all, elements: { ...Object.fromEntries(Object.values(all.elements).filter((el) => el.kind === "part_type" || el.kind === "level").map((el) => [el.id, el])), [sign.id]: sign, [other.id]: other } };
  const { viewer, dispose } = headlessViewer(ModelViewer3D);
  const { lightingController, lightEmitterRoot } = viewer as unknown as { lightingController: SceneLightingController; lightEmitterRoot: THREE.Group };
  const shown = (...hiddenElementIds: string[]) => {
    viewer.setCategoryView({ id: "v", props: { hiddenElementIds } } as unknown as Parameters<typeof viewer.setCategoryView>[0]);
    viewer.setAuthored(model);
    let faces = 0;
    lightEmitterRoot.traverseVisible((o) => { if (o instanceof THREE.Mesh) faces++; });
    return faces;
  };
  viewer.setAuthored(model);
  lightingController.apply("evening", { is3d: true, shadowsEnabled: false, renderQuality: "standard" });
  lightingController.setEmitters(withModelPacks(model.modelId, () => new LampIndex().read(model.elements)), true, "standard");
  expect([shown(), shown(sign.id), shown(other.id), shown(sign.id, other.id), shown()]).toEqual([4, 2, 2, 0, 4]);
  dispose();
}, 180_000);
