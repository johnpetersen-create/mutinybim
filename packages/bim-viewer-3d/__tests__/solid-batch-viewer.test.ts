/**
 * @jest-environment node
 *
 * A big building of shaped parts in the viewer: few draws, and each part still
 * found, hidden, measured and cut on its own.
 */
import * as THREE from "three";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { asElementId, type BimElement } from "@permitzip/bim-kernel";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { ColliderSpatialIndex } from "../src/collider-index";
import * as featureEdges from "../src/feature-edges";
import { DEFAULT_ELEVATIONS } from "../src/native-geometry";
import { exportThreeSceneToGlb } from "../src/realistic-pipeline";
import { SolidBatch } from "../src/solid-batch";
import { ModelViewer3D } from "../src/viewer";
import { ViewerPalette } from "../src/viewer-colors";
import { KeptDraws } from "../src/kept-draws";

installFirstPartyAddOns();

const COUNT = 4100;

function building(count = COUNT) {
  const m = twoLevels("many-parts");
  const elements: Record<string, BimElement> = { ...m.head.elements };
  const type = asElementId("bracket");
  const profile = [[-60, -40], [60, -40], [60, -30], [-50, -30], [-50, 40], [-60, 40]] as [number, number][];
  elements[type] = {
    id: type, version: 1, authoredRev: {}, kind: "part_type",
    definition: {
      familyName: "Bracket", typeName: "A", category: "generic", typeParams: [], typeValues: {}, instanceParams: [], connectors: [],
      geometry: [{ kind: "extrusion", profile, z: 0, height: 90 }], symbol: [], tagFields: ["mark"], source: { kind: "authored" },
    },
  } as unknown as BimElement;
  for (let i = 0; i < count; i++) {
    const id = asElementId(`p${i}`);
    elements[id] = { id, version: 1, authoredRev: {}, kind: "part", typeId: type, levelId: "L1", partition: { level: "L1" }, position: { x: (i % 64) * 500, y: Math.floor(i / 64) * 500 }, offsetMm: 0, rotationDeg: 0, mark: "", values: {} } as unknown as BimElement;
  }
  return { ...m.head, elements };
}

function viewer(options: { groupSolids?: boolean } = {}) {
  const view = Object.create(ModelViewer3D.prototype) as ModelViewer3D;
  const nativeRoot = new THREE.Group();
  const noop = () => undefined;
  const material = new THREE.MeshStandardMaterial();
  Object.assign(view, {
    options, nativeRoot, selectedRoot: new THREE.Group(), groupRoot: new THREE.Group(), travelGhostRoot: new THREE.Group(), mode: "3d",
    nativeEntries: [], nativeEntriesByElement: new Map(), piecesByElement: new Map(), keptDraws: new KeptDraws(), solidsById: new Map(), materials: new Map(),
    material: () => material, palette: new ViewerPalette(), referencePickRoot: new THREE.Group(),
    elevations: DEFAULT_ELEVATIONS, hiddenGroups: new Set(), hiddenElements: new Set(), fragments: { update: noop },
    markPlanFootprintsStale: noop, drawHighlight: noop, drawPlanSymbols: noop, drawCadUnderlays: noop, invalidateShadows: noop, refreshOrbitFallback: noop,
  });
  return { view, nativeRoot, find: view as unknown as { hitElementId(hit: THREE.Intersection): string | null; hidePartForPreview(id: string): (() => void)[] } };
}

/** What stands under a point of the plan, in millimeters, with a bracket's corner of 5 mm. */
const under = (x: number, y: number) => new THREE.Raycaster(new THREE.Vector3((x - 55) / 1000, 5, -y / 1000), new THREE.Vector3(0, -1, 0));

