/**
 * @jest-environment node
 *
 * Many solids of any shape in one draw: what is sent to the graphics card for
 * each view, and that everything which looks for one solid still finds it.
 */
import * as THREE from "three";
import { asElementId, type ModelState } from "@permitzip/bim-kernel";
import { ColliderSpatialIndex, colliderSource, interactionHit } from "../src/collider-index";
import type { Vec3Tuple } from "../src/coords";
import type { Solid } from "../src/native-geometry";
import { WalkDistance } from "../src/walk-distance";
import { bySquare, outlineNearest, placeOfHit, SolidBatch, type Piece } from "../src/solid-batch";

const material = new THREE.MeshStandardMaterial();
const ink = new THREE.LineBasicMaterial();
const unit = new THREE.BoxGeometry(1, 1, 1);

function piece(id: string, center: Vec3Tuple, { shape = unit, size = [1, 1, 1], edges, as = "mesh" }: { shape?: THREE.BufferGeometry; size?: Vec3Tuple; edges?: NonNullable<Piece["edges"]>; as?: Solid["shape"] } = {}): Piece {
  const solid: Solid = { elementId: asElementId(id), version: 1, group: "equipment", shape: as, center, size, yaw: 0 };
  return { solid, shape, matrix: new THREE.Matrix4().makeTranslation(...center), ...(edges ? { edges } : {}) };
}

const row = (count: number, options?: Parameters<typeof piece>[2]) => Array.from({ length: count }, (_, i) => piece(`p${i}`, [2 * i, 0.5, 0], options));
const batchOf = (pieces: readonly Piece[]) => {
  const batch = new SolidBatch(pieces, material, ink);
  batch.updateMatrixWorld(true);
  return batch;
};

function eye(at: Vec3Tuple, to: Vec3Tuple): THREE.PerspectiveCamera {
  const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 100_000);
  camera.position.set(...at);
  camera.lookAt(...to);
  camera.updateMatrixWorld(true);
  return camera;
}

interface Inner { readonly _multiDrawCount: number; readonly _indirectTexture: THREE.DataTexture }

/** Which elements one draw sends, and in how many calls. The graphics card is a list of calls here. */
function drawn(batch: SolidBatch, camera: THREE.Camera, { multiDraw = true, mapWidth = 0 } = {}): { ids: string[]; calls: number } {
  // Without multi-draw, whatever three drew before left its own count behind.
  let first = 0, draw = multiDraw ? 0 : 5, calls = 0;
  const pieces: number[] = [];
  const { _indirectTexture: listed } = batch as unknown as Inner;
  const send = (from: number, copies: number) => {
    calls++;
    pieces.push(...(listed.image.data as Uint32Array).slice(from, from + copies));
  };
  const gl = {
    getParameter: () => gl, getUniformLocation: (_: unknown, name: string) => (name === "batchFirst" ? 7 : multiDraw ? null : 8),
    uniform1i: (at: number, value: number) => { if (at === 7) first = value; else if (at === 8) draw = value; },
    drawElementsInstanced: (_mode: number, _count: number, _type: number, _start: number, copies: number) => { send(first + draw, copies); },
  };
  const renderer = {
    extensions: { has: () => multiDraw }, getContext: () => gl, info: { update: () => undefined },
    getRenderTarget: () => (mapWidth ? { width: mapWidth } : null),
  };
  const shadow = mapWidth > 0;
  const args = (shadow ? [renderer, batch, camera, camera, batch.geometry, material, null] : [renderer, null, camera, batch.geometry, material, null]) as unknown;
  if (shadow) batch.onBeforeShadow(...(args as Parameters<SolidBatch["onBeforeShadow"]>));
  else batch.onBeforeRender(...(args as Parameters<SolidBatch["onBeforeRender"]>));
  // What three draws itself, then what the batch adds.
  const { _multiDrawCount: count } = batch as unknown as Inner;
  if (count) send(0, count);
  if (shadow) batch.onAfterShadow(...(args as Parameters<SolidBatch["onAfterShadow"]>));
  else batch.onAfterRender(...(args as Parameters<SolidBatch["onAfterRender"]>));
  expect(first).toBe(0);
  return { ids: pieces.map((at) => String(batch.elementAt(at))), calls };
}

