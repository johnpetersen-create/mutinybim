/**
 * @jest-environment jsdom
 *
 * Bodies whose material is cut-out tufts are covered with cards: alike bodies
 * are one kind, drawn as instances, and no kind goes over its limit. The body
 * stays where it is for picking.
 */
import * as THREE from "three";
import { exportThreeSceneToGlb } from "../src/realistic-pipeline";
import { MOST_CARDS, MOST_STANDING, TuftField, TuftMaterial, coverWith, topWith, tuftShapes, type Tuft } from "../src/tufts";

const leaves: Tuft = { material: new TuftMaterial({ map: new THREE.Texture(), color: new THREE.Color(1, 1, 1), roughness: 0.8 }), width: 0.5, height: 0.5, stem: "wood" };
const bark = new THREE.MeshStandardMaterial();
const crownMaterial = new THREE.MeshStandardMaterial();
coverWith(crownMaterial, leaves);

function body(shape: THREE.BufferGeometry, material: THREE.Material, owner: string, x: number, y = 0, z = 0): THREE.Mesh {
  const mesh = new THREE.Mesh(shape, material);
  mesh.position.set(x, y, z);
  mesh.userData.elementId = owner;
  return mesh;
}
/** A trunk and a crown in one material, as a script may well draw a tree. */
const tree = (owner: string, x: number) => [body(new THREE.CylinderGeometry(0.12, 0.12, 2.2), crownMaterial, owner, x, 1.1), body(new THREE.SphereGeometry(1.5, 12, 8), crownMaterial, owner, x, 3.4)];
const scene = (...meshes: THREE.Mesh[]) => new THREE.Group().add(...meshes);
const named = (field: TuftField, name: string) => field.group.children.filter((one): one is THREE.InstancedMesh => one instanceof THREE.InstancedMesh && one.name === name);
const triangles = (shape: THREE.BufferGeometry | undefined) => (shape?.index?.count ?? 0) / 3;
const field = () => new TuftField((id) => (id === "wood" ? bark : id === "blades" ? crownMaterial : undefined));

it("covers alike bodies as instances of one kind, whoever they belong to, and gives a trunk its bark", () => {
  const tufts = field();
  expect(tufts.sync([scene(...tree("a", 0), ...tree("b", 9))])).toBe(true);
  expect(named(tufts, "tufts:0")).toHaveLength(1);
  expect(named(tufts, "tufts:stem").map(({ count, material }) => [count, material])).toEqual([[2, bark]]);
  const shadow = named(tufts, "tufts:shadow")[0]!;
  expect([shadow.count, shadow.castShadow, named(tufts, "tufts:0")[0]!.castShadow]).toEqual([2, true, false]);
  // Each plant is a little different in color, and always the same.
  const tint = (i: number) => { const color = new THREE.Color(); shadow.getColorAt(i, color); return color.getHexString(); };
  expect(tint(0)).not.toBe(tint(1));
});

it("hides a body it covers, which can still be picked, and gives it back what it wore", () => {
  const [, crown] = tree("a", 0), root = scene(crown!), tufts = field();
  tufts.sync([root]);
  expect((crown!.material as THREE.Material).visible).toBe(false);
  const ray = new THREE.Raycaster(new THREE.Vector3(0, 3.4, 9), new THREE.Vector3(0, 0, -1));
  expect(ray.intersectObjects([root, tufts.group], true).map(({ object }) => object)).toContain(crown);
  expect(ray.intersectObject(tufts.group, true)).toEqual([]);
  crown!.visible = false;
  tufts.sync([root]);
  expect(crown!.material).toBe(crownMaterial);
  expect(tufts.group.children).toEqual([]);
  expect(tufts.sync([root])).toBe(false);
});

it("keeps to its limit however large the body is, and makes the same body the same way", () => {
  const huge = [{ shape: new THREE.SphereGeometry(20, 24, 16), matrix: new THREE.Matrix4() }];
  const { levels, stem } = tuftShapes("x", huge, leaves);
  levels.forEach((shape, i) => {
    expect(triangles(shape)).toBeLessThanOrEqual(MOST_CARDS[i as 0 | 1 | 2] * 2);
    expect(triangles(shape)).toBeGreaterThan(MOST_CARDS[i as 0 | 1 | 2]);
    expect([...shape.getAttribute("position").array].every(Number.isFinite)).toBe(true);
  });
  expect(stem).toBeNull();
  expect(tuftShapes("x", huge, leaves).levels[2]!.getAttribute("position").array).toEqual(levels[2]!.getAttribute("position").array);
});