it("draws thousands of shaped parts in a few groups, and finds, measures, hides and puts back one of them", async () => {
  const { view, nativeRoot, find } = viewer();
  const model = building();
  view.setAuthored(model);
  const groups = nativeRoot.children.filter((child): child is SolidBatch => child instanceof SolidBatch);
  expect(nativeRoot.children).toHaveLength(groups.length);
  expect(groups.length).toBeLessThan(40);
  expect(groups.reduce((sum, { solids }) => sum + solids.length, 0)).toBe(COUNT);
  expect(groups.every(({ edges, receiveShadow, castShadow }) => edges && receiveShadow && castShadow)).toBe(true);

  // Lines that hide none of each other look the same in any order.
  expect(groups.every(({ edges }) => edges?.material.depthWrite === false)).toBe(true);

  nativeRoot.updateMatrixWorld(true);
  const found = () => under(1000, 1000).intersectObject(nativeRoot, true).map((hit) => find.hitElementId(hit));
  expect(new Set(found())).toEqual(new Set(["p130"]));
  const index = new ColliderSpatialIndex();
  index.rebuild([nativeRoot]);
  expect(index.size()).toBe(COUNT);

  const back = find.hidePartForPreview("p130");
  expect(found()).toEqual([]);
  for (const restore of back) restore();
  expect(new Set(found())).toEqual(new Set(["p130"]));

  await view.selectElement(asElementId("p130"));
  const box = await view.selectedBoxMm();
  expect([box?.min.x, box?.max.x, box?.min.y, box?.max.y].map((mm) => Math.round(mm ?? NaN))).toEqual([940, 1060, 960, 1040]);

  // Drawing again lets go of the old groups and draws as many.
  view.setAuthored({ ...model });
  expect(nativeRoot.children).toHaveLength(groups.length);
});

it("keeps every other piece in its order when one goes", () => {
  const order = (model: ReturnType<typeof building>) => {
    const { view, nativeRoot } = viewer();
    view.setAuthored(model);
    return nativeRoot.children.map((child) => (child instanceof SolidBatch ? child.solids.map((s) => s.elementId) : [])).filter((ids) => ids.length);
  };
  const model = building();
  const { p0: gone, ...elements } = model.elements;
  expect(gone).toBeDefined();
  expect(order({ ...model, elements })).toEqual(order(model).map((ids) => ids.filter((id) => id !== "p0")));
});

it.each([10, 60])("works out only the edited shape's outline after an edit, with %i different floors among the groups", (count) => {
  const drawn = twoLevels("one-floor");
  drawn.ok({ type: "create_element", elementId: "floor", kind: "slab", levelId: "L1", size: { thicknessMm: 150 },
    placement: { kind: "area", outline: [{ x: 0, y: 0 }, { x: 1000, y: 0 }, { x: 0, y: 1000 }] } });
  const like = drawn.head.elements[asElementId("floor")];
  if (like?.kind !== "slab") throw new Error("a floor should be drawn");
  const floor = (i: number, size: number): Record<string, BimElement> => {
    const id = asElementId(`f${i}`), x = i * 5000;
    return { [id]: { ...like, id, outline: [{ x, y: -9000 }, { x: x + size, y: -9000 }, { x: x + 1000, y: -7000 }] } };
  };
  const worked = jest.spyOn(featureEdges, "cleanEdgesGeometry");
  try {
    const { view, nativeRoot } = viewer();
    const model = building();
    const floors = Object.fromEntries(Array.from({ length: count }, (_, i) => Object.entries(floor(i, 3000 + i))).flat());
    const elements = { ...model.elements, ...floors };
    const outlined = (next: typeof elements) => {
      worked.mockClear();
      view.setAuthored({ ...model, elements: next });
      return worked.mock.calls.length;
    };
    // Each floor's, and one for all the brackets.
    expect(outlined(elements)).toBe(count + 1);
    const grouped = nativeRoot.children.flatMap((child) => (child instanceof SolidBatch ? child.solids.map((s) => s.elementId) : []));
    expect(grouped).toHaveLength(COUNT + count);

    const edited = { ...elements, ...floor(3, 2000) };
    expect(outlined(edited)).toBe(1);
    const { p7: gone, ...fewer } = edited;
    expect(gone).toBeDefined();
    expect(outlined(fewer)).toBe(0);
  } finally {
    worked.mockRestore();
  }
});

