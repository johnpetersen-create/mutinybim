/**
 * @jest-environment node
 *
 * Skins on the graphics card: shapes made once for all who wear them, bent by
 * their bodies' matrices, and nothing read vertex by vertex to do it.
 */
import * as THREE from "three";
import { DEFAULT_SETTINGS, asRevision, exampleFoldingLeaves, isPartModel3, meshFileBodies, meshFileId, partBodyMeshes, paintPart, setPartMeshProvider, writeSkinFile, type ModelState, type PartMaterial, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { MeshCache } from "@permitzip/bim-geometry";
import { nodeManifoldEngine } from "../../bim-geometry/testing/node-manifold";
import { modelSolids, partTypeMeshes, partTypeSkins } from "../src/native-geometry";
import { BodySkeleton, SkinShapes, WornSkins, type SkinFinish } from "../src/skin-meshes";
import { Wardrobe, type WardrobeHost } from "../src/walk-avatars";
import { WalkCourseRun } from "../src/walk-course";
import { avatar } from "../src/walk-together";

beforeAll(async () => setPartMeshProvider(new MeshCache(await nodeManifoldEngine())));
afterAll(() => setPartMeshProvider(null));

type Textures = NonNullable<PartMaterial["textures"]>;
const plain = exampleFoldingLeaves();
const VALUES = { fold_q: 0.6 };
/** The folding leaves with a cloth from the fixed frame over every leaf. */
function draped(): PartTypeDefinition {
  const { model } = plain;
  if (!model || !isPartModel3(model)) throw new Error("the leaves have joints");
  const ids = ["ground", ...model.bodies.map((b) => b.id)];
  const cloth = {
    kind: "skin", id: "cloth", name: "Cloth", operation: "join", material: "#336699",
    patches: [{ around: 6, rings: ids.map((id, i) => ({ at: { x: i * 300, y: 0, z: 500 }, radius: 60, follow: { [id]: 1 } })), materials: [{ material: "#cc3333", rings: [0, 1] }] }],
  } satisfies (typeof model.features)[number];
  return {
    ...plain, typeName: "Draped", model: { ...model, features: [...model.features, cloth] },
    behaviors: [{ kind: "avatar", motions: [{ when: "still", poses: [{ values: VALUES }] }, { when: "walk", strideMm: 800, poses: [{ values: { fold_q: 0.1 } }, { values: { fold_q: 0.8 } }] }] }],
  };
}

const material = new THREE.MeshStandardMaterial();
/** What the wardrobes below were asked to keep. */
const claims: (() => void)[] = [];
const giveUpClaims = () => claims.splice(0).forEach((giveUp) => giveUp());
afterEach(giveUpClaims);
/** A wardrobe that has made these already. */
const wardrobeOf = (types: Record<string, PartTypeDefinition>) => {
  const from: WardrobeHost = {
    definition: (id) => types[id] ?? null, types: () => Object.entries(types), meshes: (d) => partTypeMeshes(d, "skins"), skins: (d) => partTypeSkins(d, "skins"), material: () => material,
  };
  const wardrobe = new Wardrobe(from);
  for (const definition of Object.values(types)) claims.push(wardrobe.claim(definition));
  wardrobe.step(() => true);
  return wardrobe;
};
const skinned = (root: THREE.Object3D): THREE.SkinnedMesh[] => {
  const out: THREE.SkinnedMesh[] = [];
  root.traverse((o) => { if (o instanceof THREE.SkinnedMesh) out.push(o); });
  return out;
};
const only = <T>(list: readonly T[]): T => {
  const [first] = list;
  if (first === undefined) throw new Error("nothing there");
  return first;
};
/** Where the graphics card draws a vertex: by the matrices it is sent, not by the bones' own places. */
const drawnAt = ({ geometry, skeleton }: THREE.SkinnedMesh, i: number): THREE.Vector3 => {
  const { position, skinIndex, skinWeight } = geometry.attributes;
  const at = new THREE.Vector3();
  for (let k = 0; k < 4; k++) {
    const point = new THREE.Vector3().fromBufferAttribute(position as THREE.BufferAttribute, i);
    at.addScaledVector(point.applyMatrix4(new THREE.Matrix4().fromArray(skeleton.boneMatrices!, skinIndex!.getComponent(i, k) * 16)), skinWeight!.getComponent(i, k));
  }
  return at;
};
const STILL = { seconds: 1, movedM: 0, pitch: 0, eyeHeightM: 1.6, crouched: false, airborne: false, seated: false, reach: 0 };

describe("a worn skin", () => {
  it("sends the next pose to the bone texture after the first draw", () => {
    const skeleton = new BodySkeleton(["arm"]);
    try {
      skeleton.update();
      skeleton.computeBoneTexture();
      const texture = skeleton.boneTexture!;
      const version = texture.version;
      skeleton.place([{ id: "arm", transform: new THREE.Matrix4().makeTranslation(1250, -500, 250).elements }]);
      skeleton.update();
      expect(texture.version).toBeGreaterThan(version);
      expect(Array.from(texture.image.data!.slice(12, 15))).toEqual([1.25, -0.5, 0.25]);
    } finally {
      skeleton.dispose();
    }
  });

  it("is where the kernel puts it, point for point", () => {
    const definition = draped();
    const figure = wardrobeOf({ draped: definition }).figure(definition);
    if (!figure) throw new Error("not drawn");
    figure.step(STILL);
    const mesh = only(skinned(figure.root));
    const box = new THREE.Box3();
    for (let i = 0; i < mesh.geometry.attributes.position!.count; i++) box.expandByPoint(drawnAt(mesh, i));
    const { bounds } = only(partBodyMeshes(definition, VALUES).filter((b) => b.id === "cloth")).mesh;
    const still = only(partBodyMeshes(definition).filter((b) => b.id === "cloth")).mesh.bounds;
    box.min.toArray().forEach((v, k) => expect(v * 1000).toBeCloseTo(bounds.min[k]!, 1));
    box.max.toArray().forEach((v, k) => expect(v * 1000).toBeCloseTo(bounds.max[k]!, 1));
    expect(bounds).not.toEqual(still);
    figure.dispose();
  });

  it("shares its shapes and materials between wearers, each on bones of its own, freed with the last", () => {
    const definition = draped();
    const wardrobe = wardrobeOf({ draped: definition });
    const [a, b] = [wardrobe.figure(definition)!, wardrobe.figure(definition)!];
    const [ones, twos] = [skinned(a.root), skinned(b.root)];
    expect(ones.map((m) => m.geometry)).toEqual(twos.map((m) => m.geometry));
    expect(ones).toHaveLength(3);
    expect(new Set(ones.map((m) => m.skeleton)).size).toBe(1);
    expect(only(ones).skeleton).not.toBe(only(twos).skeleton);
    const held = Float32Array.from(only(twos).skeleton.boneMatrices!);
    a.step(STILL);
    expect(only(twos).skeleton.boneMatrices).toEqual(held);
    expect(only(ones).skeleton.boneMatrices).not.toEqual(held);
    giveUpClaims();
    const freed = jest.fn();
    for (const m of ones) m.geometry.addEventListener("dispose", freed);
    a.dispose();
    expect(freed).not.toHaveBeenCalled();
    b.dispose();
    expect(freed).toHaveBeenCalledTimes(3);
  });

  it("moves without a vertex being read or written, and is never culled while in sight", () => {
    const definition = draped();
    const figure = wardrobeOf({ draped: definition }).figure(definition)!;
    const meshes = skinned(figure.root);
    const versions = () => meshes.flatMap((m) => Object.values(m.geometry.attributes).map((a) => (a as THREE.BufferAttribute).version));
    const before = versions();
    const reads = jest.spyOn(THREE.SkinnedMesh.prototype, "applyBoneTransform");
    figure.root.updateMatrixWorld(true);
    const seen = new THREE.Frustum().setFromProjectionMatrix(new THREE.PerspectiveCamera(60, 1, 0.1, 100).projectionMatrix.clone().multiply(new THREE.Matrix4().makeTranslation(0, -0.5, -8)));
    for (let i = 0; i < 40; i++) {
      figure.step({ ...STILL, seconds: 1 / 60, movedM: 0.03 });
      expect(seen.intersectsObject(only(meshes))).toBe(true);
    }
    expect(reads).not.toHaveBeenCalled();
    reads.mockRestore();
    expect(versions()).toEqual(before);
    const ball = only(meshes).boundingSphere!;
    for (let i = 0; i < only(meshes).geometry.attributes.position!.count; i++) expect(ball.distanceToPoint(drawnAt(only(meshes), i))).toBeLessThan(1e-4);
  });

  it.each([["nothing in common", {}, 700], ["nearly all of it", { ground: 0.95 }, 35]])("tears apart nothing and drags nothing along, at any distance, where two of one colour only touch and follow %s", (_, shared: Record<string, number>, apart) => {
    const plainly = draped();
    const { model } = plainly;
    if (!model || !isPartModel3(model)) throw new Error("the leaves have joints");
    const leaf = model.bodies[0]!.id;
    const flap = (follow: Record<string, number>, up: number) => ({ around: 24, rings: [0, up / 2, up].map((dz) => ({ at: { x: 400, y: 0, z: 500 + dz }, radius: 60, follow })) });
    // Two skins, as patches of one that meet are one surface.
    const flapOf = (id: string, follow: Record<string, number>, up: number) => ({ kind: "skin", id, name: id, operation: "join", material: "#336699", patches: [flap(follow, up)] }) satisfies (typeof model.features)[number];
    const definition: PartTypeDefinition = { ...plainly, model: { ...model, features: [...model.features.filter((f) => f.id !== "cloth"), flapOf("under", { ground: 1 }, -100), flapOf("over", { ...shared, [leaf]: 1 - (shared.ground ?? 0) }, 100)] } };
    const worn = new SkinShapes(partTypeSkins(definition, "touching"), () => material).worn();
    const meshes = skinned(worn.root);
    const longest = (mesh: THREE.SkinnedMesh) => {
      const index = Array.from(mesh.geometry.index!.array);
      return Math.max(...index.map((v, i) => drawnAt(mesh, v).distanceTo(drawnAt(mesh, index[i % 3 === 2 ? i - 2 : i + 1]!))));
    };
    const together = meshes.map(longest);
    worn.place([{ id: leaf, transform: new THREE.Matrix4().makeTranslation(0, 0, 700).elements }]);
    expect(meshes).toHaveLength(3);
    meshes.forEach((mesh, i) => {
      expect(longest(mesh)).toBeCloseTo(together[i]!, 3);
      // Two rims were at one height: one stays there, and the other goes as far as what it follows takes it.
      const heights = new Set(Array.from(mesh.geometry.index!.array, (v) => Math.round(drawnAt(mesh, v).z * 1000)));
      expect([500, 500 + apart].map((z) => heights.has(z))).toEqual([true, true]);
    });
    worn.dispose();
  });

  it("draws fewer triangles from further away, by its own size", () => {
    const worn = new SkinShapes(partTypeSkins(draped(), "skins"), () => material).worn();
    const camera = new THREE.PerspectiveCamera();
    const shown = (away: number) => {
      camera.position.set(away, 0, 0);
      camera.updateMatrixWorld();
      worn.root.update(camera);
      return skinned(worn.root).filter((m) => m.visible).map((m) => m.geometry.index!.count / 3);
    };
    const [near, middle, far] = [only(shown(0.5)), only(shown(2)), only(shown(80))];
    expect(near).toBeGreaterThan(middle * 3);
    expect(middle).toBeGreaterThan(far * 3);
    worn.dispose();
  });

  it("keeps a light figure from a file whole a few steps away, fingertips and all, and thins a heavy one", () => {
    // A slim cone with its tip in the middle, as a file has it: the same surface at every level, or one little coarser.
    const cone = (around: number) => {
      const [skin] = partTypeSkins(draped(), "skins");
      if (!skin) throw new Error("the leaves are draped");
      const ring = Array.from({ length: around }, (_, i) => (i / around) * 2 * Math.PI);
      const count = around + 1;
      const positions = Float32Array.from([0, 0, 1000, ...ring.flatMap((a) => [4 * Math.cos(a), 4 * Math.sin(a), 990])]);
      const surface = {
        ...only(skin.levels), positions, normals: Float32Array.from({ length: count * 3 }, (_, i) => (i % 3 === 2 ? 1 : 0)), uvs: new Float32Array(count * 2), pictureUvs: new Float32Array(count * 2),
        bodyIndex: new Uint16Array(count * 4), bodyWeight: Float32Array.from({ length: count * 4 }, (_, i) => (i % 4 === 0 ? 1 : 0)),
        parts: [{ indices: Uint32Array.from(ring.flatMap((_, i) => [0, i + 1, ((i + 1) % around) + 1])) }],
      };
      const worn = new SkinShapes([{ ...skin, levels: [surface, surface, surface] }], () => material).worn();
      return worn.root.levels.map(({ object }) => (object instanceof THREE.SkinnedMesh ? object.geometry.index?.count ?? 0 : 0) / 3);
    };
    const [near, middle, far] = cone(24);
    expect([near, middle]).toEqual([24, 24]);
    expect(far).toBeLessThan(24);
    expect(cone(9000)[1]).toBeLessThan(9000);
  });

  it("wears a painting as the surface unrolls, or on the sides it names, without squeezing it into a seam from far off", () => {
    const plainly = draped();
    const own = { id: "part.cloth", name: "Cloth", color: "#336699" } as const;
    const painted = (laying: Pick<Textures, "fit" | "faces">) => {
      const textures: Textures = { ...laying, paint: { color: { width: 64, height: 64, marks: [] } } };
      const definition = paintPart(plainly, { ...own, textures }, { replaces: "#336699" });
      if (!definition) throw new Error("nothing painted");
      const seen: SkinFinish[] = [];
      const cloth = new THREE.MeshStandardMaterial({ map: new THREE.Texture() });
      const shapes = new SkinShapes(partTypeSkins(definition, "painted"), (of) => { seen.push(of); return of.finish ? cloth : material; }, (of) => of.finish?.textures);
      const { root } = shapes.worn();
      expect(seen.map((of) => of.finish?.name)).toEqual(expect.arrayContaining(["Cloth", undefined]));
      return skinned(root).map((mesh) => {
        const { groups, index, attributes } = mesh.geometry;
        const group = groups.find((g) => [mesh.material].flat()[g.materialIndex!] === cloth)!;
        return { uv: attributes.uv!, uv1: attributes.uv1!, corners: Array.from(index!.array.slice(group.start, group.start + group.count)) };
      });
    };
    const across = ({ uv1, corners }: ReturnType<typeof painted>[number]) => {
      let most = 0;
      for (let i = 0; i < corners.length; i += 3) {
        const u = corners.slice(i, i + 3).map((v) => uv1.getX(v));
        most = Math.max(most, Math.max(...u) - Math.min(...u));
      }
      return most;
    };
    // Six sides to the cloth: no triangle may take in more than its share, on the seam or off it.
    for (const level of painted({ fit: "once" })) expect(across(level)).toBeLessThan(0.45);
    for (const level of painted({ fit: "once", faces: ["top"] })) {
      const u = level.corners.map((v) => level.uv1.getX(v));
      // Off it, or over the whole of the side it names.
      expect(Math.min(...u)).toBe(-1);
      expect(Math.max(...u)).toBeCloseTo(1, 5);
      expect(across(level)).toBeLessThanOrEqual(1);
    }
  });

  it("draws plain colours as one, and keeps a material with a picture by itself", () => {
    const red = new THREE.MeshStandardMaterial({ color: "#cc3333" });
    const blue = new THREE.MeshStandardMaterial({ color: "#336699" });
    const shapes = (first: THREE.Material) => {
      const wanted = new SkinShapes(partTypeSkins(draped(), "skins"), ({ materialId }) => (materialId === "#cc3333" ? first : blue));
      const [mesh] = skinned(wanted.worn().root);
      if (!mesh) throw new Error("not drawn");
      return { mesh, materials: [mesh.material].flat(), done: () => wanted.dispose() };
    };
    const plain = shapes(red);
    expect(plain.materials).toHaveLength(1);
    const { color } = plain.mesh.geometry.attributes;
    const seen = new Set(Array.from({ length: color!.count }, (_, i) => new THREE.Color().fromBufferAttribute(color as THREE.BufferAttribute, i).getHexString()));
    expect([...seen].sort()).toEqual(["336699", "cc3333"]);
    plain.done();
    const pictured = shapes(new THREE.MeshStandardMaterial({ map: new THREE.Texture() }));
    expect(pictured.materials).toHaveLength(2);
    expect(pictured.mesh.geometry.groups).toHaveLength(2);
    pictured.done();
  });

  it("does nothing for someone out of sight, or standing still far off, and catches up when seen", () => {
    const definition = draped();
    const place = jest.spyOn(WornSkins.prototype, "place");
    const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 200);
    camera.updateMatrixWorld(true);
    const frames = (z: number, movedM: number) => {
      const pose = { x: 0, y: 0, z, yaw: 0, pitch: 0, eyeHeight: 1.65, avatar: "draped" };
      const them = avatar({ id: "a", name: "A", pose }, 0, wardrobeOf({ draped: definition }));
      for (let i = 0; i < 200; i++) them.step(1 / 60, camera);
      place.mockClear();
      for (let i = 1; i <= 30; i++) {
        them.target = { ...pose, x: movedM * i };
        them.step(1 / 60, camera);
      }
      const during = place.mock.calls.length;
      // Turned to face them.
      them.target = { ...pose, z: -5, x: movedM * 30 };
      for (let i = 0; i < 60; i++) them.step(1 / 60, camera);
      const after = place.mock.calls.length - during;
      them.dispose();
      return { during, after };
    };
    expect(frames(-5, 0.03).during).toBe(30);
    // Behind the camera, however much they walk.
    expect(frames(6, 0.03)).toEqual({ during: 0, after: expect.any(Number) });
    expect(frames(6, 0.03).after).toBeGreaterThan(0);
    // In view, 30 m off: only a walk costs anything.
    expect(frames(-30, 0).during).toBe(0);
    expect(frames(-30, 0.03).during).toBe(30);
    place.mockRestore();
  });

  it("is worn by someone nobody plays, too", () => {
    const run = new WalkCourseRun(new THREE.Scene(), {
      version: 1, radiusMm: 800, checkpoints: [{ label: "In", x: 0, y: 0, z: 0 }, { label: "Out", x: 4000, y: 0, z: 0 }], guide: { name: "Scout", speedMmPerSec: 1000, avatar: "draped" },
    }, jest.fn(), wardrobeOf({ draped: draped() }));
    const pose = { x: 0, y: 0, z: 3, yaw: 0, pitch: 0, eyeHeight: 1.65 };
    run.step(pose, new THREE.PerspectiveCamera(), 0.1);
    const body = run.group.getObjectByName("Course guide (NPC)")!;
    const { boneMatrices } = only(skinned(body)).skeleton;
    // The last leaf hangs folded, not flat as it is drawn.
    expect(Array.from(boneMatrices!.slice(-16))).not.toEqual(new THREE.Matrix4().toArray());
    run.dispose();
  });

  it("draws nothing in place of a part whose file hasn't come yet, and says nothing is wrong", () => {
    const file = writeSkinFile({
      bones: [{ name: "Root", parent: -1, at: [0, 0, 0] }], positions: Float32Array.from([0, 0, 0, 900, 0, 0, 0, 0, 900]), normals: Float32Array.from([0, 1, 0, 0, 1, 0, 0, 1, 0]), uvs: new Float32Array(6),
      boneIndex: new Uint16Array(12), boneWeight: Float32Array.from([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]), indices: Uint32Array.from([0, 1, 2]), pieces: [{ material: 0, from: 0, count: 3 }],
      materials: [{ name: "Sail", color: "#336699", metalness: 0, roughness: 0.8, bothSides: true }], pictures: [], moves: [], notes: [],
    }, { title: "Sail", author: "The tests", license: "CC0-1.0" });
    if (typeof file === "string" || !plain.model || !isPartModel3(plain.model)) throw new Error("a sail on the leaves");
    const { digest } = file.info;
    const sail = { kind: "skin", id: "sail", name: "Sail", operation: "join", patches: [], surface: { fileId: meshFileId(digest), contentHash: digest, bones: ["ground"], materials: ["#336699"] } } satisfies (typeof plain.model.features)[number];
    const definition: PartTypeDefinition = { ...plain, model: { ...plain.model, features: [...plain.model.features, sail] } };
    const base = { version: 1, partition: { discipline: "general", level: "L1" }, provenance: null };
    const elements = {
      t1: { ...base, id: "t1", kind: "part_type", definition, source: "project" },
      p1: { ...base, id: "p1", kind: "part", typeId: "t1", mark: "P-1", values: {}, position: { x: 0, y: 0 }, rotationDeg: 0, offsetMm: 0, hostId: null },
    } as unknown as ModelState["elements"];
    const model: ModelState = { modelId: "m-sail", revision: asRevision(1), elements, connections: [], settings: DEFAULT_SETTINGS };
    expect(modelSolids(model)).toEqual([]);
    expect(partTypeSkins(definition, "m-sail")).toEqual([]);
    expect(meshFileBodies.add("m-sail", digest, file.bytes)).toBeNull();
    expect(modelSolids(model).length).toBeGreaterThan(0);
    meshFileBodies.clear();
  });
});