it("takes only upright bodies for stems, also short ones, and keeps limbs inside the crown", () => {
  const at = (shape: THREE.BufferGeometry, y: number) => ({ shape, matrix: new THREE.Matrix4().makeTranslation(0, y, 0) });
  expect(tuftShapes("hedge", [at(new THREE.BoxGeometry(4, 0.6, 0.6), 0.5)], leaves).stem).toBeNull();
  const { stem } = tuftShapes("fir", [at(new THREE.CylinderGeometry(0.1, 0.1, 0.9, 16), 0.45), at(new THREE.ConeGeometry(1.4, 4, 12, 8), 2.8)], leaves);
  const { array } = stem!.getAttribute("position");
  for (let i = 0; i < array.length; i += 3) {
    const y = array[i + 1]!, wide = Math.hypot(array[i]!, array[i + 2]!);
    if (y > 1) expect(wide).toBeLessThan(1.4 * (4.8 - y) / 4 + 0.15);
    // As thick as it was drawn, a little wider at the foot.
    else expect(wide).toBeLessThan(0.2);
  }
});

it("keeps to its limit on thin blades too, however finely they are cut, without going through every one", () => {
  const blades = (count: number) => Array.from({ length: count }, (_, i) => ({ shape: new THREE.ConeGeometry(0.02, 1.2, 4), matrix: new THREE.Matrix4().makeTranslation((i % 40) / 10, 0.6, Math.floor(i / 40) / 10) }));
  const cut = (height: number): Tuft => ({ material: leaves.material, width: height, height });
  const all = (bodies: ReturnType<typeof blades>, height: number) => tuftShapes("blades", bodies, cut(height)).levels.map((shape) => triangles(shape) / 2);
  // As many as fit: one more or less is a matter of rounding.
  for (const height of [0.05, 0.001]) all(blades(400), height).forEach((cards, level) => {
    expect(cards).toBeLessThanOrEqual(MOST_CARDS[level as 0 | 1 | 2]);
    expect(cards).toBeGreaterThanOrEqual(MOST_CARDS[level as 0 | 1 | 2] - 1);
  });
  // A hundred million strips to a blade.
  const drawn = jest.spyOn(Math, "sin");
  expect(Math.max(...all(blades(10), 1e-8))).toBeLessThanOrEqual(MOST_CARDS[0]);
  expect(drawn.mock.calls.length).toBeLessThan(200_000);
  drawn.mockRestore();
  // Blades beside a full crown share its limit, and neither goes without.
  const both = [...blades(400), { shape: new THREE.SphereGeometry(3, 16, 12), matrix: new THREE.Matrix4().makeTranslation(9, 3, 0) }];
  const { levels: [near] } = tuftShapes("both", both, cut(0.05));
  expect(triangles(near) / 2).toBeLessThanOrEqual(MOST_CARDS[0]);
  const { array } = near!.getAttribute("position");
  const crown = Array.from({ length: array.length / 3 }, (_, i) => array[i * 3]!).filter((x) => x > 5).length / 4;
  expect(crown).toBeGreaterThan(100);
  expect(triangles(near) / 2 - crown).toBeGreaterThan(100);
});

it("covers a body again when it has other sides between the same corners", () => {
  const corners = [0, 0, 0, 2, 0, 0, 0, 2, 0, 0, 0, 2];
  const side = (...index: number[]) => new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute(corners, 3)).setIndex(index);
  const cards = (tufts: TuftField) => [...named(tufts, "tufts:0")[0]!.geometry.getAttribute("position").array];
  const running = field(), fresh = field();
  running.sync([scene(body(side(0, 1, 2), crownMaterial, "a", 0))]);
  const before = cards(running);
  expect(running.sync([scene(body(side(0, 1, 3), crownMaterial, "a", 0))])).toBe(true);
  fresh.sync([scene(body(side(0, 1, 3), crownMaterial, "a", 0))]);
  expect(cards(running)).toEqual(cards(fresh));
  expect(cards(running)).not.toEqual(before);
});