/** Everything the scene shows, in order, as plain values. */
function picture(root: THREE.Group) {
  const numbers = (shape: THREE.BufferGeometry) => Object.values(shape.attributes).map((attribute) => Array.from(attribute.array).reduce((sum, value) => Math.imul(sum, 31) + Math.round(value * 1e4), 7));
  return root.children.map((child) => {
    const lines = child.children.map((line) => (line instanceof THREE.LineSegments ? numbers(line.geometry as THREE.BufferGeometry) : []));
    if (child instanceof SolidBatch) return { at: child.matrix.toArray(), lines, pieces: child.solids.map((s, i) => [s.elementId, child.getVisibleAt(i), child.getMatrixAt(i, new THREE.Matrix4()).toArray(), numbers(child.shapeOf(i))]) };
    return { at: child.matrix.toArray(), lines, id: child.userData.elementId as string, shown: child.visible, shape: child instanceof THREE.Mesh ? numbers(child.geometry as THREE.BufferGeometry) : [] };
  });
}

it.each([100, 10_000])("makes only what an edit touches in a model of %i parts, and shows what a fresh page shows", (count) => {
  const { view, nativeRoot, find } = viewer();
  const w = twoLevels("walls");
  w.ok({ type: "create_element", elementId: "wall", kind: "wall", levelId: "L1", placement: { kind: "line", start: { x: 0, y: -4000 }, end: { x: 6000, y: -4000 } } });
  const start = building(count);
  const elements: Record<string, BimElement> = { ...start.elements, ...w.head.elements };
  const show = (next: typeof elements) => {
    const before = new Set(nativeRoot.children);
    const freed = jest.fn();
    for (const child of before) if (child instanceof THREE.Mesh) (child.geometry as THREE.BufferGeometry).addEventListener("dispose", freed);
    view.setAuthored({ ...start, elements: next });
    const made = nativeRoot.children.filter((child) => !before.has(child));
    const after = new Set(nativeRoot.children);
    const pieces = made.reduce((sum, child) => sum + (child instanceof SolidBatch ? child.solids.length : 1), 0);
    return { made: made.length, pieces, gone: [...before].filter((child) => !after.has(child)).length, freed: freed.mock.calls.length };
  };
  const moved = (id: string, x: number, y: number) => {
    const part = elements[id];
    if (part?.kind !== "part") throw new Error("a part should stand there");
    return { [id]: { ...part, version: part.version + 1, position: { x, y } } };
  };
  const whole = show(elements);
  expect(whole.made).toBe(nativeRoot.children.length);
  // The wall is worked out again at every edit, and comes out the same.
  expect(JSON.stringify(picture(nativeRoot))).toContain('"wall"');
  expect(show({ ...elements })).toEqual({ made: 0, pieces: 0, gone: 0, freed: 0 });

  // From one end of the building to the other: at most the group it leaves and the one it joins, which may be full and split in four.
  const next = { ...elements, ...moved("p5", 20_000, 700) };
  find.hidePartForPreview("p6");
  const edit = show(next);
  expect(edit.made).toBeLessThanOrEqual(5);
  expect(edit.pieces).toBeLessThanOrEqual(2 * 257);
  // Parts drawn alone share their shape, so it stays on the graphics card for the others.
  // A group says it twice, once for itself.
  expect(edit.freed).toBe(count === 100 ? 0 : 2 * edit.gone);
  const { p7: taken, ...fewer } = next;
  expect(taken).toBeDefined();
  expect(show(fewer).pieces).toBeLessThanOrEqual(256);
  // A whole building drawn from nothing looks just like it, with what a preview had hidden back in sight.
  const fresh = viewer();
  fresh.view.setAuthored({ ...start, elements: fewer });
  expect(picture(nativeRoot)).toEqual(picture(fresh.nativeRoot));
  // Undo.
  expect(show(next).pieces).toBeLessThanOrEqual(257);
  expect(show(elements).pieces).toBeLessThanOrEqual(2 * 257);
});

