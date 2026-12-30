/**
 * @jest-environment node
 *
 * Looking inside in a building big enough for its solids to be drawn in
 * groups: only what is opened leaves its group, what is behind the hole is
 * still drawn there, and closing gives back exactly what was drawn.
 */
import * as THREE from "three";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { asElementId, elementValues, type BimElement, type InsideWindow } from "@permitzip/bim-kernel";
import { KeptDraws } from "../src/kept-draws";
import { DEFAULT_ELEVATIONS } from "../src/native-geometry";
import { SolidBatch } from "../src/solid-batch";
import { ModelViewer3D } from "../src/viewer";
import { ViewerPalette } from "../src/viewer-colors";
import { WalkInside, type InsideSpot, type OpenedDrawing } from "../src/walk-inside";
import { boxes, setUpYards } from "./load-yard";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";

installFirstPartyAddOns();
setUpYards();
beforeAll(() => { Object.defineProperty(globalThis, "window", { value: new EventTarget(), configurable: true }); });

const RACK = boxes("Rack", Array.from({ length: 4100 }, (_, i) => [[(i % 64) * 60, Math.floor(i / 64) * 60, 20], [40, 40, 40]] as const));

/** Two joined walls with a pipe in one, a floor beside another floor, a pipe under the first, and a rack of 4,100 boxes. */
function building(farMm = 0) {
  const m = twoLevels("inside-grouped");
  const wall = (id: string, start: { x: number; y: number }, end: { x: number; y: number }) =>
    m.ok({ type: "create_element", elementId: id, kind: "wall", levelId: "L1", size: { thicknessMm: 200, heightMm: 3000 }, placement: { kind: "line", start: { x: start.x + farMm, y: start.y }, end: { x: end.x + farMm, y: end.y } } });
  wall("w", { x: 0, y: 0 }, { x: 4000, y: 0 });
  wall("beside", { x: 4000, y: 0 }, { x: 4000, y: 4000 });
  for (const [id, x] of [["floor", 0], ["floor-beside", 5000]] as const) {
    m.ok({ type: "create_element", elementId: id, kind: "slab", levelId: "L1", size: { thicknessMm: 150 }, placement: { kind: "area", outline: [{ x, y: -4000 }, { x: x + 4000, y: -4000 }, { x: x + 4000, y: -500 }, { x, y: -500 }] } });
  }
  const pipe = (idPrefix: string, y: number, elevationMm: number) =>
    m.ok({ type: "route_run", idPrefix, levelId: "L1", domain: "pipe", size: { shape: "pipe", nominalMm: 50, material: "copper" }, elevationMm, system: { id: "cw", kind: "domestic_cold_water", name: "CW" }, points: [{ x: 500, y }, { x: 3500, y }] });
  pipe("in-wall", 0, 1500);
  pipe("under-floor", -2000, -600);
  const core = { version: 1, authoredRev: {} };
  const rack = [
    { ...core, id: "rack-type", kind: "part_type", definition: RACK },
    { ...core, id: "rack", kind: "part", typeId: "rack-type", levelId: "L1", partition: { level: "L1" }, position: { x: 20_000, y: 20_000 }, offsetMm: 0, rotationDeg: 0, mark: "", values: {} },
  ] as unknown as BimElement[];
  return { ...m.head, elements: { ...m.head.elements, ...Object.fromEntries(rack.map((el) => [el.id, el])) } };
}

