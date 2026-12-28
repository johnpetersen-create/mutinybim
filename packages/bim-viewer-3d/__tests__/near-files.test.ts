/**
 * @jest-environment node
 *
 * In a large building a part shows its 3D file from near by and its plain body
 * from afar. What is chosen, what it costs, and that a file stands where it
 * would if its part were drawn alone.
 */
import * as THREE from "three";
import { asElementId, type ElementId, type PartVisualAsset } from "@permitzip/bim-kernel";
import { LEAVES_AT, MOST_COPIES, MOST_TRIANGLES, NearFiles, type FilePart } from "../src/near-files";
import { buildProceduralGlb, glbToDataUri, meshesOfFile, VisualAssetManager, type FileMesh } from "../src/visual-assets";

const steel = new THREE.MeshStandardMaterial();
const fileOf = (name: string): PartVisualAsset => ({ format: "glb", uri: `/${name}.glb` });
const meshOf = (triangles: number): FileMesh => ({ triangles, place: new THREE.Matrix4(), look: () => [new THREE.BoxGeometry(), steel] });
const at = (x: number, y = 0, z = 0) => new THREE.Vector3(x, y, z);
/** Lets files that are on their way arrive. */
const arrive = async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); };

/** A row of parts, each in reach from 6 m: a small thing. */
function scene(files: Readonly<Record<string, number | null>>, parts: readonly (Partial<FilePart> & { readonly file: string; readonly x: number })[]) {
  const assets = new Map(Object.keys(files).map((name) => [name, fileOf(name)]));
  const loads: string[] = [], covered = new Set<ElementId>(), open = { ready: true, cover: true, kept: false };
  const near = new NearFiles({
    load: async ({ uri }) => {
      loads.push(uri.slice(1, -4));
      const triangles = files[uri.slice(1, -4)];
      if (triangles === null || triangles === undefined) throw new Error("gone");
      return [meshOf(triangles)];
    },
    source: (asset) => `${open.kept ? "kept" : ""}${asset.uri}`,
    look: (mesh) => mesh.look(1),
    cover: (id, on) => {
      if (on && !open.cover) return false;
      if (on) covered.add(id);
      else covered.delete(id);
      return true;
    },
    ready: () => open.ready,
    moved: () => undefined,
    redraw: () => undefined,
  });
  const list = parts.map(({ file, x, ...more }, i): FilePart => {
    const asset = assets.get(file);
    if (!asset) throw new Error(file);
    return { id: asElementId(`${file}${i}`), asset, placement: { position: [x, 0, 0], yawRad: 0 }, radius: 0.2, ...more };
  });
  near.set(list);
  const instances = () => near.group.children.reduce((sum, mesh) => sum + (mesh.visible && mesh instanceof THREE.InstancedMesh ? mesh.count : 0), 0);
  /** One frame. Whatever it leaves, each part is drawn once: as its file, or as its plain body. */
  const frame = (eye: THREE.Vector3, more = () => true) => {
    const changed = near.look(eye, more);
    expect(instances()).toBe(covered.size);
    expect(near.size).toBe(covered.size);
    return changed;
  };
  const settle = async (eye: THREE.Vector3) => {
    for (let i = 0; i < 40; i++) {
      frame(eye);
      await arrive();
    }
  };
  return { near, loads, covered, open, frame, settle, list, instances };
}

