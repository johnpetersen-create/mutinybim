/**
 * @jest-environment jsdom
 *
 * What is made of boards looks like boards: each has its grain along its
 * length and its own cut of the wood, whatever the thing is and however it
 * stands. What isn't made of boards lies as it did.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { asElementId, type MaterialDef, type ModelState, type PartTypeDefinition } from "@permitzip/bim-kernel";
import * as THREE from "three";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { boardUVs, piecesOf } from "../src/board-grain";
import { KeptDraws } from "../src/kept-draws";
import { DEFAULT_ELEVATIONS } from "../src/native-geometry";
import { clearPbrTextureCache, cutFromBoards } from "../src/pbr-textures";
import { clearProceduralTextureCache, ensureBoxUVs, layBoards } from "../src/procedural-textures";
import { SolidBatch } from "../src/solid-batch";
import { ModelViewer3D } from "../src/viewer";
import { ViewerPalette } from "../src/viewer-colors";

type Box = readonly [size: readonly [number, number, number], at: readonly [number, number, number]];
/** Boxes joined into one mesh, as a body is, turned about the origin. */
function body(boxes: readonly Box[], turn = new THREE.Euler()): THREE.BufferGeometry {
  const positions: number[] = [], indices: number[] = [];
  for (const [size, at] of boxes) {
    const box = new THREE.BoxGeometry(...size).translate(...at);
    indices.push(...Array.from(box.index!.array, (i) => i + positions.length / 3));
    positions.push(...box.attributes.position!.array);
  }
  const joined = new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  joined.setIndex(indices);
  joined.applyMatrix4(new THREE.Matrix4().makeRotationFromEuler(turn));
  joined.computeVertexNormals();
  return joined;
}
const shapeOf = (g: THREE.BufferGeometry) => ({ positions: g.attributes.position!.array, normals: g.attributes.normal!.array, index: g.index!.array });
const uvsOf = (g: THREE.BufferGeometry, seed = 0) => { layBoards(g, seed); return Array.from(g.attributes.uv!.array); };
/** How far u and v run over the corners of box number `n`. */
const spans = (uvs: readonly number[], n: number) => [0, 1].map((k) => {
  const all = uvs.slice(n * 48, n * 48 + 48).filter((_, i) => i % 2 === k);
  return (Math.max(...all) - Math.min(...all)) * 1.5;
}) as [number, number];

const TREAD: Box[1][] = [[0, 0, 0], [0, 0.17, 0.28], [0, 0.34, 0.56]];
const STAIR: Box[] = TREAD.map((at) => [[1.1, 0.04, 0.28], at] as const);

it("runs the grain along each board, however it stands", () => {
  // A tread, a post, and a rail that climbs across the plan.
  for (const [size, turn] of [[[1.1, 0.04, 0.28], [0, 0, 0]], [[0.09, 1, 0.06], [0, 0, 0]], [[2.4, 0.06, 0.05], [0, 0.6, 0.55]]] as const) {
    const [across, along] = spans(uvsOf(body([[size, [0, 0, 0]]], new THREE.Euler(turn[0], turn[1], turn[2], "YXZ"))), 0);
    expect(along).toBeCloseTo(Math.max(...size), 3);
    const [, wide, thick] = [...size].sort((a, b) => b - a);
    expect(across).toBeLessThan(wide! + thick! + 1e-3);
  }
});

it("gives each board of a body its own cut, and each body of one shape too", () => {
  const uvs = uvsOf(body(STAIR));
  const starts = STAIR.map((_, n) => `${uvs[n * 48]!.toFixed(2)},${uvs[n * 48 + 1]!.toFixed(2)}`);
  expect(new Set(starts).size).toBe(3);
  expect(uvsOf(body(STAIR), 1)).not.toEqual(uvs);
  // The same every time it is drawn, and wherever it stands.
  expect(uvsOf(body(STAIR))).toEqual(uvs);
  const moved = body(STAIR).translate(12, 0, -3);
  uvsOf(moved).forEach((x, i) => expect(x).toBeCloseTo(uvs[i]!, 4));
});

it("tells boards that touch from one board of many faces", () => {
  const count = (g: THREE.BufferGeometry) => piecesOf(shapeOf(g)).count;
  expect(count(body(STAIR))).toBe(3);
  expect(count(body([[[1, 0.1, 0.1], [0, 0, 0]]]))).toBe(1);
  // Edge to edge along a whole side: nothing here says which of the four faces belong together but the rest of each box.
  expect(count(body([[[1, 0.1, 0.1], [0, 0, 0]], [[1, 0.1, 0.1], [0, 0.1, 0.1]]]))).toBe(2);
});

