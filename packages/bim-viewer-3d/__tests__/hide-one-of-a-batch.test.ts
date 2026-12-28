// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Joined walls are drawn as one mesh per level. What takes an element out of
 * the drawing for a while (a preview, a window into a wall) takes one wall out
 * of that mesh, triangles and outline, and puts the same numbers back.
 */
import * as THREE from "three";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { asElementId } from "@permitzip/bim-kernel";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { ownedEdgesGeometry, SHARED_EDGE } from "../src/feature-edges";
import { KeptDraws } from "../src/kept-draws";
import { DEFAULT_ELEVATIONS } from "../src/native-geometry";
import { ModelViewer3D } from "../src/viewer";
import { ViewerPalette } from "../src/viewer-colors";

installFirstPartyAddOns();

const STRIPE = { width: 64, height: 32, marks: [{ kind: "path", points: [32, 2, 40, 28, 8, 12, 56, 12, 24, 28], closed: true, fill: "#ffcc00" }] };

/** A 6 m x 4 m room of joined walls, drawn without a WebGL context. */
function room(finish?: "painted") {
  const m = twoLevels("hide-one");
  const corners = [[0, 0], [6000, 0], [6000, 4000], [0, 4000]] as const;
  const values: Record<string, unknown> = {};
  if (finish) {
    m.ok({ type: "save_catalog_entry", entry: { type: "material", id: "project.striped", name: "Striped", category: "finish", color: "#cccccc", textures: { paint: { color: STRIPE }, tileWidthMm: 300 } } });
    values["material.id"] = "project.striped";
  }
  corners.forEach(([x, y], i) => {
    const [ex, ey] = corners[(i + 1) % 4] ?? [0, 0];
    m.ok({ type: "create_element", elementId: `w${i}`, kind: "wall", levelId: "L1", ...(finish ? { values } : {}), size: { thicknessMm: 200, heightMm: 3000 }, placement: { kind: "line", start: { x, y }, end: { x: ex, y: ey } } });
  });
  const view = Object.create(ModelViewer3D.prototype) as ModelViewer3D;
  const nativeRoot = new THREE.Group();
  const noop = () => undefined;
  const material = new THREE.MeshStandardMaterial();
  Object.assign(view, {
    nativeRoot, selectedRoot: new THREE.Group(), groupRoot: new THREE.Group(), travelGhostRoot: new THREE.Group(), mode: "3d",
    keptDraws: new KeptDraws(), solidsById: new Map(), nativeEntries: [], nativeEntriesByElement: new Map(), piecesByElement: new Map(),
    material: () => material, palette: new ViewerPalette(), referencePickRoot: new THREE.Group(),
    elevations: DEFAULT_ELEVATIONS, hiddenGroups: new Set(), hiddenElements: new Set(), fragments: { update: noop },
    markPlanFootprintsStale: noop, drawHighlight: noop, drawPlanSymbols: noop, drawCadUnderlays: noop,
    invalidateShadows: noop, refreshOrbitFallback: noop,
  });
  view.setAuthored(m.head);
  const [mesh] = nativeRoot.children;
  if (!(mesh instanceof THREE.Mesh) || nativeRoot.children.length !== 1) throw new Error("the room isn't one mesh");
  const lines = mesh.children[0];
  if (!(lines instanceof THREE.LineSegments)) throw new Error("no outline");
  const hide = (id: string) => (view as unknown as { hidePartForPreview(id: string): (() => void)[] }).hidePartForPreview(asElementId(id));
  const numbers = () => [mesh, lines].flatMap(({ geometry }) => [geometry.getIndex(), geometry.getAttribute("position")]).map((held) => held && Array.from((held as THREE.BufferAttribute).array));
  /** From inside the room, at the middle of the wall this way. */
  const meets = (x: number, z: number) => new THREE.Raycaster(new THREE.Vector3(3, 1.5, -2), new THREE.Vector3(x, 0, z)).intersectObject(mesh, false).length > 0;
  /** Whether an outline runs along the inside foot of the south (y = 100) or north (y = 3900) wall. */
  const foot = (y: number) => {
    const p = lines.geometry.getAttribute("position");
    for (let i = 0; i < p.count; i += 2) if ([i, i + 1].every((k) => Math.abs(p.getY(k)) < 1e-4 && Math.abs(p.getZ(k) + y / 1000) < 1e-4) && Math.abs(p.getX(i) - p.getX(i + 1)) > 5) return true;
    return false;
  };
  return { mesh, nativeRoot, hide, numbers, meets, foot };
}

it.each([undefined, "painted"] as const)("takes one joined wall and its lines out of the level's mesh, and puts back what was there (%s)", (finish) => {
  const { mesh, nativeRoot, hide, numbers, meets, foot } = room(finish);
  const before = numbers();
  const { geometry } = mesh;
  // South is toward +z in the scene.
  expect([meets(0, 1), meets(0, -1), foot(100), foot(3900)]).toEqual([true, true, true, true]);

  const restore = hide("w0");
  expect([meets(0, 1), meets(0, -1), foot(100), foot(3900)]).toEqual([false, true, false, true]);
  // The mesh is the one that was drawn, and only this wall's share goes to the graphics card again.
  expect(nativeRoot.children).toEqual([mesh]);
  expect(mesh.geometry).toBe(geometry);
  const index = geometry.getIndex();
  expect(index?.updateRanges.reduce((n: number, r: { readonly count: number }) => n + r.count, 0)).toBeLessThan((index?.count ?? 0) / 2);

  for (const show of restore) show();
  expect(numbers()).toEqual(before);
});

it("has nothing to take out the second time, so two takers can't put back a wall that is gone", () => {
  const { hide, numbers } = room();
  const before = numbers();
  const first = hide("w0");
  expect(hide("w0")).toEqual([]);
  // Two walls of one mesh, given back in the other order.
  const second = hide("w1");
  for (const show of [...first, ...second]) show();
  expect(numbers()).toEqual(before);
});

it("knows whose each line of a shared outline is, and leaves one two owners meet at to neither", () => {
  // Two squares side by side at a right angle, sharing the edge x = 1.
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 1, 0, 1, 1, 1, 1], 3));
  g.setIndex([0, 1, 2, 0, 2, 3, 1, 4, 5, 1, 5, 2]);
  const { geometry, owners } = ownedEdgesGeometry(g, [0, 0, 1, 1]);
  expect(geometry.getAttribute("position").count / 2).toBe(owners.length);
  expect([...owners].sort()).toEqual([SHARED_EDGE, 0, 0, 0, 1, 1, 1].sort());
});