describe("squares of the plan", () => {
  it("hold a bounded number of pieces, all of them and in their order, near the origin and far from it", () => {
    for (const away of [0, 10_000]) {
      const pieces = Array.from({ length: 3000 }, (_, i) => piece(`p${i}`, [away + (i * 7) % 60, 1, (i * 13) % 41]));
      const squares = bySquare(pieces);
      expect(squares.flat()).toHaveLength(3000);
      expect(new Set(squares.flat()).size).toBe(3000);
      expect(Math.max(...squares.map((square) => square.length))).toBeLessThanOrEqual(256);
      for (const square of squares) expect(square.map((p) => pieces.indexOf(p))).toEqual(square.map((p) => pieces.indexOf(p)).sort((a, b) => a - b));
    }
  });

  it("are one for a small building, and stop halving where everything stands in one spot", () => {
    expect(bySquare(row(40))).toHaveLength(1);
    expect(bySquare(Array.from({ length: 1000 }, (_, i) => piece(`p${i}`, [1, i, 1])))).toHaveLength(1);
    expect(bySquare([])).toEqual([]);
  });
});

describe("one draw of many", () => {
  const all = eye([10, 2, 60], [10, 0, 0]);
  const wide = eye([40, 2, 160], [40, 0, 0]);

  it("sends copies of one shape in one call, with multi-draw or without", () => {
    const batch = batchOf(row(40));
    for (const multiDraw of [true, false]) expect(drawn(batch, wide, { multiDraw })).toEqual({ ids: batch.solids.map((s) => s.elementId), calls: 1 });
  });

  it("sends different shapes in one call where there is multi-draw, and one for each shape where there isn't", () => {
    const pieces = row(12).map((p, i) => ({ ...p, shape: new THREE.BoxGeometry(1, 1, 1 + (i % 6) / 10, 1, 1, 1 + (i % 6)) }));
    const shapes = [0, 1, 2, 3, 4, 5].map((i) => pieces[i]?.shape ?? unit);
    const alike = pieces.map((p, i) => ({ ...p, shape: shapes[i % 6] ?? unit }));
    expect(drawn(batchOf(alike), all).calls).toBe(1);
    const alone = drawn(batchOf(alike), all, { multiDraw: false });
    expect(alone.calls).toBe(6);
    expect(new Set(alone.ids).size).toBe(12);
  });

  it("leaves out what is behind you, and keeps its list while all of it is in view", () => {
    const batch = batchOf(row(12));
    expect(drawn(batch, eye([9, 0.5, 0], [30, 0.5, 0])).ids).toEqual(["p5", "p6", "p7", "p8", "p9", "p10", "p11"]);
    expect(drawn(batch, all).ids).toHaveLength(12);
    const read = jest.spyOn(batch, "getMatrixAt");
    expect(drawn(batch, eye([10, 3, 61], [10, 0, 0])).ids).toHaveLength(12);
    expect(read).not.toHaveBeenCalled();
    batch.showPiece(3, false);
    expect(drawn(batch, all).ids).not.toContain("p3");
    batch.showPiece(3, true);
    expect(drawn(batch, all).ids).toHaveLength(12);
  });

  it("reuses partial lists while people walk, until the camera, building or a piece changes", () => {
    const batch = batchOf(row(12));
    const camera = eye([9, .5, 0], [30, .5, 0]);
    const first = drawn(batch, camera);
    const read = jest.spyOn(batch, "getMatrixAt");
    const version = () => (batch as unknown as Inner)._indirectTexture.version;
    const before = version();
    expect(drawn(batch, camera)).toEqual(first);
    expect(version()).toBe(before);
    expect(read).not.toHaveBeenCalled();
    batch.showPiece(7, false);
    expect(drawn(batch, camera).ids).toEqual(first.ids.filter(id => id !== "p7"));
    batch.showAll();
    expect(drawn(batch, camera)).toEqual(first);
    batch.setMatrixAt(6, batch.getMatrixAt(1, new THREE.Matrix4()));
    expect(drawn(batch, camera).ids).not.toContain("p6");
    camera.near = 5;
    camera.updateProjectionMatrix();
    expect(drawn(batch, camera).ids).not.toContain("p5");
    batch.position.x += 6;
    batch.updateMatrixWorld();
    expect(drawn(batch, camera).ids).toContain("p5");
    camera.lookAt(-20, .5, 0);
    camera.updateMatrixWorld();
    expect(drawn(batch, camera).ids).not.toContain("p11");
  });

  it("lists for each shadow map and for the picture on their own, in turn", () => {
    for (const multiDraw of [true, false]) {
      const batch = batchOf(row(40));
      const sun = new THREE.OrthographicCamera(-5, 5, 5, -5, 0.1, 50);
      sun.position.set(20, 20, 0);
      sun.lookAt(20, 0, 0);
      sun.updateMatrixWorld(true);
      const under = ["p7", "p8", "p9", "p10", "p11", "p12", "p13"].filter((id) => Math.abs(2 * Number(id.slice(1)) - 20) < 5 + Math.sqrt(3) / 2);
      for (let turn = 0; turn < 2; turn++) {
        expect(drawn(batch, wide, { multiDraw }).ids).toHaveLength(40);
        expect(drawn(batch, sun, { multiDraw, mapWidth: 1000 }).ids).toEqual(under);
      }
    }
  });

  it("keeps places small ten kilometers out, where the graphics card's numbers are a millimeter apart", () => {
    const batch = batchOf([piece("a", [10_000.0003, 1, -10_000]), piece("b", [10_004, 1, -10_000])]);
    const own = batch.getMatrixAt(0, new THREE.Matrix4());
    expect(Math.hypot(own.elements[12] ?? 0, own.elements[13] ?? 0, own.elements[14] ?? 0)).toBeLessThan(5);
    expect(batch.worldOf(0, new THREE.Matrix4()).elements[12]).toBeCloseTo(10_000.0003, 6);
  });

  it("hides one of 100 and one of 10,000 by listing only its own square again", () => {
    for (const count of [100, 10_000]) {
      const batches = bySquare(Array.from({ length: count }, (_, i) => piece(`p${i}`, [i % 100, 0.5, -Math.floor(i / 100)]))).map(batchOf);
      const camera = eye([50, 40, 200], [50, 0, -50]);
      for (const batch of batches) drawn(batch, camera);
      const versions = () => batches.map((batch) => (batch as unknown as Inner)._indirectTexture.version);
      const before = versions();
      batches.at(-1)?.showPiece(0, false);
      const ids = batches.flatMap((batch) => drawn(batch, camera).ids);
      expect(ids).toHaveLength(count - 1);
      expect(versions().filter((version, i) => version !== before[i])).toHaveLength(1);
    }
  });
});