function viewer(farMm = 0) {
  const view = Object.create(ModelViewer3D.prototype) as ModelViewer3D;
  const nativeRoot = new THREE.Group();
  const noop = () => undefined;
  const material = new THREE.MeshStandardMaterial({ side: THREE.DoubleSide });
  Object.assign(view, {
    nativeRoot, selectedRoot: new THREE.Group(), groupRoot: new THREE.Group(), travelGhostRoot: new THREE.Group(), mode: "3d",
    keptDraws: new KeptDraws(), solidsById: new Map(), nativeEntries: [], nativeEntriesByElement: new Map(), piecesByElement: new Map(), materials: new Map(),
    material: () => material, palette: new ViewerPalette(), referencePickRoot: new THREE.Group(),
    elevations: DEFAULT_ELEVATIONS, hiddenGroups: new Set(), hiddenElements: new Set(), fragments: { update: noop },
    markPlanFootprintsStale: noop, drawHighlight: noop, drawPlanSymbols: noop, drawCadUnderlays: noop, invalidateShadows: noop, refreshOrbitFallback: noop,
  });
  const model = building(farMm);
  view.setAuthored(model);
  nativeRoot.updateMatrixWorld(true);
  const own = view as unknown as {
    openDrawing(id: string): OpenedDrawing | null; modelNear(at: THREE.Vector3, reach: number): { drawn: string[]; unseen: string[] }; hitElementId(hit: THREE.Intersection): string | null;
  };
  const spot: { now: InsideSpot | null } = { now: null };
  const near: string[][] = [];
  const inside = new WalkInside({
    scene: new THREE.Scene(), aim: () => spot.now, inModel: (ask) => ask(model), open: (id) => own.openDrawing(asElementId(id)), stand: () => noop, material: () => material, looks: () => [], ready: () => true,
    near: (at, reach) => { const found = own.modelNear(at, reach); near.push(found.drawn); return found; },
  });
  inside.start();
  Object.assign(view, { walkInside: inside });
  /** Move the rack, far from everything looked into, and draw the building again. */
  const editElsewhere = () => {
    const rack = model.elements[asElementId("rack")];
    if (rack?.kind !== "part") throw new Error("a rack should be placed");
    view.setAuthored({ ...model, elements: { ...model.elements, [rack.id]: { ...rack, position: { x: 21_000, y: 20_000 } } } });
    nativeRoot.updateMatrixWorld(true);
  };
  /** What draws an element: a level's joined walls, or the group it is a piece of. */
  const drawnBy = (id: string) => nativeRoot.children.find((child) => (child instanceof SolidBatch
    ? child.solids.some((solid) => solid.elementId === asElementId(id))
    : child.userData.group === "wall" && id === "w"));
  const numbersOf = (id: string) => {
    const drawn = drawnBy(id);
    if (drawn instanceof SolidBatch) return [drawn.solids.map((_, piece) => drawn.getVisibleAt(piece))];
    return drawn ? [drawn, ...drawn.children].flatMap((one) => (one instanceof THREE.Mesh || one instanceof THREE.LineSegments
      ? [one.geometry.index, one.geometry.getAttribute("position")].map((held: THREE.BufferAttribute | null) => held && Array.from(held.array)) : [])) : [];
  };
  const groups = nativeRoot.children.filter((child): child is SolidBatch => child instanceof SolidBatch);
  /** Everything the building's own drawing holds, as numbers. */
  const numbers = () => nativeRoot.children.flatMap((child): unknown[] => {
    if (child instanceof SolidBatch) return [child.solids.map((_, piece) => child.getVisibleAt(piece))];
    return [child.visible, ...[child, ...child.children].flatMap((one) => (one instanceof THREE.Mesh || one instanceof THREE.LineSegments
      ? [one.geometry.index, one.geometry.getAttribute("position")].map((held: THREE.BufferAttribute | null) => held && Array.from(held.array)) : []))];
  });
  /** What a look along `way` meets first in the building's own drawing. */
  const meets = (at: THREE.Vector3, way: THREE.Vector3) => {
    const [hit] = new THREE.Raycaster(at.clone().addScaledVector(way, -1), way).intersectObject(nativeRoot, true).filter((one) => one.object instanceof THREE.Mesh);
    return hit ? own.hitElementId(hit) : null;
  };
  const key = (type: "keydown" | "keyup") => window.dispatchEvent(Object.assign(new Event(type), { code: "Digit3" }));
  const open = (at: THREE.Vector3, way: THREE.Vector3): InsideWindow | undefined => {
    spot.now = { at, way };
    key("keydown");
    // What it needs is built in one frame and drawn in the next.
    inside.step(at);
    inside.step(at);
    return inside.view()?.window;
  };
  const close = () => { key("keyup"); inside.step(new THREE.Vector3()); };
  /** The triangles of what is drawn in place of the opened element that lie across the middle of the hole. */
  const cutMeets = (at: THREE.Vector3, way: THREE.Vector3) => {
    const ray = new THREE.Ray(at.clone().addScaledVector(way, -1), way);
    return inside.group.children.some((child) => {
      if (!(child instanceof THREE.Mesh)) return false;
      const p = (child.geometry as THREE.BufferGeometry).getAttribute("position");
      const corners = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()] as const;
      for (let i = 0; i < (p?.count ?? 0); i += 3) {
        corners.forEach((corner, k) => corner.fromBufferAttribute(p, i + k).add(child.position));
        const hit = ray.intersectTriangle(...corners, false, new THREE.Vector3());
        if (hit && Math.abs(hit.distanceTo(at)) < 0.01) return true;
      }
      return false;
    });
  };
  return { model, own, nativeRoot, groups, numbers, meets, open, close, cutMeets, near, inside, editElsewhere, drawnBy, numbersOf };
}

