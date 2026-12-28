/**
 * @jest-environment node
 *
 * The forklift's loads in a building big enough for its solids to be drawn in
 * groups: one that is lifted leaves its group, and the others in it stay.
 */
import * as THREE from "three";
import { asElementId, partTypeDefinitionSchema, type ModelState } from "@permitzip/bim-kernel";
import type { GameWalkController } from "../src/game-walk";
import { interactionHit } from "../src/collider-index";
import { DEFAULT_ELEVATIONS } from "../src/native-geometry";
import { SolidBatch } from "../src/solid-batch";
import { ModelViewer3D } from "../src/viewer";
import { ViewerPalette } from "../src/viewer-colors";
import { KeptDraws } from "../src/kept-draws";
import { boxes, CRATE, PALLET, setUpYards, yard, type Drawing } from "./load-yard";

setUpYards();

/** Enough little boxes, out of the way, for the viewer to draw in groups.
 * Keep all 4,100 boxes at their original coordinates, in four-row sections
 * that can each be saved as a real part. The last section has four boxes. */
const BOX_COUNT = 4100, COLUMNS = 64, ROWS = 4, PER_SECTION = ROWS * COLUMNS;
const racks = Object.fromEntries(Array.from({ length: Math.ceil(BOX_COUNT / PER_SECTION) }, (_, section) => {
  const length = Math.min(PER_SECTION, BOX_COUNT - section * PER_SECTION);
  const type = boxes("Rack", Array.from({ length }, (_, i) => [[(i % COLUMNS) * 60, Math.floor(i / COLUMNS) * 60, 20], [40, 40, 40]] as const));
  return [`RACK-${section}`, { at: [20000, 20000 + section * ROWS * 60] as const, type: partTypeDefinitionSchema.parse(type) }] as const;
}));
const rackIds = Object.keys(racks).map(mark => mark.toLowerCase());

/** The yard as the viewer draws it. */
function viewer() {
  const view = Object.create(ModelViewer3D.prototype) as ModelViewer3D;
  const nativeRoot = new THREE.Group();
  const noop = () => undefined;
  const material = new THREE.MeshStandardMaterial({ side: THREE.DoubleSide });
  const inside = view as unknown as {
    hidePartForPreview(id: string): (() => void)[]; hitElementId(hit: THREE.Intersection): string | null;
    drawnNear(at: { x: number; z: number; reach: number }): Set<string>;
  };
  const drawnBy = (gameWalk: GameWalkController): Drawing => {
    Object.assign(view, {
      nativeRoot, gameWalk, selectedRoot: new THREE.Group(), groupRoot: new THREE.Group(), travelGhostRoot: new THREE.Group(), mode: "3d",
      nativeEntries: [], nativeEntriesByElement: new Map(), piecesByElement: new Map(), keptDraws: new KeptDraws(), solidsById: new Map(), materials: new Map(),
      material: () => material, palette: new ViewerPalette(), referencePickRoot: new THREE.Group(),
      elevations: DEFAULT_ELEVATIONS, hiddenGroups: new Set(), hiddenElements: new Set(), fragments: { update: noop },
      markPlanFootprintsStale: noop, drawHighlight: noop, drawPlanSymbols: noop, drawCadUnderlays: noop, invalidateShadows: noop, refreshOrbitFallback: noop,
    });
    return {
      root: nativeRoot,
      draw: (model: ModelState) => { view.setAuthored(model); nativeRoot.updateMatrixWorld(true); },
      hide: (id) => inside.hidePartForPreview(id),
      partIdOf: (hit) => { const owner = interactionHit(hit); return owner ? inside.hitElementId(owner) : null; },
      drawnNear: (x, z, reach) => inside.drawnNear({ x, z, reach }),
    };
  };
  /** Whether each of a part's pieces shows in its group. */
  const inGroups = (id: string) => nativeRoot.children.flatMap((child) => (child instanceof SolidBatch
    ? child.solids.flatMap(({ elementId }, piece) => (elementId === asElementId(id) ? [child.getVisibleAt(piece)] : [])) : []));
  return { drawnBy, inGroups, nativeRoot };
}

it.each([["shaped", PALLET, "mesh"], ["plain boxes", CRATE, "box"]] as const)("lifts a load drawn in a group, %s, and leaves the ones beside it", (_, type, shape) => {
  const { drawnBy, inGroups, nativeRoot } = viewer();
  const y = yard({ "LOAD-1": { at: [0, 4000], type }, "LOAD-2": { at: [2500, 4000], type }, "LOAD-3": { at: [-2500, 4000], type }, ...racks }, { drawnBy });
  const all = (id: string, shown: boolean) => { const pieces = inGroups(id); expect(pieces.length).toBeGreaterThan(0); expect(new Set(pieces)).toEqual(new Set([shown])); };
  const with1 = nativeRoot.children.flatMap((child) => (child instanceof SolidBatch && child.solids.some((s) => s.elementId === asElementId("load-1")) ? child.solids : []));
  expect(new Set(with1.map((s) => s.shape))).toEqual(new Set([shape]));
  // One of the loads beside it shares a group with it.
  expect(with1.some((s) => s.elementId === asElementId("load-2") || s.elementId === asElementId("load-3"))).toBe(true);
  /** What stands where the load was, at half its height. */
  const there = () => new Set(y.walk.collidersNear(0, -4, 0.3).flatMap((object) => {
    const hit = new THREE.Raycaster(new THREE.Vector3(0, 0.6, -2), new THREE.Vector3(0, 0, -1), 0, 2).intersectObject(object, false)[0];
    const owner = hit && interactionHit(hit);
    return owner?.object instanceof SolidBatch ? [owner.object.elementAt(owner.batchId)] : [];
  }));
  expect(rackIds.reduce((count, id) => count + inGroups(id).length, 0)).toBe(BOX_COUNT);
  all("load-1", true);
  expect(there()).toEqual(new Set(["load-1"]));

  y.to(2350);
  y.tick(1, "R");
  expect(y.name()).toContain("Forklift with LOAD-1");
  expect(y.drawn("load-1").z[0]).toBeGreaterThan(500);
  all("load-1", false);
  for (const other of ["load-2", "load-3", ...rackIds]) all(other, true);
  expect(there()).toEqual(new Set());

  // An edit elsewhere draws the groups again, and the load stays on the forks.
  y.change("load-2", { x: 3000 });
  y.tick(0.1);
  expect(y.drawn("load-1").z[0]).toBeGreaterThan(500);
  all("load-1", false);
  for (const other of ["load-2", "load-3", ...rackIds]) all(other, true);
  expect(there()).toEqual(new Set());

  y.leave();
  all("load-1", true);
});