it("leaves a thin solid out of the shadow maps it can't show in, once asked to, and never out of the picture", () => {
  const box = (id: string, ...size: Vec3Tuple) => piece(id, [0, 0, 0], { size, as: "box" });
  const pipe = (id: string, length: number, diameter: number) => piece(id, [0, 0, 0], { size: [length, diameter, diameter], as: "cylinder" });
  const batch = batchOf([pipe("thin pipe", 6, 0.02), box("slab", 5, 0.2, 5), box("post", 0.1, 4, 0.1), box("shelf", 1, 0.02, 0.3), pipe("column", 3, 0.5), box("bolt", 0.01, 0.01, 0.03)]);
  /** Into a square map `across` meters wide, 1,000 dots each way. */
  const into = (across: number) => {
    const sun = new THREE.OrthographicCamera(-across / 2, across / 2, across / 2, -across / 2, -50, 50);
    return drawn(batch, sun, { mapWidth: 1000 }).ids;
  };
  expect(into(500)).toHaveLength(6);
  batch.leaveOutThin = true;
  // A dot is 0.4 cm, 2.5 cm, 10 cm and 50 cm. A shadow shows from two dots on.
  expect(into(4)).toEqual(["thin pipe", "slab", "post", "shelf", "column", "bolt"]);
  expect(into(25)).toEqual(["slab", "post", "shelf", "column"]);
  expect(into(100)).toEqual(["slab", "shelf", "column"]);
  expect(into(500)).toEqual(["slab"]);
  expect(drawn(batch, eye([0, 0, 20], [0, 0, 0])).ids).toHaveLength(6);
});