it("rebuilds changed triangles in a reused geometry and skips untouched buffers", () => {
  const shape = new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute([0, 0, 0, 2, 0, 0, 0, 2, 0, 0, 0, 2], 3)).setIndex([0, 1, 2]);
  const root = scene(body(shape, crownMaterial, "tree", 0)), running = field();
  const cards = (f: TuftField) => [...named(f, "tufts:0")[0]!.geometry.getAttribute("position").array];
  const check = () => {
    const fresh = field();
    fresh.sync([scene(body(shape.clone(), crownMaterial, "tree", 0))]);
    expect(running.sync([root])).toBe(true);
    expect(cards(running)).toEqual(cards(fresh));
    expect(running.sync([root])).toBe(false);
  };
  check();
  shape.setIndex([0, 1, 3]);
  check();
  const index = shape.getIndex();
  if (!index) throw new Error("Missing test triangle");
  index.setX(2, 2);
  index.needsUpdate = true;
  check();
  shape.getAttribute("position").setY(2, 3);
  shape.getAttribute("position").needsUpdate = true;
  check();
  shape.setIndex([0, 1, 2, 0, 1, 3]);
  shape.setDrawRange(3, 3);
  check();
});

it("shares a limit between kinds when every body is different", () => {
  const tufts = field();
  tufts.sync([scene(...Array.from({ length: 60 }, (_, i) => body(new THREE.SphereGeometry(6 + i / 10, 12, 8), crownMaterial, `t${i}`, i * 20)))]);
  const all = named(tufts, "tufts:0").reduce((sum, { geometry }) => sum + triangles(geometry), 0);
  expect(named(tufts, "tufts:0")).toHaveLength(60);
  expect(all).toBeLessThanOrEqual(180_000);
});

it("draws far bodies simply, and chooses again only when the camera has moved a step", () => {
  const tufts = field(), counts = () => [0, 1, 2].map((level) => named(tufts, `tufts:${level}`)[0]!.count);
  tufts.sync([scene(...Array.from({ length: 200 }, (_, i) => tree(`t${i}`, i * 6)).flat())]);
  expect(tufts.look(new THREE.Vector3(0, 1.6, 4))).toBe(true);
  const [near, mid, far] = counts() as [number, number, number];
  expect(near + mid + far).toBe(200);
  expect(near).toBeGreaterThan(0);
  expect(near).toBeLessThanOrEqual(8);
  expect(mid).toBeLessThanOrEqual(40);
  expect(tufts.look(new THREE.Vector3(1, 1.6, 4))).toBe(false);
  expect(tufts.look(new THREE.Vector3(0, 900, 4))).toBe(true);
  expect(counts()).toEqual([0, 0, 200]);
});

it("stands blades on the top of a lawn, near the viewer only", () => {
  const lawnMaterial = new THREE.MeshStandardMaterial(), tufts = field();
  topWith(lawnMaterial, "blades");
  const lawn = body(new THREE.BoxGeometry(80, 0.2, 80), lawnMaterial, "lawn", 0, -0.1);
  tufts.sync([scene(lawn)]);
  expect(lawn.material).toBe(lawnMaterial);
  const eye = new THREE.Vector3(39, 1.6, 0);
  tufts.look(eye);
  const [blades] = named(tufts, "tufts:standing"), place = new THREE.Matrix4(), at = new THREE.Vector3();
  expect(blades!.count).toBeGreaterThan(1000);
  expect(blades!.count).toBeLessThanOrEqual(MOST_STANDING);
  for (let i = 0; i < blades!.count; i++) {
    blades!.getMatrixAt(i, place);
    at.setFromMatrixPosition(place);
    expect(at.y).toBeCloseTo(0);
    expect(at.x).toBeLessThanOrEqual(40);
    expect(at.distanceTo(eye)).toBeLessThanOrEqual(6);
  }
  tufts.look(new THREE.Vector3(0, 60, 0));
  expect(blades!.count).toBe(0);
});

