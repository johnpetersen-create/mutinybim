/**
 * @jest-environment node
 *
 * A part of boxes and pipes that has a 3D file, in a building of more than
 * 4,000 solids: the viewer draws the file for whoever is near, and everything
 * else about the part stays as it was.
 */
import * as THREE from "three";
import { asElementId, type BimElement, type ModelState, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { SITE_LAYOUT_PART_TYPES } from "@permitzip/bim-pack-civil";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import * as devices from "../src/device-profile";
import { KeptDraws } from "../src/kept-draws";
import { DEFAULT_ELEVATIONS } from "../src/native-geometry";
import { NearFiles } from "../src/near-files";
import { SolidBatch } from "../src/solid-batch";
import { ModelViewer3D } from "../src/viewer";
import { ViewerPalette } from "../src/viewer-colors";
import * as assets from "../src/visual-assets";

installFirstPartyAddOns();

const FAR = 2100;
const { bollard, evergreenTree } = SITE_LAYOUT_PART_TYPES;
const box = new THREE.BoxGeometry(0.2, 1, 0.2).translate(0, 0.5, 0);
const list = (name: string) => new Float32Array(box.getAttribute(name).array);
const uri = assets.glbToDataUri(assets.buildProceduralGlb([{ name: "body", positions: list("position"), normals: list("normal"), indices: new Uint32Array(box.index?.array ?? []), material: { name: "paint", baseColorFactor: [1, 1, 1, 1], metallicFactor: 0, roughnessFactor: 1 } }]));

/** Two parts of `definition` by the way in, 3 m apart, and thousands far off. */
function building(definition: PartTypeDefinition): ModelState {
  const m = twoLevels("files"), core = { version: 1, authoredRev: {} };
  const type = { ...core, id: "kind", kind: "part_type", definition: { ...definition, visualAsset: { format: "glb", uri } } };
  const parts = Array.from({ length: 2 + FAR }, (_, i) => ({
    ...core, id: `p${i}`, kind: "part", typeId: "kind", levelId: "L1", partition: { level: "L1" }, offsetMm: 0, rotationDeg: 0, mark: "", values: {},
    position: i < 2 ? { x: i * 3000, y: 0 } : { x: 200_000 + (i % 50) * 2000, y: Math.floor(i / 50) * 2000 },
  }));
  return { ...m.head, elements: { ...m.head.elements, ...Object.fromEntries([type, ...parts].map((el) => [el.id, el as unknown as BimElement])) } };
}

function viewer(definition: PartTypeDefinition = bollard, visualStyle = "realistic") {
  const view = Object.create(ModelViewer3D.prototype) as ModelViewer3D, nativeRoot = new THREE.Group(), noop = () => undefined, material = new THREE.MeshStandardMaterial();
  Object.assign(view, {
    nativeRoot, selectedRoot: new THREE.Group(), groupRoot: new THREE.Group(), travelGhostRoot: new THREE.Group(), mode: "3d", visualStyle,
    nativeEntries: [], nativeEntriesByElement: new Map(), piecesByElement: new Map(), keptDraws: new KeptDraws(), solidsById: new Map(),
    material: () => material, assetFinish: () => undefined, palette: new ViewerPalette(), referencePickRoot: new THREE.Group(), focusSavedMaterials: new Map(),
    elevations: DEFAULT_ELEVATIONS, hiddenGroups: new Set(), hiddenElements: new Set(), fragments: { update: noop },
    markPlanFootprintsStale: noop, drawHighlight: noop, drawPlanSymbols: noop, drawCadUnderlays: noop, invalidateShadows: noop, refreshOrbitFallback: noop,
    fileReady: () => true, visualAssetModulePromise: Promise.resolve(assets), visualAssetManager: new assets.VisualAssetManager(),
  });
  const files = new NearFiles(view["fileHost"]());
  Object.assign(view, { nearFiles: files });
  const model = building(definition);
  view.setAuthored(model);
  const eye = new THREE.PerspectiveCamera();
  eye.position.set(1, 1.6, 2);
  return {
    view, model, files, eye, nativeRoot,
    look: async () => {
      for (let i = 0; i < 6; i++) {
        view["lookNear"](eye, false);
        await new Promise((done) => setTimeout(done, 0));
      }
    },
    /** What the picture has of a part's plain body. */
    plain: (id: string) => (view["piecesByElement"].get(asElementId(id)) ?? []).some(({ batch, piece }) => batch.getVisibleAt(piece) && !(batch as unknown as { covered: Set<number> }).covered.has(piece)),
    shown: () => files.group.children.reduce((sum, mesh) => sum + (mesh instanceof THREE.InstancedMesh && mesh.visible ? mesh.count : 0), 0),
  };
}

beforeEach(() => { jest.spyOn(devices, "getDeviceBudgets").mockReturnValue({ ...devices.getDeviceBudgets(), realPictures: true }); });
afterEach(() => { jest.restoreAllMocks(); });

it("draws the files of what is near, and the plain bodies of the rest, in as few draws as before", async () => {
  const { look, plain, shown, files, nativeRoot, eye } = viewer();
  expect(nativeRoot.children.every((child) => child instanceof SolidBatch)).toBe(true);
  await look();
  expect(shown()).toBe(2);
  expect(files.group.children).toHaveLength(1);
  expect([plain("p0"), plain("p1"), plain("p2")]).toEqual([false, false, true]);
  eye.position.x = 60;
  await look();
  expect([shown(), plain("p0"), plain("p1")]).toEqual([0, true, true]);
});

it("leaves another style and a plant that grows its own leaves as they were", async () => {
  for (const { look, shown, plain } of [viewer(bollard, "shaded"), viewer(evergreenTree)]) {
    await look();
    expect([shown(), plain("p0")]).toEqual([0, true]);
  }
});

it("still meets the plain body with a ray", async () => {
  const { look, nativeRoot, files } = viewer();
  await look();
  nativeRoot.updateMatrixWorld(true);
  const ray = new THREE.Raycaster(new THREE.Vector3(0, 0.3, 5), new THREE.Vector3(0, 0, -1));
  expect(ray.intersectObjects(nativeRoot.children, true).length).toBeGreaterThan(0);
  expect(ray.intersectObject(files.group, true)).toHaveLength(0);
});

it("takes the file away with its part, when it is hidden, taken over or gone, and brings both back", async () => {
  const { view, model, look, plain, shown } = viewer();
  await look();
  const back = view["hidePartForPreview"](asElementId("p0"));
  await look();
  expect([shown(), plain("p0")]).toEqual([1, false]);
  for (const show of back) show();
  await look();
  expect([shown(), plain("p0")]).toEqual([2, false]);

  // Hidden by a view: by hand, by its phase or by its discipline alike.
  const resolve = jest.spyOn(view as unknown as { resolveDisplay: () => unknown }, "resolveDisplay").mockImplementation(() => {
    Object.assign(view, { hiddenElements: new Set([asElementId("p0")]) });
    return new Map();
  });
  view.setAuthored(model);
  expect([shown(), plain("p1")]).toEqual([0, true]);
  await look();
  expect([shown(), plain("p1")]).toEqual([1, false]);
  resolve.mockRestore();

  const { p1, ...elements } = model.elements;
  expect(p1).toBeDefined();
  view.setAuthored({ ...model, elements });
  await look();
  expect([shown(), plain("p0")]).toEqual([1, false]);
});

it("draws plain bodies in a picture that is kept, whatever has loaded, and while one part is looked at alone", async () => {
  const { view, eye, look, shown, plain } = viewer();
  await look();
  view["lookNear"](eye, true);
  expect([shown(), plain("p0")]).toEqual([0, true]);
  await look();
  expect(shown()).toBe(2);
  view["focusSavedMaterials"].set({} as never, {} as never);
  await look();
  expect([shown(), plain("p0")]).toEqual([0, true]);
});