it("goes by the shape itself for a shaped solid, whatever size it says it has", () => {
  const shaped = (id: string, ...size: Vec3Tuple) => ({ ...piece(id, [0, 0, 0], { size: [0.001, 0.001, 0.001], as: "mesh" }), shape: new THREE.BoxGeometry(...size) });
  const batch = batchOf([shaped("rail", 6, 0.02, 0.02), shaped("panel", 2, 1, 0.02)]);
  batch.leaveOutThin = true;
  const sun = new THREE.OrthographicCamera(-50, 50, 50, -50, -50, 50);
  expect(drawn(batch, sun, { mapWidth: 1000 }).ids).toEqual(["panel"]);
});

describe("finding one of many", () => {
  const ramp = new THREE.BoxGeometry(1, 1, 1).rotateZ(Math.PI / 4);
  const down = (x: number) => new THREE.Raycaster(new THREE.Vector3(x, 10, 0), new THREE.Vector3(0, -1, 0));

  it("answers a ray with the element hit and where that stands, and nothing for a hidden one or for edge lines", () => {
    const pieces = row(4, { edges: new THREE.EdgesGeometry(unit) });
    const turned = piece("turned", [20, 0.5, 0], { shape: ramp });
    turned.matrix.makeRotationY(Math.PI / 2).setPosition(20, 0.5, 0);
    const batch = batchOf([...pieces, turned]);
    const [hit, ...more] = down(4).intersectObject(batch, true);
    expect(more.map((other) => batch.elementAt(other.batchId))).toEqual(["p2"]);
    expect([batch.elementAt(hit?.batchId), hit?.point.y]).toEqual(["p2", 1]);
    const [side] = new THREE.Raycaster(new THREE.Vector3(20, 0.6, 9), new THREE.Vector3(0, 0, -1)).intersectObject(batch);
    const place = placeOfHit({ object: batch, ...(side?.batchId !== undefined ? { batchId: side.batchId } : {}) }, new THREE.Matrix4());
    const normal = side?.face?.normal.clone().transformDirection(place);
    expect([normal?.x, normal?.z].map((n) => Math.abs(Math.round((n ?? 0) * 1000)))).toEqual([0, 707]);
    batch.showPiece(hit?.batchId ?? -1, false);
    expect(down(4).intersectObject(batch, true)).toEqual([]);
    expect(batch.elementAt(undefined)).toBeNull();
  });

  it("gives a walker each piece near them, a detailed one in parts, and drops it once it is hidden", () => {
    const detailed = new THREE.SphereGeometry(0.5, 64, 48);
    const batch = batchOf([...row(3), piece("statue", [4, 0.5, 6], { shape: detailed })]);
    const index = new ColliderSpatialIndex();
    index.rebuild([batch]);
    const ids = (x: number, z: number) => new Set(index.query(x, z, 0.8).map((target) => {
      const { object, piece: at } = colliderSource(target);
      return object === batch ? batch.elementAt(at) : null;
    }));
    expect(ids(4, 0)).toEqual(new Set(["p2"]));
    expect(ids(4, 6)).toEqual(new Set(["statue"]));
    expect(index.query(4, 6, 0.8).length).toBeGreaterThan(1);
    const [hit] = new THREE.Raycaster(new THREE.Vector3(4, 5, 6), new THREE.Vector3(0, -1, 0)).intersectObjects(index.query(4, 6, 0.8));
    const drawnHit = interactionHit(hit);
    expect(drawnHit?.object === batch && batch.elementAt(drawnHit.batchId)).toBe("statue");
    batch.showPiece(batch.solids.findIndex((s) => s.elementId === "statue"), false);
    expect(ids(4, 6)).toEqual(new Set());
  });

  it("comes apart into ordinary meshes for a file, with ids and edges, less what is hidden", () => {
    const batch = batchOf(row(3, { edges: new THREE.EdgesGeometry(unit) }));
    batch.showPiece(1, false);
    const parts = batch.apart();
    expect(parts.map((part) => [part.userData.elementId, part.position.x, part.children.length])).toEqual([["p0", 0, 1], ["p2", 4, 1]]);
    const [first] = parts;
    expect(first instanceof THREE.Mesh && first.geometry.index?.count).toBe(36);
    const [boxes, ...none] = batchOf(row(5, { as: "box" })).apart();
    expect(none).toEqual([]);
    expect(boxes instanceof THREE.InstancedMesh && boxes.count).toBe(5);
  });
});

