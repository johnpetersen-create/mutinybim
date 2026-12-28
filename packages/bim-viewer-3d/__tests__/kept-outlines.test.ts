/**
 * @jest-environment node
 *
 * Working out where a shape's edges are takes longer than everything else in a
 * redraw, so an edit does it only for what it touched, however large the building.
 */
import * as THREE from "three";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import * as edges from "../src/feature-edges";
import { DEFAULT_ELEVATIONS } from "../src/native-geometry";
import { ModelViewer3D } from "../src/viewer";
import { ViewerPalette } from "../src/viewer-colors";
import { KeptDraws } from "../src/kept-draws";

installFirstPartyAddOns();

function viewer() {
  const view = Object.create(ModelViewer3D.prototype) as ModelViewer3D;
  const nativeRoot = new THREE.Group();
  const noop = () => undefined;
  const material = new THREE.MeshStandardMaterial();
  Object.assign(view, {
    nativeRoot, selectedRoot: new THREE.Group(), groupRoot: new THREE.Group(), travelGhostRoot: new THREE.Group(), mode: "3d",
    nativeEntries: [], nativeEntriesByElement: new Map(), piecesByElement: new Map(), keptDraws: new KeptDraws(), solidsById: new Map(),
    material: () => material, palette: new ViewerPalette(), referencePickRoot: new THREE.Group(),
    elevations: DEFAULT_ELEVATIONS, hiddenGroups: new Set(), hiddenElements: new Set(), fragments: { update: noop },
    markPlanFootprintsStale: noop, drawHighlight: noop, drawPlanSymbols: noop, drawCadUnderlays: noop,
    invalidateShadows: noop, refreshOrbitFallback: noop,
  });
  /** Each body on screen with its outline. */
  const drawn = () => nativeRoot.children.flatMap((o) => {
    const [line] = o.children;
    return o instanceof THREE.Mesh && line instanceof THREE.LineSegments ? [{ body: o.geometry as THREE.BufferGeometry, line: line.geometry as THREE.BufferGeometry }] : [];
  });
  return { view, drawn };
}

/** Floors of `count` different shapes, and a corner of two walls. */
function building(count: number) {
  const m = twoLevels(`outlines-${count}`);
  for (let i = 0; i < count; i++) {
    const x = i * 5000;
    m.ok({ type: "create_element", elementId: `f${i}`, kind: "slab", levelId: "L1", size: { thicknessMm: 150 },
      placement: { kind: "area", outline: [{ x, y: 0 }, { x: x + 3000 + i, y: 0 }, { x: x + 1000, y: 2000 + i }] } });
  }
  const wall = (id: string, start: { x: number; y: number }, end: { x: number; y: number }) =>
    m.ok({ type: "create_element", elementId: id, kind: "wall", levelId: "L1", placement: { kind: "line", start, end }, size: { thicknessMm: 100, heightMm: 2700 } });
  wall("w0", { x: 0, y: -2000 }, { x: 4000, y: -2000 });
  wall("w1", { x: 4000, y: -2000 }, { x: 4000, y: -6000 });
  return { m, wall };
}

const lines = (geometry: THREE.BufferGeometry) => [...geometry.getAttribute("position").array];

test.each([10, 60])("after an edit to a building of %i shapes, only what it touched is outlined again", (count) => {
  const real = edges.cleanEdgesGeometry;
  // One element's outline, and one of many elements in a mesh.
  const both = [jest.spyOn(edges, "cleanEdgesGeometry"), jest.spyOn(edges, "ownedEdgesGeometry")];
  const worked = () => both.reduce((n, one) => n + one.mock.calls.length, 0);
  try {
    const { view, drawn } = viewer();
    const { m, wall } = building(count);
    view.setAuthored(m.head);
    expect(worked()).toBeGreaterThanOrEqual(count);
    const calls = (edit: () => void) => {
      for (const one of both) one.mockClear();
      edit();
      view.setAuthored(m.head);
      return worked();
    };
    // The walls of a level are one shape.
    expect(calls(() => wall("w2", { x: 0, y: -2000 }, { x: 0, y: -6000 }))).toBe(1);
    // The floor's that changed, and not the walls': they come out as they were.
    expect(calls(() => { m.ok({ type: "delete_elements", ids: ["f3"], policy: "cascade" }); m.ok({ type: "create_element", elementId: "f3", kind: "slab", levelId: "L1", size: { thicknessMm: 150 }, placement: { kind: "area", outline: [{ x: 0, y: 0 }, { x: 900, y: 0 }, { x: 0, y: 700 }] } }); })).toBe(1);
    expect(calls(() => m.ok({ type: "delete_elements", ids: ["f4"], policy: "cascade" }))).toBe(0);
    // Every line is where it would be if it had been worked out now.
    expect(drawn()).toHaveLength(count);
    for (const { body, line } of drawn()) expect(lines(line)).toEqual(lines(real(body, 30)));
  } finally {
    for (const one of both) one.mockRestore();
  }
});

test("a shape that only shared another's outline has its own once that one is gone", () => {
  const worked = jest.spyOn(edges, "cleanEdgesGeometry");
  try {
    const { view, drawn } = viewer();
    const m = twoLevels("outlines-shared");
    for (const [id, x] of [["one", 0], ["two", 9000]] as const) m.ok({ type: "create_element", elementId: id, kind: "slab", levelId: "L1", size: { thicknessMm: 150 }, placement: { kind: "area", outline: [{ x, y: 0 }, { x: x + 3000, y: 0 }, { x, y: 2000 }] } });
    view.setAuthored(m.head);
    const before = worked.mock.calls.length;
    m.ok({ type: "delete_elements", ids: ["one"], policy: "cascade" });
    view.setAuthored(m.head);
    expect(drawn()).toHaveLength(1);
    expect(worked).toHaveBeenCalledTimes(before);
  } finally {
    worked.mockRestore();
  }
});