it("follows a round leg, whose sides are all short", () => {
  const leg = new THREE.LatheGeometry([0.02, 0.03, 0.02, 0.035, 0.02, 0.03].map((r, i) => new THREE.Vector2(r, i * 0.14)), 10).rotateZ(1);
  const uvs = boardUVs(shapeOf(leg), 0), v = uvs.filter((_, i) => i % 2 === 1);
  expect((Math.max(...v) - Math.min(...v)) * 1.5).toBeCloseTo(0.7, 1);
});

it("leaves alone what is wider than a board", () => {
  const panel = () => body([[[4, 2.7, 0.02], [1, 0, 2]]]);
  const plain = panel();
  ensureBoxUVs(plain);
  expect(uvsOf(panel())).toEqual(Array.from(plain.attributes.uv!.array));
});

it("is for plain wood only", () => {
  const cut = (id: string, more: Partial<MaterialDef> = {}) => cutFromBoards({ id, name: id, color: "#b88c5a", pattern: "wood", ...more });
  expect([cut("architecture.wood_oak"), cut("project.my_bench")]).toEqual([true, true]);
  expect([cut("architecture.cedar_siding"), cut("project.oak_floor"), cut("project.brick", { pattern: "brick" }), cut("architecture.marble_carrara", { pattern: "stone" })]).toEqual([false, false, false, false]);
  expect(cut("project.inlay", { textures: { paint: { color: {} } } } as unknown as Partial<MaterialDef>)).toBe(false);
  expect(cutFromBoards(null)).toBe(false);
});