const IN_WALL = { at: new THREE.Vector3(2, 1.5, 0.1), way: new THREE.Vector3(0, 0, -1) };
const DOWN = { at: new THREE.Vector3(2, 0, 2), way: new THREE.Vector3(0, -1, 0) };

it("opens one of a level's joined walls onto a pipe drawn in a group, and gives back every number", () => {
  const { model, groups, numbers, meets, open, close, cutMeets, near } = viewer();
  expect(groups.reduce((sum, { solids }) => sum + solids.length, 0)).toBeGreaterThan(4000);
  const before = numbers();
  const pipe = groups.flatMap(({ solids }) => solids).find((s) => s.elementId.startsWith("in-wall"))?.elementId;
  expect(pipe).toBeDefined();
  expect(meets(IN_WALL.at, IN_WALL.way)).toBe("w");

  const window = open(IN_WALL.at, IN_WALL.way);
  expect(window).toMatchObject({ opened: [{ elementId: "w" }], under: { elementId: pipe }, inside: [pipe] });
  // The wall's own triangles are gone from the shared mesh, the cut copy has its hole there, and the pipe is what is seen in it.
  expect(meets(IN_WALL.at, IN_WALL.way)).toBe(pipe);
  expect(cutMeets(IN_WALL.at, IN_WALL.way)).toBe(false);
  expect(cutMeets(new THREE.Vector3(2.5, 1.5, 0.1), IN_WALL.way)).toBe(false);
  expect(cutMeets(new THREE.Vector3(2, 2, 0.1), IN_WALL.way)).toBe(false);
  expect(cutMeets(new THREE.Vector3(1, 1.5, 0.1), IN_WALL.way)).toBe(true);
  expect(meets(new THREE.Vector3(3.9, 1.5, -2), new THREE.Vector3(1, 0, 0))).toBe("beside");
  // Only what stands near was asked about.
  expect(near.length).toBeGreaterThan(0);
  for (const asked of near) {
    expect(asked).not.toContain("rack");
    expect(asked.length).toBeLessThan(elementValues(model.elements).length);
  }

  close();
  expect(numbers()).toEqual(before);
  expect(meets(IN_WALL.at, IN_WALL.way)).toBe("w");
});