it("takes a new finish, and an edit that only changes one number of a wall", () => {
  const { view, nativeRoot } = viewer();
  const w = twoLevels("wall");
  w.ok({ type: "create_element", elementId: "wall", kind: "wall", levelId: "L1", placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } } });
  view.setAuthored(w.head);
  const [first] = nativeRoot.children;
  view.setAuthored({ ...w.head });
  expect(nativeRoot.children[0]).toBe(first);
  const blue = new THREE.MeshStandardMaterial({ color: "blue" });
  Object.assign(view, { material: () => blue });
  view.setAuthored({ ...w.head });
  const [painted] = nativeRoot.children;
  expect(painted instanceof THREE.Mesh && painted.material).toBe(blue);
  const wall = w.head.elements[asElementId("wall")];
  if (wall?.kind !== "wall") throw new Error("a wall should be drawn");
  view.setAuthored({ ...w.head, elements: { ...w.head.elements, wall: { ...wall, end: { x: 6001, y: 0 } } } });
  expect(nativeRoot.children[0]).not.toBe(painted);
});

it("draws them one by one where groups are turned off", () => {
  const { view, nativeRoot } = viewer({ groupSolids: false });
  view.setAuthored(building());
  expect(nativeRoot.children).toHaveLength(COUNT);
  expect(nativeRoot.children.some((child) => child instanceof THREE.BatchedMesh)).toBe(false);
});

/** The browser's reader of files, which the GLB exporter needs and Node lacks. */
class Reader {
  result: string | ArrayBuffer | null = null;
  onloadend: (() => void) | null = null;
  readAsDataURL(blob: Blob): void {
    void blob.arrayBuffer().then((bytes) => {
      this.result = `data:${blob.type};base64,${Buffer.from(bytes).toString("base64")}`;
      this.onloadend?.();
    });
  }
}

it("writes a group into a GLB file as the parts it holds, and leaves the scene as it was", async () => {
  const shape = new THREE.BoxGeometry();
  const solids = ["a", "b", "c"].map((id, i) => ({ elementId: asElementId(id), version: 1, group: "furnishing" as const, shape: "mesh" as const, center: [i * 3, 0, 0] as const, size: [1, 1, 1] as const, yaw: 0 }));
  const pieces = solids.map((s) => ({ solid: { ...s, center: [...s.center] as [number, number, number], size: [1, 1, 1] as [number, number, number] }, shape, edges: new THREE.EdgesGeometry(shape), matrix: new THREE.Matrix4().makeTranslation(...s.center) }));
  const batch = new SolidBatch(pieces, new THREE.MeshStandardMaterial(), new THREE.LineBasicMaterial());
  const scene = new THREE.Scene();
  scene.add(batch);
  const had = Object.getOwnPropertyDescriptor(globalThis, "FileReader");
  Object.defineProperty(globalThis, "FileReader", { value: Reader, configurable: true });
  const file = await exportThreeSceneToGlb(scene, { binary: false }).finally(() => {
    if (had) Object.defineProperty(globalThis, "FileReader", had);
    else Reflect.deleteProperty(globalThis, "FileReader");
  });
  const { nodes } = JSON.parse(new TextDecoder().decode(file)) as { nodes: { extras?: { elementId?: string }; matrix?: number[] }[] };
  expect(nodes.flatMap(({ extras, matrix }) => (extras?.elementId ? [[extras.elementId, matrix?.[12] ?? 0]] : []))).toEqual([["a", 0], ["b", 3], ["c", 6]]);
  expect(scene.children).toEqual([batch]);
  expect(batch.visible).toBe(true);
});
