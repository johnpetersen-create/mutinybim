/**
 * @jest-environment node
 *
 * A plant described as a stack of drums is drawn as one crown wherever its
 * leaves aren't, from its material alone: a stored model isn't touched.
 */
import * as THREE from "three";
import { asElementId, type BimElement, type ModelState, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { SITE_LAYOUT_PART_TYPES } from "@permitzip/bim-pack-civil";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { withCrowns } from "../src/crowns";
import * as devices from "../src/device-profile";
import { KeptDraws } from "../src/kept-draws";
import { DEFAULT_ELEVATIONS, modelSolids, type Solid } from "../src/native-geometry";
import { ModelViewer3D } from "../src/viewer";
import { ViewerPalette } from "../src/viewer-colors";

installFirstPartyAddOns();

const { deciduousTree, evergreenTree, shrubMass, bollard } = SITE_LAYOUT_PART_TYPES;
const DRUM_TRIANGLES = 48;

/** The solids of parts of `definition`, one for each place. */
function drawn(definition: PartTypeDefinition, places: readonly Place[] = [{ x: 0, y: 0 }], withThese: ModelState["elements"] = {}): Solid[][] {
  const { model, ids } = planted(definition, places, withThese), all = withCrowns(modelSolids(model), model.elements);
  return ids.map((id) => all.filter((s) => s.elementId === id));
}

type Place = { readonly x: number; readonly y: number; readonly rotationDeg?: number };
function planted(definition: PartTypeDefinition, places: readonly Place[], withThese: ModelState["elements"] = {}) {
  const m = twoLevels("crowns"), core = { version: 1, authoredRev: {} };
  const type = { ...core, id: "kind", kind: "part_type", definition };
  const parts = places.map(({ x, y, rotationDeg = 0 }, i) => ({ ...core, id: `p${i}`, kind: "part", typeId: "kind", levelId: "L1", partition: { level: "L1" }, position: { x, y }, offsetMm: 0, rotationDeg, mark: "", values: {} }));
  const model: ModelState = { ...m.head, elements: { ...m.head.elements, ...withThese, ...Object.fromEntries([type, ...parts].map((el) => [el.id, el as unknown as BimElement])) } };
  return { model, ids: parts.map(({ id }) => asElementId(id)) };
}

const crownIn = (solids: readonly Solid[] | undefined) => {
  const crowns = (solids ?? []).filter((s) => s.shape === "mesh");
  const [crown] = crowns;
  if (crowns.length !== 1 || !crown?.mesh) throw new Error(`${crowns.length} crowns`);
  return { crown, mesh: crown.mesh };
};

/** The box of the drums that a definition's crown is made of, metres from its foot: x, up, z. */
function drumsBox({ geometry }: PartTypeDefinition) {
  const drums = geometry.flatMap((p) => (p.kind === "cylinder" && Number(p.height) < 5 * Number(p.radius) ? [{ at: p.center.map(Number), r: Number(p.radius), h: Number(p.height) }] : []));
  const span = (of: number, half: (d: { r: number; h: number }) => number) => [Math.min(...drums.map((d) => (d.at[of] ?? 0) - half(d))) / 1000, Math.max(...drums.map((d) => (d.at[of] ?? 0) + half(d))) / 1000] as const;
  const y = span(1, (d) => d.r);
  return { count: drums.length, box: [span(0, (d) => d.r), span(2, (d) => d.h / 2), [-y[1], -y[0]]] as const };
}

/** The shrub, of only these drums: how wide, and from where to where up, millimetres. */
function ofDrums(...drums: readonly (readonly [radius: number, low: number, high: number])[]): PartTypeDefinition {
  const drum = shrubMass.geometry.find((p) => p.kind === "cylinder");
  if (drum?.kind !== "cylinder") throw new Error("the shrub has no drum");
  return { ...shrubMass, geometry: drums.map(([radius, low, high], i) => ({ ...drum, id: `drum-${i}`, center: [0, 0, (low + high) / 2], radius, height: high - low })) } as PartTypeDefinition;
}

it.each([
  ["shade tree", deciduousTree], ["evergreen", evergreenTree], ["shrub", shrubMass],
  ["shrub of two drums", ofDrums([400, 0, 300], [300, 300, 600])], ["small fir of two drums", ofDrums([400, 0, 300], [100, 300, 700])], ["fir of three", ofDrums([400, 0, 300], [250, 300, 600], [100, 600, 900])],
] as const)("draws a %s as one closed crown in the box of its drums, with no more triangles", (_name, definition) => {
  const { crown, mesh: { positions, indices } } = crownIn(drawn(definition)[0]);
  const { count, box } = drumsBox(definition);
  expect(count).toBeGreaterThan(1);
  expect(indices.length / 3).toBeLessThanOrEqual(count * DRUM_TRIANGLES);
  box.forEach(([from, to], axis) => {
    const all = [...positions].filter((_, i) => i % 3 === axis).map((v) => v + (crown.center[axis] ?? 0));
    expect(Math.min(...all)).toBeCloseTo(from, 3);
    expect(Math.max(...all)).toBeCloseTo(to, 3);
  });
  // Closed, and seen from outside: every side of a triangle is met once the other way, and the volume is positive.
  const sides = new Set<string>();
  let volume = 0;
  for (let i = 0; i < indices.length; i += 3) {
    const [a, b, c] = [indices[i] ?? 0, indices[i + 1] ?? 0, indices[i + 2] ?? 0];
    for (const [p, q] of [[a, b], [b, c], [c, a]]) sides.add(`${p}>${q}`);
    const [ax, ay, az, bx, by, bz, cx, cy, cz] = [a, b, c].flatMap((v) => [...positions.subarray(v * 3, v * 3 + 3)]) as [number, number, number, number, number, number, number, number, number];
    volume += (ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx)) / 6;
  }
  expect(sides.size).toBe(indices.length);
  for (const side of sides) expect(sides.has(side.split(">").reverse().join(">"))).toBe(true);
  expect(volume).toBeGreaterThan(0);
});