it.each([0, 100_000_000])("draws an opened wall where it stood, to a tenth of a millimetre, with its finish in the same place, %d mm from the site's zero", (farMm) => {
  const { own, nativeRoot } = viewer(farMm);
  // Every corner with its texture place, however the triangles are listed.
  const corners = (meshes: readonly THREE.Mesh[], only?: string) => meshes.flatMap((mesh) => {
    const geometry = mesh.geometry as THREE.BufferGeometry, p = geometry.getAttribute("position"), uv = geometry.getAttribute("uv");
    const found: number[][] = [];
    for (let i = 0; i < (geometry.index?.count ?? p.count); i++) {
      if (only && own.hitElementId({ object: mesh, faceIndex: Math.floor(i / 3) } as unknown as THREE.Intersection) !== only) continue;
      const at = geometry.index?.getX(i) ?? i;
      found.push([p.getX(at) + mesh.position.x, p.getY(at) + mesh.position.y, p.getZ(at) + mesh.position.z, uv.getX(at), uv.getY(at)]);
    }
    return found;
  });
  const joined = nativeRoot.children.filter((child): child is THREE.Mesh => child instanceof THREE.Mesh && child.userData.group === "wall");
  const stood = corners(joined, "w");
  expect(stood.length).toBeGreaterThan(30);
  const opened = own.openDrawing("w");
  const drawn = corners((opened?.shapes ?? []).map(({ source, material }) => {
    const mesh = new THREE.Mesh(source.cut([]), material);
    mesh.position.copy(source.origin);
    return mesh;
  }));
  expect(drawn).toHaveLength(stood.length);
  const off = drawn.map((corner, i) => Math.max(...corner.map((value, k) => Math.abs(value - (stood[i]?.[k] ?? Infinity)))));
  expect(Math.max(...off)).toBeLessThan(1e-4);
});

it("opens a floor that is itself one piece of a group, and leaves the floor beside it", () => {
  const { groups, numbers, meets, open, close, cutMeets } = viewer();
  const holds = (id: string) => groups.some(({ solids }) => solids.some((s) => s.elementId === asElementId(id)));
  expect([holds("floor"), holds("floor-beside")]).toEqual([true, true]);
  const before = numbers();
  expect(meets(DOWN.at, DOWN.way)).toBe("floor");
  const window = open(DOWN.at, DOWN.way);
  expect(window).toMatchObject({ opened: [{ elementId: "floor" }], through: true });
  expect(window?.under?.elementId).toMatch(/^under-floor/);
  expect(meets(DOWN.at, DOWN.way)).toMatch(/^under-floor/);
  expect(cutMeets(DOWN.at, DOWN.way)).toBe(false);
  expect(cutMeets(new THREE.Vector3(2.5, 0, 2), DOWN.way)).toBe(false);
  expect(cutMeets(new THREE.Vector3(2, 0, 2.5), DOWN.way)).toBe(false);
  expect(cutMeets(new THREE.Vector3(1, 0, 2), DOWN.way)).toBe(true);
  expect(meets(new THREE.Vector3(7, 0, 2), DOWN.way)).toBe("floor-beside");
  close();
  expect(numbers()).toEqual(before);
});

it.each([["w", IN_WALL], ["floor", DOWN]] as const)("keeps %s open through an edit elsewhere that leaves its mesh standing, and shows it whole when it shuts", (id, { at, way }) => {
  for (const shut of ["let go", "leave the walk"]) {
    const { inside, meets, open, close, cutMeets, editElsewhere, drawnBy, numbersOf } = viewer();
    const before = numbersOf(id), standing = drawnBy(id);
    expect(before.flat().length).toBeGreaterThan(0);
    const aside = at.clone().setX(1);
    open(at, way);
    for (let edit = 0; edit < 2; edit++) {
      editElsewhere();
      // What was drawn before the edit is what draws it now, so what was taken out of it is still out of it.
      expect(drawnBy(id)).toBe(standing);
      expect(inside.view()?.window.opened).toMatchObject([{ elementId: id }]);
      expect(meets(at, way)).not.toBe(id);
      expect([cutMeets(at, way), cutMeets(aside, way)]).toEqual([false, true]);
    }
    if (shut === "let go") close();
    else inside.stop();
    expect(numbersOf(id)).toEqual(before);
    expect(meets(at, way)).toBe(id);
  }
});