describe("what is near", () => {
  it("shows its file, and what is far its plain body", async () => {
    const { covered, settle, loads } = scene({ chair: 100, lamp: 100 }, [{ file: "chair", x: 2 }, { file: "chair", x: 5 }, { file: "chair", x: 50 }, { file: "lamp", x: 60 }]);
    await settle(at(0));
    expect([...covered]).toEqual(["chair0", "chair1"]);
    expect(loads).toEqual(["chair"]);
    await settle(at(58));
    expect([...covered].sort()).toEqual(["lamp3"]);
  });

  it("keeps it a clear way past where it took it, so nothing flips for someone at the edge", async () => {
    const { covered, settle, frame } = scene({ chair: 100 }, [{ file: "chair", x: 0 }]);
    await settle(at(3));
    const reach = 6.2;
    expect(LEAVES_AT).toBeGreaterThanOrEqual(1.2);
    await settle(at(20));
    expect(covered.size).toBe(0);
    // Up to the edge from outside: not yet. A step in: it is there, and it stays while they step to and fro.
    frame(at(reach + 0.5));
    expect(covered.size).toBe(0);
    frame(at(reach - 0.6));
    expect(covered.size).toBe(1);
    for (let i = 0; i < 6; i++) expect(frame(at(reach + (i % 2 ? -0.6 : 0.6)))).toBe(false);
    expect(covered.size).toBe(1);
    frame(at(6 * LEAVES_AT + 0.4));
    expect(covered.size).toBe(0);
  });

  it("is chosen again after a step, and not in the frames between", async () => {
    const parts = Array.from({ length: 5000 }, (_, i) => ({ file: "chair", x: 40 + i }));
    const { settle, near } = scene({ chair: 100 }, parts);
    await settle(at(0));
    let asked = 0;
    const eye = { x: 0.5, y: 0, z: 0, distanceToSquared: () => { asked++; return 0.25; } } as unknown as THREE.Vector3;
    const squares = jest.spyOn(Map.prototype, "get");
    for (let i = 0; i < 100; i++) near.look(eye, () => true);
    expect(squares).not.toHaveBeenCalled();
    squares.mockRestore();
    expect(asked).toBe(100);
  });
});

describe("a file", () => {
  it("is loaded once for all its copies, and one at a time, nearest first", async () => {
    const { loads, frame, settle } = scene({ a: 10, b: 10, c: 10 }, [{ file: "c", x: 5 }, { file: "a", x: 1 }, { file: "b", x: 3 }, { file: "a", x: 2 }]);
    frame(at(0));
    frame(at(0));
    expect(loads).toEqual(["a"]);
    await settle(at(0));
    expect(loads).toEqual(["a", "b", "c"]);
  });

  it("isn't shown before it can be drawn without a stop, nor worked on when a frame has no time", async () => {
    const { frame, covered, open, near } = scene({ chair: 100 }, [{ file: "chair", x: 1 }]);
    open.ready = false;
    frame(at(0));
    await arrive();
    for (let i = 0; i < 5; i++) frame(at(0), () => false);
    expect(near.group.children).toHaveLength(0);
    for (let i = 0; i < 5; i++) frame(at(0));
    expect(near.group.children).toHaveLength(1);
    expect(covered.size).toBe(0);
    open.ready = true;
    frame(at(0));
    expect(covered.size).toBe(1);
  });

  it("that can't be had leaves the plain body, holds up nothing, and is asked for again when the model is drawn again", async () => {
    const { settle, covered, loads, near, list } = scene({ gone: null, chair: 100 }, [{ file: "gone", x: 1 }, { file: "chair", x: 2 }]);
    await settle(at(0));
    expect([...covered]).toEqual(["chair1"]);
    expect(loads).toEqual(["gone", "chair"]);
    near.set(list);
    await settle(at(0));
    expect(loads).toEqual(["gone", "chair", "gone"]);
  });

  it("is taken anew when the model gets its own copy, and stays when nothing changed", async () => {
    const { near, loads, open, settle, list, instances } = scene({ lamp: 100 }, [{ file: "lamp", x: 1 }]);
    await settle(at(0));
    near.set(list);
    await settle(at(0));
    expect(loads).toEqual(["lamp"]);
    open.kept = true;
    near.set(list);
    await settle(at(0));
    expect([loads, instances()]).toEqual([["lamp", "lamp"], 1]);
  });

  it("stays plain while its plain body can't be taken out of the picture", async () => {
    const { settle, covered, open, near } = scene({ chair: 100 }, [{ file: "chair", x: 1 }]);
    open.cover = false;
    await settle(at(0));
    expect(covered.size).toBe(0);
    open.cover = true;
    near.again();
    await settle(at(0));
    expect(covered.size).toBe(1);
  });

  it("nobody is near is let go of when there are many", async () => {
    const names = Array.from({ length: 30 }, (_, i) => `f${i}`);
    const { settle, near, loads } = scene(Object.fromEntries(names.map((name) => [name, 10])), names.map((file, i) => ({ file, x: i * 40 })));
    for (let i = 0; i < 30; i++) await settle(at(i * 40));
    expect(loads).toHaveLength(30);
    expect(near.group.children.length).toBeLessThanOrEqual(14);
    await settle(at(29 * 40));
    expect(loads).toHaveLength(30);
  });

  it("nobody is near is let go of when it is heavy", async () => {
    const { settle, near } = scene({ a: 150_000, b: 150_000 }, [{ file: "a", x: 0 }, { file: "b", x: 100 }]);
    await settle(at(0));
    await settle(at(100));
    await settle(at(200));
    expect(near.group.children).toHaveLength(1);
  });
});