it("gives its stem the bark that the leaves name", () => {
  const stems = (drawn(deciduousTree)[0] ?? []).filter((s) => s.shape === "cylinder");
  expect(stems.map((s) => s.materialId)).toEqual(["civil.tree_bark"]);
});

it("shares one shape between all plants of a kind, however they are turned", () => {
  const places = [{ x: 0, y: 0 }, { x: 12_345, y: 6_789, rotationDeg: 37 }, { x: -400_000, y: 1, rotationDeg: 200 }];
  const [first, ...rest] = drawn(deciduousTree, places).map((solids) => crownIn(solids).mesh);
  for (const mesh of rest) expect(mesh).toBe(first);
});

it("keeps a file that is drawn in the plant's place", () => {
  const visualAsset = { uri: "/tree.glb", format: "glb" } as const;
  const solids = drawn({ ...shrubMass, visualAsset })[0] ?? [];
  expect(solids).toHaveLength(1);
  expect(solids[0]).toMatchObject({ shape: "mesh", visualAsset });
});

it("leaves drums of anything else, and leafy drums that stand apart, as they are", () => {
  expect((drawn(bollard)[0] ?? []).every((s) => s.shape !== "mesh")).toBe(true);
  const pots = { ...shrubMass, geometry: [0, 3000].map((x) => ({ kind: "cylinder" as const, center: [x, 0, 300] as [number, number, number], axis: "z" as const, radius: 300, height: 600 })) };
  expect((drawn(pots)[0] ?? []).map((s) => s.shape)).toEqual(["cylinder", "cylinder"]);
});