it("hands a walk the shapes it was made from, so groups with the same shape don't each copy it", () => {
  const shape = new THREE.BoxGeometry(2, 1, 1);
  const [one, other] = [batchOf([piece("a", [0, 0, 0], { shape }), piece("b", [5, 0, 0])]), batchOf([piece("c", [90, 0, 0], { shape })])];
  const place = (batch: SolidBatch, id: string) => batch.solids.findIndex(({ elementId }) => elementId === id);
  expect(one.shapeOf(place(one, "a"))).toBe(shape);
  expect(other.shapeOf(place(other, "c"))).toBe(shape);
  expect(one.shapeOf(place(one, "b"))).toBe(unit);
  expect(shape.boundingBox?.max.toArray()).toEqual([1, 0.5, 0.5]);
  // Letting go of one group leaves the shape to the others. A disposed shape keeps its points, so listen for it.
  const letGo = jest.fn();
  shape.addEventListener("dispose", letGo);
  one.dispose();
  expect(letGo).not.toHaveBeenCalled();
  expect(other.shapeOf(place(other, "c"))).toBe(shape);
  expect(other.shapeOf(0).getAttribute("position").count).toBe(24);
});

describe("lines that are made after the solids stand", () => {
  /** `count` different shapes from `x` on, and which of them have been outlined, in order. */
  const shapes = (x: number, count: number, made: string[]) => Array.from({ length: count }, (_, i) => {
    const shape = new THREE.BoxGeometry(1, 1 + i / 10, 1), id = `at ${x + i}`;
    return piece(id, [x + i, 0.5, 0], { shape, edges: () => { made.push(id); return new THREE.EdgesGeometry(shape); } });
  });
  /** Time for this many shapes. */
  const time = (shapes: number) => () => shapes-- > 0;
  const lined = (batch: SolidBatch) => batch.solids.map((_, i) => batch.edges?.shapeOf(i).getAttribute("position").count);

  it("goes on where it stopped, and shows all lines of a square together, the hidden ones hidden", () => {
    const made: string[] = [], batch = batchOf(shapes(0, 5, made));
    expect([made.length, batch.edges, batch.bare]).toEqual([0, null, true]);
    expect([batch.outline(time(2)), made.length, batch.edges]).toEqual([false, 2, null]);
    batch.showPiece(1, false);
    batch.showPiece(3, false);
    batch.showPiece(3, true);
    expect(batch.outline(time(3))).toBe(true);
    expect([made.length, new Set(made).size, batch.bare]).toEqual([5, 5, false]);
    expect(batch.solids.map((_, i) => batch.edges?.getVisibleAt(i))).toEqual([true, false, true, true, true]);
    // Line i belongs to solid i, exactly as when the lines were there from the start.
    expect(lined(batch)).toEqual([24, 24, 24, 24, 24]);
    const matrix = new THREE.Matrix4();
    expect(batch.solids.map((_, i) => batch.edges?.getMatrixAt(i, matrix).equals(batch.getMatrixAt(i, new THREE.Matrix4())))).toEqual([true, true, true, true, true]);
    batch.updateMatrixWorld(true);
    expect(batch.edges?.matrixWorld.equals(batch.matrixWorld)).toBe(true);
    expect(batch.outline(time(0))).toBe(true);
  });

  it("starts with the square nearest to the eye, wherever the eye has gone meanwhile", () => {
    const made: string[] = [], batches = [0, 100, 200].map((x) => batchOf(shapes(x, 3, made)));
    let left = outlineNearest(batches, new THREE.Vector3(201, 2, 0), time(4));
    expect([left.length, made.slice(0, 3).every((id) => id.startsWith("at 20")), made[3]?.startsWith("at 10")]).toEqual([2, true, true]);
    left = outlineNearest(left, new THREE.Vector3(1, 2, 0), time(3));
    expect([left, made.slice(4).every((id) => /^at [0-2]$/.test(id))]).toEqual([[batches[1]], true]);
    expect(outlineNearest(left, new THREE.Vector3(1, 2, 0), () => true)).toEqual([]);
    expect(new Set(made).size).toBe(9);
    expect(made).toHaveLength(9);
  });

  it("has every line in a file, also when the picture never needed them", () => {
    const batch = batchOf(shapes(0, 3, []));
    expect(batch.apart().map(({ children }) => children.length)).toEqual([1, 1, 1]);
  });
});