it("knows the space it fills after every step, so the near limit cuts nothing off", () => {
  const lawnMaterial = new THREE.MeshStandardMaterial(), tufts = field();
  topWith(lawnMaterial, "blades");
  tufts.sync([scene(body(new THREE.BoxGeometry(80, 0.2, 80), lawnMaterial, "lawn", 0, -0.1), ...Array.from({ length: 60 }, (_, i) => tree(`t${i}`, i * 4 - 40)).flat())]);
  for (const x of [-30, 0, 30]) {
    tufts.look(new THREE.Vector3(x, 1.6, 0));
    for (const mesh of [...named(tufts, "tufts:0"), ...named(tufts, "tufts:standing")]) {
      // The near limit reads the box that is there, and makes one only when there is none.
      const kept = mesh.boundingBox!.clone();
      mesh.computeBoundingBox();
      expect(mesh.count).toBeGreaterThan(0);
      expect(kept.containsBox(mesh.boundingBox!)).toBe(true);
      mesh.boundingBox!.copy(kept);
    }
  }
});

/** Ground of `n` by `n` squares, 1 m each, about the middle. */
const terrain = (n: number) => new THREE.PlaneGeometry(n, n, n, n).rotateX(-Math.PI / 2);
const lawnOf = () => { const material = new THREE.MeshStandardMaterial(); topWith(material, "blades"); return material; };
/** Where the blades stand, in some order. */
const spots = (tufts: TuftField) => {
  const [blades] = named(tufts, "tufts:standing"), place = new THREE.Matrix4();
  return Array.from({ length: blades!.count }, (_, i) => { blades!.getMatrixAt(i, place); return `${place.elements[12].toFixed(3)},${place.elements[14].toFixed(3)}`; }).sort();
};

it("reads a big ground once, an edit elsewhere reads none of it, and a step only what is in reach", () => {
  const tufts = field(), shape = terrain(200), chair = body(new THREE.BoxGeometry(1, 1, 1), bark, "chair", 3);
  const root = scene(body(shape, lawnOf(), "ground", 0), chair), reads = jest.spyOn(shape.getAttribute("position"), "getX");
  tufts.sync([root]);
  expect(reads).toHaveBeenCalled();
  reads.mockClear();
  chair.position.x = 9;
  expect(tufts.sync([root])).toBe(false);
  expect(reads).not.toHaveBeenCalled();
  const [top] = tufts["tops"].values(), looked = jest.spyOn(top!, "spotsOn" as never);
  tufts.look(new THREE.Vector3(10, 1.6, 10));
  expect(named(tufts, "tufts:standing")[0]!.count).toBeGreaterThan(1000);
  // 80,000 triangles. 12 m by 12 m of them are in reach, and the squares they are listed in go a little further.
  expect(looked.mock.calls.length).toBeLessThan(1000);
});

it("updates the places blades can stand after a ground surface is edited in place", () => {
  const tufts = field(), shape = terrain(10), root = scene(body(shape, lawnOf(), "ground", 0));
  const eye = new THREE.Vector3(0, 1.6, 0);
  tufts.sync([root]);
  tufts.look(eye);
  const initial = spots(tufts);
  expect(initial.length).toBeGreaterThan(0);
  shape.translate(100, 0, 0);
  expect(tufts.sync([root])).toBe(true);
  tufts.look(eye);
  expect(spots(tufts)).toHaveLength(0);
});

it("stands the same blades on ground of many triangles as on the same ground of two", () => {
  const [many, two] = [terrain(60), new THREE.PlaneGeometry(60, 60).rotateX(-Math.PI / 2)].map((shape) => {
    const tufts = field();
    tufts.sync([scene(body(shape, lawnOf(), "ground", 0))]);
    tufts.look(new THREE.Vector3(7.3, 3, -4.1));
    return spots(tufts);
  });
  expect(many!.length).toBeGreaterThan(1000);
  expect(many).toEqual(two);
});