describe("in the building", () => {
  installFirstPartyAddOns();
  beforeEach(() => {
    const context = new Proxy({}, { get: (_, name) => (name === "createImageData" ? (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }) : () => undefined), set: () => true });
    // No picture arrives in jsdom.
    jest.spyOn(console, "warn").mockImplementation(() => undefined);
    jest.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation((() => context) as unknown as HTMLCanvasElement["getContext"]);
  });
  afterEach(() => {
    clearProceduralTextureCache();
    clearPbrTextureCache();
    jest.restoreAllMocks();
  });

  const shelf = (id: string, pattern: MaterialDef["pattern"]): PartTypeDefinition => ({
    familyName: "Shelves", typeName: id, category: "generic", typeParams: [], typeValues: {}, instanceParams: [], connectors: [],
    materials: [{ id: "part.pine", name: "Pine", color: "#d9b27c", ...(pattern ? { pattern } : {}) }],
    geometry: [0, 1, 2].map((i) => ({ kind: "box" as const, center: [0, 0, 300 + 400 * i] as const, size: [1200, 300, 24] as const, material: "part.pine" })),
    symbol: [{ kind: "rect", center: [0, 0], size: [1200, 300] }], tagFields: [], source: { kind: "script" },
  });
  const building = () => {
    const m = twoLevels("boards"), at = (x: number, y: number) => ({ x, y });
    m.ok({ type: "create_element", elementId: "stair", kind: "architecture.stair", levelId: "L1", placement: { kind: "line", start: at(0, 0), end: at(0, 3000) }, size: { widthMm: 1000 }, values: { "architecture.risers": 12, "material.id": "architecture.wood_oak" } });
    m.ok({ type: "place_part", partId: "shelves", typeId: "t.pine", partType: shelf("pine", "wood"), levelId: "L1", position: at(4000, 0) });
    m.ok({ type: "place_part", partId: "steel", typeId: "t.steel", partType: shelf("steel", "metal"), levelId: "L1", position: at(8000, 0) });
    m.ok({ type: "create_element", elementId: "wall", kind: "wall", levelId: "L1", size: { thicknessMm: 100, heightMm: 1000 }, placement: { kind: "line", start: at(0, 9000), end: at(3000, 9000) }, values: { "material.id": "architecture.wood_oak" } });
    return m.head;
  };
  const draw = (model: ModelState): THREE.Group => {
    const view = Object.create(ModelViewer3D.prototype) as ModelViewer3D, nativeRoot = new THREE.Group(), noop = () => undefined;
    Object.assign(view, {
      options: {}, nativeRoot, materials: new Map(), authoredDraw: 0, selectedRoot: new THREE.Group(), groupRoot: new THREE.Group(), travelGhostRoot: new THREE.Group(), mode: "3d", visualStyle: "realistic",
      nativeEntries: [], nativeEntriesByElement: new Map(), piecesByElement: new Map(), keptDraws: new KeptDraws(), solidsById: new Map(),
      palette: new ViewerPalette(), referencePickRoot: new THREE.Group(), elevations: DEFAULT_ELEVATIONS, hiddenGroups: new Set(), hiddenElements: new Set(), fragments: { update: noop },
      markPlanFootprintsStale: noop, drawHighlight: noop, drawPlanSymbols: noop, drawCadUnderlays: noop, invalidateShadows: noop, refreshOrbitFallback: noop,
    });
    view.setAuthored(model);
    return nativeRoot;
  };
  /** Each board drawn for an element, in the order it is drawn: how far its longest side goes along the grain and across it (m), and where it starts. */
  const boardsOf = (root: THREE.Group, id: string) => root.children.flatMap((o) => (o instanceof THREE.Mesh && o.userData.elementId === id ? [o.geometry as THREE.BufferGeometry] : [])).flatMap((g) => {
    const { position, uv } = g.attributes, index = g.index!, { piece, count } = piecesOf({ positions: position!.array, index: index.array });
    const found = Array.from({ length: count }, () => ({ long: 0, along: 0, across: 0, start: "" }));
    const p = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()] as const;
    piece.forEach((n, t) => {
      const i = [0, 1, 2].map((k) => index.getX(t * 3 + k));
      p.forEach((v, k) => v.fromBufferAttribute(position as THREE.BufferAttribute, i[k]!));
      const lengths = [0, 1, 2].map((k) => p[k]!.distanceTo(p[(k + 1) % 3]!)), k = lengths.indexOf([...lengths].sort((a, b) => a - b)[1]!);
      const [a, b] = [i[k]!, i[(k + 1) % 3]!], board = found[n]!;
      board.start ||= `${uv!.getX(i[0]!).toFixed(3)},${uv!.getY(i[0]!).toFixed(3)}`;
      if (lengths[k]! > board.long + 1e-6) Object.assign(board, { long: lengths[k], along: Math.abs(uv!.getY(a) - uv!.getY(b)) * 1.5, across: Math.abs(uv!.getX(a) - uv!.getX(b)) * 1.5 });
    });
    return found;
  });

  it("cuts a stair and a script's shelves from boards, and leaves steel and a wall's finish as they were", () => {
    const real = draw(building());
    const treads = boardsOf(real, "stair").filter((b) => Math.abs(b.long - 1) < 0.01);
    expect(treads.length).toBeGreaterThan(8);
    for (const board of [...treads, ...boardsOf(real, "shelves")]) {
      expect(board.along).toBeCloseTo(board.long, 2);
      expect(board.across).toBeLessThan(0.01);
    }
    expect(new Set(treads.map((b) => b.start)).size).toBe(treads.length);
    const shelves = boardsOf(real, "shelves").map((b) => b.start);
    expect([shelves.length, new Set(shelves).size]).toEqual([3, 3]);
    const walls = real.children.flatMap((o) => (o instanceof THREE.Mesh && o.userData.group === "wall" ? [o.geometry as THREE.BufferGeometry] : []));
    expect(walls.length).toBe(1);
    for (const wall of walls) {
      const plain = wall.clone();
      plain.deleteAttribute("uv");
      ensureBoxUVs(plain);
      expect(Array.from(wall.attributes.uv!.array)).toEqual(Array.from(plain.attributes.uv!.array));
    }
    const steel = boardsOf(real, "steel");
    expect(steel.length).toBe(3);
    for (const board of steel) expect(board.along).toBeLessThan(0.01);
  });

  it("does so where thousands are drawn together, but not where that would split one draw of many copies", () => {
    const model = building();
    const cutsOf = (copied: "shelves" | "steel", id: string) => {
      const elements = { ...model.elements };
      for (let i = 0; i < 1500; i++) elements[asElementId(`${copied}${i}`)] = { ...elements[asElementId(copied)]!, id: asElementId(`${copied}${i}`) } as (typeof elements)[string];
      const batches = draw({ ...model, elements }).children.filter((o) => o instanceof SolidBatch);
      return batches.flatMap((batch) => batch.solids.flatMap((solid, i) => {
        if (!solid.elementId.startsWith(id)) return [];
        const { vertexStart } = batch.getGeometryRangeAt(batch.getGeometryIdAt(i))!, uv = batch.geometry.attributes.uv!;
        return [`${uv.getX(vertexStart).toFixed(3)},${uv.getY(vertexStart).toFixed(3)}`];
      }));
    };
    const few = cutsOf("steel", "shelves"), many = cutsOf("shelves", "shelves");
    expect([few.length, new Set(few).size]).toEqual([3, 3]);
    expect([many.length, new Set(many).size]).toEqual([4503, 1]);
  });
});