describe("a piece that is drawn in another way for a while", () => {
  const lines = new THREE.EdgesGeometry(unit);
  const all = eye([5, 2, 30], [5, 0, 0]);

  it("is left out of the picture, the shadow and the outline, and comes back", () => {
    const batch = batchOf(row(6, { edges: lines }));
    batch.outline();
    for (const view of [{}, { mapWidth: 100_000 }, { multiDraw: false }]) {
      batch.cover(2, true);
      batch.cover(4, true);
      expect(drawn(batch, all, view).ids).toEqual(["p0", "p1", "p3", "p5"]);
      // Kept from the last time, as any list is.
      expect(drawn(batch, all, view).ids).toEqual(["p0", "p1", "p3", "p5"]);
      batch.cover(2, false);
      batch.cover(4, false);
      expect(drawn(batch, all, view).ids).toHaveLength(6);
    }
    // Its lines are a group of their own, listed the same way.
    const lined = jest.spyOn(batch.edges ?? batch, "cover");
    batch.cover(1, true);
    expect(lined.mock.calls).toEqual([[1, true]]);
    const late = batchOf(row(6, { edges: () => lines }));
    late.cover(1, true);
    late.outline();
    const again = jest.spyOn(late.edges ?? late, "setVisibleAt");
    late.edges?.onBeforeRender(...([{ extensions: { has: () => true } }, null, all, late.edges.geometry, ink, null] as unknown as Parameters<SolidBatch["onBeforeRender"]>));
    expect(again.mock.calls).toEqual([[1, false], [1, true]]);
  });

  it("is still there for everyone else, and stays hidden when it is", () => {
    const batch = batchOf(row(6));
    batch.cover(0, true);
    drawn(batch, all);
    expect(batch.getVisibleAt(0)).toBe(true);
    expect(new THREE.Raycaster(new THREE.Vector3(0, 0.5, 10), new THREE.Vector3(0, 0, -1)).intersectObject(batch).map(({ batchId }) => batchId)).toContain(0);
    batch.showPiece(0, false);
    drawn(batch, all);
    expect(batch.getVisibleAt(0)).toBe(false);
    batch.cover(0, false);
    expect(drawn(batch, all).ids).not.toContain("p0");
  });
});