function viewer(visualStyle: string) {
  const view = Object.create(ModelViewer3D.prototype) as ModelViewer3D, nativeRoot = new THREE.Group(), noop = () => undefined, material = new THREE.MeshStandardMaterial();
  Object.assign(view, {
    nativeRoot, selectedRoot: new THREE.Group(), groupRoot: new THREE.Group(), travelGhostRoot: new THREE.Group(), mode: "3d", visualStyle,
    nativeEntries: [], nativeEntriesByElement: new Map(), piecesByElement: new Map(), keptDraws: new KeptDraws(), solidsById: new Map(),
    material: () => material, palette: new ViewerPalette(), referencePickRoot: new THREE.Group(),
    elevations: DEFAULT_ELEVATIONS, hiddenGroups: new Set(), hiddenElements: new Set(), fragments: { update: noop },
    markPlanFootprintsStale: noop, drawHighlight: noop, drawPlanSymbols: noop, drawCadUnderlays: noop, invalidateShadows: noop, refreshOrbitFallback: noop,
  });
  return { view, bodies: () => nativeRoot.children.filter((o): o is THREE.Mesh => o instanceof THREE.Mesh) };
}

it.each([["shaded_edges", true, "crown"], ["realistic", false, "crown"], ["realistic", true, "drums"]] as const)("in %s, with real pictures %s, the viewer draws the %s", (visualStyle, realPictures, body) => {
  const budgets = jest.spyOn(devices, "getDeviceBudgets").mockReturnValue({ ...devices.getDeviceBudgets(), realPictures });
  try {
    const { view, bodies } = viewer(visualStyle);
    view.setAuthored(planted(evergreenTree, [{ x: 0, y: 0 }]).model);
    // Seven drums and a stem, or one crown and a stem.
    expect(bodies()).toHaveLength(body === "crown" ? 2 : 8);
    if (body !== "crown") return;
    // A crown has no edges: a line along each of its creases would be a net over it.
    const lines = bodies().map((o) => (o.children[0] as THREE.LineSegments).geometry.getAttribute("position").count);
    expect(lines.filter((n) => n === 0)).toHaveLength(1);
  } finally {
    budgets.mockRestore();
  }
});

it("draws many plants of a kind at once, also when a 3D file can take their place", () => {
  const { view, bodies } = viewer("shaded_edges"), visualAsset = { uri: "/tree.glb", format: "glb" } as const;
  view.setAuthored(planted({ ...evergreenTree, visualAsset }, Array.from({ length: 600 }, (_, i) => ({ x: 8000 + (i % 40) * 10, y: 8000 + Math.floor(i / 40) * 10 }))).model);
  // One for the crowns and one for the stems of each square of the site, and not 1200. Four squares can meet here.
  expect(bodies().length).toBeLessThanOrEqual(8);
});

it("extends both camera projections for a remote planting and restores them on return", () => {
  const { view } = viewer("shaded_edges");
  const perspective = new THREE.PerspectiveCamera();
  const orthoView = new THREE.OrthographicCamera();
  Object.assign(view, { perspective, orthoView });
  const nearby = planted(evergreenTree, [{ x: 0, y: 0 }]).model;
  const remote = planted(evergreenTree, [{ x: 0, y: 0 }, { x: 8_000_000, y: 0 }]).model;
  view.setAuthored(nearby);
  const normal = [perspective, orthoView].map((camera) => camera.projectionMatrix.clone());
  view.setAuthored(remote);
  expect(view.getDepthProfile()).toMatchObject({ mode: "site-scale", reversedDepth: false });
  expect(perspective.far).toBeGreaterThanOrEqual(20_000);
  expect([orthoView.near, orthoView.far]).toEqual([-perspective.far, perspective.far]);
  for (const camera of [perspective, orthoView]) {
    const point = new THREE.Vector3(8_000, 0, 0);
    camera.lookAt(point);
    camera.updateMatrixWorld();
    point.project(camera);
    expect(Math.abs(point.z)).toBeLessThan(1);
  }
  view.setAuthored(nearby);
  expect(view.getDepthProfile().mode).toBe("standard");
  expect([perspective.projectionMatrix, orthoView.projectionMatrix]).toEqual(normal);
});