describe("the limits", () => {
  const drawn = (near: NearFiles, triangles: (id: string) => number, covered: ReadonlySet<string>) => {
    expect(near.size).toBeLessThanOrEqual(MOST_COPIES);
    const sum = [...covered].reduce((all, id) => all + triangles(id), 0);
    expect(sum).toBeLessThanOrEqual(MOST_TRIANGLES);
    return sum;
  };

  it("leave one very heavy file its room and the others theirs", async () => {
    const small = Array.from({ length: 12 }, (_, i) => ({ file: "chair", x: 2 + i / 4 }));
    const { near, settle, covered } = scene({ statue: 200_000, chair: 1000 }, [{ file: "statue", x: 1 }, { file: "statue", x: 1.5 }, ...small]);
    await settle(at(0));
    expect(covered.has(asElementId("statue0"))).toBe(true);
    expect(covered.has(asElementId("statue1"))).toBe(false);
    expect(covered.size).toBe(13);
    drawn(near, (id) => (id.startsWith("statue") ? 200_000 : 1000), covered);
  });

  it("give 60 copies of one file at most half, and the others the rest", async () => {
    const copies = Array.from({ length: 60 }, (_, i) => ({ file: "statue", x: 0.5 + i / 100 }));
    const others = Array.from({ length: 20 }, (_, i) => ({ file: "chair", x: 3 + i / 10 }));
    const { near, settle, covered } = scene({ statue: 5000, chair: 1000 }, [...copies, ...others]);
    await settle(at(0));
    expect([...covered].filter((id) => id.startsWith("statue"))).toHaveLength(MOST_TRIANGLES / 2 / 5000);
    expect([...covered].filter((id) => id.startsWith("chair"))).toHaveLength(20);
    drawn(near, (id) => (id.startsWith("statue") ? 5000 : 1000), covered);
  });

  it("leave a file that never fits plain", async () => {
    const { settle, covered, near } = scene({ palace: MOST_TRIANGLES + 1, chair: 100 }, [{ file: "palace", x: 1 }, { file: "chair", x: 2 }]);
    await settle(at(0));
    expect([...covered]).toEqual(["chair1"]);
    expect(near.group.children).toHaveLength(1);
  });

  it("hold for copies of very light files too", async () => {
    const { settle, covered } = scene({ chair: 10 }, Array.from({ length: 300 }, (_, i) => ({ file: "chair", x: i / 100 })));
    await settle(at(0));
    expect(covered.size).toBe(MOST_COPIES);
  });
});

describe("a part someone else draws", () => {
  it("has no file until it is given back, whoever gave up first", async () => {
    const { near, frame, settle, covered } = scene({ chair: 100 }, [{ file: "chair", x: 1 }, { file: "chair", x: 2 }]);
    await settle(at(0));
    const first = near.hold(asElementId("chair0")), second = near.hold(asElementId("chair0"));
    frame(at(0));
    expect([...covered]).toEqual(["chair1"]);
    first();
    frame(at(0));
    expect([...covered]).toEqual(["chair1"]);
    second();
    frame(at(0));
    expect(covered.size).toBe(2);
  });

  it("gets its file along, where the part stands", async () => {
    const { near, settle } = scene({ chair: 100 }, [{ file: "chair", x: 1 }, { file: "chair", x: 2 }]);
    expect(near.apart(asElementId("chair1"))).toBeNull();
    await settle(at(0));
    const [mesh] = near.apart(asElementId("chair1")) ?? [];
    const place = new THREE.Matrix4();
    mesh?.getMatrixAt(0, place);
    expect(new THREE.Vector3().setFromMatrixPosition(place).toArray()).toEqual([2, 0, 0]);
  });
});