it("indexes a distant square on approach and sees a moved piece on the next walk", () => {
  const batch = batchOf(row(200));
  batch.position.z = 100;
  const index = new ColliderSpatialIndex();
  const reads = jest.spyOn(batch, "worldOf");
  index.rebuild([batch]);
  expect(index.size()).toBe(200);
  expect(index.query(0, 0, 1)).toHaveLength(0);
  expect(reads).not.toHaveBeenCalled();
  expect(index.query(0, 100, 1)).toHaveLength(1);
  expect(reads).toHaveBeenCalled();
  expect(index.size()).toBe(200);
  batch.setMatrixAt(0, new THREE.Matrix4().makeTranslation(-batch.position.x, 0.5, -100));
  index.rebuild([batch]);
  const [moved] = index.query(0, 0, 1);
  expect(moved && colliderSource(moved).piece).toBe(0);
  expect(index.query(0, 100, 1)).toHaveLength(0);
});

test("CPU Draft draws distant details once and restores every hidden, covered and picked piece after an interrupted draw", () => {
  const near = piece("near", [0, 0, -1]);
  const far = piece("far", [0, 0, -10]);
  const batch = batchOf([near, far, piece("other", [0, 0, -9]), piece("covered", [0, 0, -8])]);
  batch.showPiece(2, false);
  batch.cover(3, true);
  const scene = new THREE.Scene();
  scene.add(batch);
  const camera = eye([0, 0, 0], [0, 0, -1]);
  const distance = new WalkDistance();
  const model = { elements: { near: { kind: "part" } } } as unknown as ModelState;
  const entries = [{ object: batch, elementId: near.solid.elementId }];
  const shown = () => [0, 1, 2, 3].map((i) => batch.drawsPiece(i));
  const before = shown();
  expect(() => distance.draw(scene, camera, model, entries, 160, () => {
    expect(shown()).toEqual([true, false, false, false]);
    expect(batch.elementAt(1)).toBe(far.solid.elementId);
    expect(scene.children[1]).toMatchObject({ isInstancedMesh: true, count: 1 });
    throw new Error("lost context");
  })).toThrow("lost context");
  expect(shown()).toEqual(before);
  expect(batch.material).toBe(material);
  expect(scene.children).toEqual([batch]);
  batch.setMatrixAt(1, new THREE.Matrix4().makeTranslation(0, 0, -1 - batch.position.z));
  distance.draw(scene, camera, model, entries, 160, () => {
    expect(shown()).toEqual(before);
    expect(scene.children).toEqual([batch]);
  });
  distance.dispose();
});

test("a far part stays visible in Draft and returns to its actual shape up close", () => {
  const scene = new THREE.Scene();
  const camera = eye([0, 0, 10], [0, 0, 0]);
  const mesh = new THREE.Mesh(unit, material);
  const wall = new THREE.Mesh(unit, material);
  scene.add(mesh, wall);
  const distance = new WalkDistance();
  const model = { elements: { p: { kind: "part" }, w: { kind: "wall" } } } as unknown as ModelState;
  const entries = [{ object: mesh, elementId: asElementId("p") }, { object: wall, elementId: asElementId("w") }];
  distance.draw(scene, camera, model, entries, 160, () => {
    expect(mesh.visible).toBe(false);
    expect(wall.visible).toBe(true);
    expect(wall.material).toBeInstanceOf(THREE.MeshLambertMaterial);
    expect(scene.children[2]).toMatchObject({ isInstancedMesh: true, count: 1 });
  });
  expect(mesh.visible).toBe(true);
  expect(wall.material).toBe(material);
  camera.position.z = 1.5;
  distance.draw(scene, camera, model, entries, 160, () => {
    expect(mesh.visible).toBe(true);
    expect(scene.children).toHaveLength(2);
  });
  distance.dispose();
});