it("leaves everything as it stands when an edit changes nothing covered, and makes only the kind that changed", () => {
  const tufts = field(), chair = body(new THREE.BoxGeometry(1, 1, 1), bark, "chair", 3), hedge = body(new THREE.BoxGeometry(2, 1, 1), crownMaterial, "hedge", 20);
  const root = scene(...tree("a", 0), ...tree("b", 9), hedge, chair, body(new THREE.BoxGeometry(40, 0.2, 40), lawnOf(), "lawn", 0, -0.1));
  expect(tufts.sync([root])).toBe(true);
  tufts.look(new THREE.Vector3(1, 1.6, 4));
  const before = [...tufts.group.children];
  chair.position.x = 5;
  expect(tufts.sync([root])).toBe(false);
  expect(tufts.look(new THREE.Vector3(1, 1.6, 4))).toBe(false);
  expect(tufts.group.children).toEqual(before);
  hedge.position.x = 22;
  expect(tufts.sync([root])).toBe(true);
  // The three levels and the shadow of the hedge.
  expect(before.filter((mesh) => mesh.parent !== tufts.group)).toHaveLength(4);
  expect(tufts.group.children).toHaveLength(before.length);
});

it("never puts back what a body wore when it was given something else meanwhile", () => {
  const [, crown] = tree("a", 0), other = new THREE.MeshStandardMaterial(), root = scene(crown!), tufts = field();
  tufts.sync([root]);
  crown!.material = other;
  expect(tufts.sync([root])).toBe(true);
  expect(crown!.material).toBe(other);
  expect(tufts.group.children).toHaveLength(0);
});

it("goes into a file as leaves and trunks, and leaves the scene as it was", async () => {
  const plain = new TuftMaterial({ map: new THREE.Texture(), color: new THREE.Color(2, 1, 0.5), roughness: 0.8 }), worn = new THREE.MeshStandardMaterial();
  plain.map = null; // node has no canvas to draw a picture with
  coverWith(worn, { ...leaves, material: plain });
  const root = scene(...tree("a", 0), ...tree("b", 9)), all = new THREE.Scene(), tufts = field();
  root.traverse((one) => { if (one instanceof THREE.Mesh) one.material = worn; });
  tufts.sync([root]);
  all.add(root, tufts.group);
  const file = JSON.parse(new TextDecoder().decode(await exportThreeSceneToGlb(all, { binary: false, tufts }))) as { nodes: { name?: string; mesh?: number }[]; meshes: { primitives: { material: number }[] }[]; materials: { alphaMode?: string; pbrMetallicRoughness: { baseColorFactor?: number[] } }[]; extensionsUsed: string[] };
  const drawn = file.nodes.filter(({ mesh }) => mesh !== undefined);
  expect(drawn.map(({ name }) => name).sort()).toEqual(["Leaves", "Trunk"]);
  expect(file.extensionsUsed).toContain("EXT_mesh_gpu_instancing");
  const look = file.materials[file.meshes[drawn.find(({ name }) => name === "Leaves")!.mesh!]!.primitives[0]!.material]!;
  expect(look.alphaMode).toBe("MASK");
  expect(Math.max(...look.pbrMetallicRoughness.baseColorFactor!)).toBe(1);
  expect(all.children).toEqual([root, tufts.group]);
  expect(root.children.every(({ visible }) => visible)).toBe(true);
});

it("lets no blades through an aerial photo laid on a lawn, only where the photo is", () => {
  const tufts = field(), photo = body(new THREE.PlaneGeometry(20, 40).rotateX(-Math.PI / 2), bark, "photo", 10, 0.025);
  photo.userData.imageryUri = "/aerial.jpg";
  const root = scene(body(terrain(40), lawnOf(), "lawn", 0), photo), eye = new THREE.Vector3(0, 1.6, 0);
  photo.visible = false;
  tufts.sync([root]);
  tufts.look(eye);
  const all = spots(tufts), bare = all.filter((at) => Number(at.split(",")[0]) < 0);
  photo.visible = true;
  expect(tufts.sync([root])).toBe(true);
  tufts.look(eye);
  expect(spots(tufts)).toEqual(bare);
  expect(bare.length).toBeGreaterThan(500);
  expect(bare.length).toBeLessThan(all.length);
});