it("a picture that is kept shows plain bodies, and the next one files again", async () => {
  const { near, settle, frame, covered, instances } = scene({ chair: 100 }, [{ file: "chair", x: 1 }]);
  await settle(at(0));
  near.clear();
  expect([covered.size, instances()]).toEqual([0, 0]);
  expect(frame(at(0))).toBe(true);
  expect(covered.size).toBe(1);
});

describe("where a file stands", () => {
  const box = new THREE.BoxGeometry(1, 2, 3).translate(0.4, 1, 0.2);
  const list = (name: string) => new Float32Array(box.getAttribute(name).array);
  const uri = glbToDataUri(buildProceduralGlb([{ name: "body", positions: list("position"), normals: list("normal"), indices: new Uint32Array(box.index?.array ?? []), material: { name: "paint", baseColorFactor: [1, 1, 1, 1], metallicFactor: 0, roughnessFactor: 1 } }]));
  const file: PartVisualAsset = { format: "glb", uri };
  const mirrored = new THREE.Matrix4().makeScale(1, 1, -1);

  it.each<[string, Partial<PartVisualAsset>, FilePart["placement"], boolean]>([
    ["plain", {}, { position: [4, 1, -2], yawRad: 0 }, false],
    ["turned in plan", {}, { position: [4, 1, -2], yawRad: 0.7 }, false],
    ["scaled", { scale: 0.4 }, { position: [4, 1, -2], yawRad: 0.7 }, false],
    ["moved and tilted by its type", { offsetMm: [100, 250, -300], rotationDeg: [90, 20, -35], scale: 1.5 }, { position: [4, 1, -2], yawRad: -1.2 }, false],
    ["turned over", { offsetMm: [100, 250, -300] }, { position: [4, 1, -2], yawRad: 0.7, mount: "turned_over" }, false],
    ["on its side", { rotationDeg: [0, 30, 0], scale: 2 }, { position: [4, 1, -2], yawRad: 0.7, mount: "on_side" }, false],
    ["mirrored in the file", { scale: 2 }, { position: [4, 1, -2], yawRad: 0.7, mount: "on_side" }, true],
  ])("is where its part would have it alone: %s", async (_name, more, placement, mirror) => {
    const asset: PartVisualAsset = { ...file, ...more };
    const manager = new VisualAssetManager();
    const prototype = await manager.file(asset);
    if (!prototype) throw new Error("no file");
    if (mirror) prototype.children[0]?.applyMatrix4(mirrored);
    const root = new THREE.Group();
    await new Promise<void>((done) => { manager.mount(root, "thing", asset, placement, done); });
    root.updateMatrixWorld(true);
    const alone: THREE.Matrix4[] = [];
    root.traverse((object) => { if (object instanceof THREE.Mesh) alone.push(object.matrixWorld); });

    const near = new NearFiles({ load: async () => meshesOfFile(prototype), source: ({ uri }) => uri, look: (mesh) => mesh.look(1), cover: () => true, ready: () => true, moved: () => undefined, redraw: () => undefined });
    near.set([{ id: asElementId("thing"), asset, placement, radius: 1 }]);
    for (let i = 0; i < 5; i++) {
      near.look(at(4, 1, 0), () => true);
      await arrive();
    }
    const grouped = near.group.children.map((mesh) => {
      const own = new THREE.Matrix4();
      if (mesh instanceof THREE.InstancedMesh) mesh.getMatrixAt(0, own);
      // three takes a mesh's own matrix for which way its faces look.
      expect(mesh.matrix.determinant() < 0).toBe(mirror);
      return own.premultiply(mesh.matrixWorld);
    });
    expect(grouped).toHaveLength(1);
    expect(alone).toHaveLength(1);
    grouped[0]?.elements.forEach((value, i) => { expect(value).toBeCloseTo(alone[0]?.elements[i] ?? NaN, 5); });
  });

  it("follows its part's mount: what the type draws on top is below when it is turned over", async () => {
    const root = new THREE.Group();
    await new Promise<void>((done) => { new VisualAssetManager().mount(root, "thing", file, { position: [0, 0, 0], yawRad: 0, mount: "turned_over" }, done); });
    expect(new THREE.Box3().setFromObject(root).max.y).toBeCloseTo(0, 5);
  });
});
