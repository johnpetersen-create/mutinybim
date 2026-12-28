/**
 * @jest-environment node
 *
 * Avatars: a walker drawn from a part type, sharing its shapes with everyone
 * else in it, at a cost the size of the model doesn't change.
 */
import * as THREE from "three";
import { exampleFoldingLeaves, setPartMeshProvider, type PartAvatar, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { MeshCache } from "@permitzip/bim-geometry";
import { nodeManifoldEngine } from "../../bim-geometry/testing/node-manifold";
import { DEFAULT_GAME_WALK_CONFIG, GameWalkController } from "../src/game-walk";
import { partTypeMeshes, partTypeSkins } from "../src/native-geometry";
import { WalkAvatars, Wardrobe, type WardrobeHost } from "../src/walk-avatars";
import { WalkHands } from "../src/walk-hands";
import { madeHands } from "./made-hands";
import { initialsOf, PersonFigure } from "../src/walk-person";
import { WalkCourseRun } from "../src/walk-course";
import { WalkTogether, type Walker } from "../src/walk-together";

beforeAll(async () => setPartMeshProvider(new MeshCache(await nodeManifoldEngine())));
afterAll(() => setPartMeshProvider(null));

const plain = exampleFoldingLeaves();
const costume: PartTypeDefinition = {
  ...plain, typeName: "Folding costume",
  behaviors: [{ kind: "avatar", eyeHeightMm: 1200, motions: [{ when: "walk", strideMm: 800, poses: [{ values: { fold_q: 0.1 } }, { values: { fold_q: 0.8 } }] }] }],
};

function host(types: Record<string, PartTypeDefinition>) {
  const seen = { definition: 0, types: 0, meshes: 0 };
  const material = new THREE.MeshStandardMaterial();
  const from: WardrobeHost = {
    definition: (id) => { seen.definition++; return types[id] ?? null; },
    types: () => { seen.types++; return Object.entries(types); },
    meshes: (definition) => { seen.meshes++; return partTypeMeshes(definition, "avatars"); },
    skins: (definition) => partTypeSkins(definition, "avatars"),
    material: () => material,
  };
  return { from, seen };
}

/** What the wardrobes below were asked to keep. */
const claims: (() => void)[] = [];
const giveUpClaims = () => claims.splice(0).forEach((giveUp) => giveUp());
afterEach(giveUpClaims);
/** A wardrobe that has made the model's costume, as it has some frames after somebody first wears it. */
function madeWardrobe(from: WardrobeHost): Wardrobe {
  const wardrobe = new Wardrobe(from);
  const type = wardrobe.wearable("costume");
  if (type) claims.push(wardrobe.claim(type));
  wardrobe.step(() => true);
  return wardrobe;
}

const walker = (id: string, avatar?: string): Walker => ({ id, name: `${id} Person`, pose: { x: 0, y: 0, z: -4, yaw: 0, pitch: 0, eyeHeight: 1.65, avatar } });
const meshesOf = (root: THREE.Object3D): THREE.Mesh[] => {
  const out: THREE.Mesh[] = [];
  root.traverse((o) => { if (o instanceof THREE.Mesh) out.push(o); });
  return out;
};
const geometries = (root: THREE.Object3D) => new Set(meshesOf(root).map((m): unknown => m.geometry));
const childOf = (share: WalkTogether, i: number) => {
  const child = share.group.children[i];
  if (!child) throw new Error(`no walker ${i}`);
  return child;
};

describe("walkers in avatars", () => {
  const controller = new GameWalkController();
  const camera = new THREE.PerspectiveCamera();

  it("draws the part a walker names, one set of buffers for all who wear it, freed with the last", () => {
    const { from, seen } = host({ costume });
    const share = new WalkTogether(new THREE.Scene(), jest.fn(), jest.fn(), undefined, undefined, madeWardrobe(from));
    share.receive("a", walker("a", "costume"), 0);
    share.receive("b", walker("b", "costume"), 0);
    const [a, b] = [childOf(share, 0), childOf(share, 1)];
    expect(geometries(a)).toEqual(geometries(b));
    expect(geometries(a).size).toBeGreaterThan(0);
    expect(seen.meshes).toBe(1);
    giveUpClaims();
    const freed = jest.fn();
    for (const geometry of geometries(a)) (geometry as THREE.BufferGeometry).addEventListener("dispose", freed);
    share.receive("a", null);
    expect(freed).not.toHaveBeenCalled();
    share.receive("b", null);
    expect(freed).toHaveBeenCalled();
  });

  it("dresses a course's guide in the part type it names, and in the default person without one", () => {
    const guide = (avatar?: string) => {
      const run = new WalkCourseRun(new THREE.Scene(), {
        version: 1, radiusMm: 800, checkpoints: [{ label: "In", x: 0, y: 0, z: 0 }, { label: "Out", x: 4000, y: 0, z: 0 }], guide: { name: "Scout", speedMmPerSec: 1000, avatar },
      }, jest.fn(), madeWardrobe(host({ costume }).from));
      const pose = { x: 0, y: 0, z: 3, yaw: 0, pitch: 0, eyeHeight: 1.65 };
      for (let i = 0; i < 5; i++) run.step(pose, camera, 0.1);
      const body = run.group.getObjectByName("Course guide (NPC)");
      if (!body) throw new Error("no guide");
      const count = meshesOf(body).length;
      const vest = body.getObjectByName("Vest") !== undefined;
      run.dispose();
      return { count, vest };
    };
    expect(guide("costume")).toMatchObject({ vest: false });
    expect(guide("costume").count).toBeGreaterThan(0);
    expect(guide("gone")).toEqual(guide());
    expect(guide().vest).toBe(true);
  });

  it("moves bodies by their matrices alone, and reads one type a frame however many the model holds", () => {
    const run = (types: Record<string, PartTypeDefinition>) => {
      const { from, seen } = host(types);
      const share = new WalkTogether(new THREE.Scene(), jest.fn(), jest.fn(), undefined, undefined, madeWardrobe(from));
      const person = walker("a", "costume");
      share.receive("a", person, 0);
      const body = childOf(share, 0);
      const before = meshesOf(body).map((m) => m.matrix.clone());
      const buffers = geometries(body);
      const start = { ...seen };
      for (let i = 1; i <= 30; i++) {
        share.receive("a", { ...person, pose: { ...person.pose, x: i * 0.04 } }, i * 16);
        share.step(controller, camera, 0.016, i * 16);
      }
      expect(geometries(body)).toEqual(buffers);
      expect(meshesOf(body).some((m, i) => !before[i]?.equals(m.matrix))).toBe(true);
      return { definition: seen.definition - start.definition, types: seen.types - start.types, meshes: seen.meshes - start.meshes };
    };
    const small = run({ costume });
    expect(small).toEqual({ definition: 30, types: 0, meshes: 0 });
    expect(run({ costume, ...Object.fromEntries(Array.from({ length: 500 }, (_, i) => [`other-${i}`, plain])) })).toEqual(small);
  });

  it("reaches with the arm an avatar names when its wearer uses something, and leaves one that names none alone", () => {
    const action = { id: "door", kind: "door" as const, value: 1, seq: 1 };
    const moved = (avatar: PartAvatar) => {
      const share = new WalkTogether(new THREE.Scene(), jest.fn(), jest.fn(), undefined, undefined, madeWardrobe(host({ costume: { ...costume, behaviors: [{ kind: "avatar", ...avatar }] } }).from));
      const person = walker("a", "costume");
      share.receive("a", { ...person, pose: { ...person.pose, action } }, 0);
      const body = childOf(share, 0);
      const poses = () => meshesOf(body).map((m) => m.matrix.clone());
      share.step(controller, camera, 0.001, 1);
      const before = poses();
      share.step(controller, camera, 0.3, 300);
      const out = poses();
      for (let i = 0; i < 10; i++) share.step(controller, camera, 0.1, 400 + i * 100);
      const after = poses();
      share.dispose();
      const differs = (a: THREE.Matrix4[], b: THREE.Matrix4[]) => a.some((m, i) => m.elements.some((v, k) => Math.abs(v - (b[i]?.elements[k] ?? NaN)) > 1e-4));
      return [differs(before, out), differs(before, after)];
    };
    expect(moved({ motions: [{ when: "use", poses: [{ values: { fold_q: 0.8 } }] }] })).toEqual([true, false]);
    expect(moved({ motions: [{ when: "still", poses: [{ values: { fold_q: 0.8 } }] }] })).toEqual([false, false]);
  });

  it("falls back to the default person for a type this model lacks, and changes clothes when told", () => {
    const { from } = host({ costume, plain });
    const share = new WalkTogether(new THREE.Scene(), jest.fn(), jest.fn(), undefined, undefined, madeWardrobe(from));
    share.receive("a", walker("a", "someone-elses-dragon"), 0);
    share.receive("b", walker("b"), 0);
    share.receive("c", walker("c", "plain"), 0);
    const person = geometries(childOf(share, 1));
    expect(geometries(childOf(share, 0))).toEqual(person);
    expect(geometries(childOf(share, 2))).toEqual(person);
    share.receive("a", walker("a", "costume"), 100);
    share.step(controller, camera, 0.016, 100);
    expect(geometries(childOf(share, 0))).not.toEqual(person);
    share.receive("a", walker("a"), 200);
    share.step(controller, camera, 0.016, 200);
    expect(geometries(childOf(share, 0))).toEqual(person);
    share.dispose();
  });
});

describe("a type nobody wore yet", () => {
  const controller = new GameWalkController();
  const camera = new THREE.PerspectiveCamera();
  const looks = (share: WalkTogether) => (childOf(share, 0).getObjectByName("Vest") ? "default" : "costume");

  it("is made a step at a time, while its wearer stands there as the default person", () => {
    const wardrobe = new Wardrobe(host({ costume }).from);
    const share = new WalkTogether(new THREE.Scene(), jest.fn(), jest.fn(), undefined, undefined, wardrobe);
    share.receive("a", walker("a", "costume"), 0);
    let frames = 0;
    while (wardrobe.busy) {
      expect(looks(share)).toBe("default");
      let steps = 1;
      wardrobe.step(() => steps-- > 0);
      share.step(controller, camera, 0.016, ++frames * 16);
    }
    expect(frames).toBeGreaterThan(2);
    const at = childOf(share, 0).position.clone();
    share.step(controller, camera, 0.3, frames * 16 + 300);
    expect(looks(share)).toBe("costume");
    expect(childOf(share, 0).position.distanceTo(at)).toBeLessThan(1e-6);
    share.dispose();
  });

  it("leaves someone who changes in what they had on until the new one is made", () => {
    const wardrobe = madeWardrobe(host({ costume, other: { ...costume, typeName: "Other" } }).from);
    const share = new WalkTogether(new THREE.Scene(), jest.fn(), jest.fn(), undefined, undefined, wardrobe);
    share.receive("a", walker("a", "costume"), 0);
    const before = geometries(childOf(share, 0));
    share.receive("a", walker("a", "other"), 16);
    share.step(controller, camera, 0.016, 16);
    expect(geometries(childOf(share, 0))).toEqual(before);
    wardrobe.step(() => true);
    share.step(controller, camera, 0.3, 316);
    expect(looks(share)).toBe("costume");
    expect(geometries(childOf(share, 0))).not.toEqual(before);
    share.dispose();
  });

  it("that breaks as it is made leaves the walk going and its wearer as they were, tried and told of once", () => {
    const { from } = host({ costume, bad: { ...costume, typeName: "Broken costume" } });
    let tries = 0;
    const wardrobe = new Wardrobe({
      ...from,
      meshes: (definition) => {
        if (definition.typeName !== "Broken costume") return from.meshes(definition);
        tries++;
        throw new Error("no such body");
      },
    });
    const told = jest.spyOn(console, "error").mockImplementation(() => {});
    const share = new WalkTogether(new THREE.Scene(), jest.fn(), jest.fn(), undefined, undefined, wardrobe);
    const frames = () => {
      for (let i = 0; i < 100; i++) {
        wardrobe.step(() => true);
        share.step(controller, camera, 0.016, 0);
      }
    };
    share.receive("a", walker("a", "bad"), 0);
    share.receive("b", walker("b", "costume"), 0);
    frames();
    const bodies = [...share.group.children];
    expect(bodies.map((body) => Boolean(body.getObjectByName("Vest")))).toEqual([true, false]);
    // Not when they leave and come back in it, either.
    share.receive("a", null);
    share.receive("a", walker("a", "bad"), 0);
    frames();
    expect(tries).toBe(1);
    expect(told).toHaveBeenCalledTimes(1);
    expect(told.mock.calls[0]?.[0]).toContain("Broken costume");
    told.mockRestore();
    share.dispose();
  });

  describe("beside others nobody wore yet", () => {
    const six = Array.from({ length: 6 }, (_, i) => `t${i}`);
    const crowd = () => {
      const { from } = host(Object.fromEntries(six.map((id) => [id, { ...costume, typeName: id }])));
      const made: string[] = [];
      const wardrobe = new Wardrobe({ ...from, meshes: (definition) => { made.push(definition.typeName); return from.meshes(definition); } });
      const share = new WalkTogether(new THREE.Scene(), jest.fn(), jest.fn(), undefined, undefined, wardrobe);
      for (const id of six) share.receive(id, walker(id, id), 0);
      const frames = (count: number, stepsEach: number) => {
        for (let i = 0; i < count; i++) {
          let steps = stepsEach;
          wardrobe.step(() => steps-- > 0);
          share.step(controller, camera, 0.016, 0);
        }
      };
      return { wardrobe, share, made, frames, dressed: () => share.group.children.filter((body) => !body.getObjectByName("Vest")).length };
    };

    it.each([["all in one frame", Infinity], ["a step in each", 1]])("is made once, and so are they: %s", (_, stepsEach) => {
      const { wardrobe, share, made, frames, dressed } = crowd();
      frames(400, stepsEach);
      expect(made).toEqual(six);
      expect(dressed()).toBe(6);
      expect(wardrobe.busy).toBe(false);
      share.dispose();
    });

    it("is made no further once the only one who wanted it has left, and is freed when the last takes it off", () => {
      const { share, made, frames, dressed } = crowd();
      share.receive("t3", null);
      // The first is made in part.
      frames(1, 1);
      share.receive("t0", null);
      const before = made.length;
      frames(400, 1);
      expect(made.slice(before)).toEqual(["t1", "t2", "t4", "t5"].filter((id) => !made.slice(0, before).includes(id)));
      expect(dressed()).toBe(4);
      const freed = jest.fn();
      for (const geometry of geometries(childOf(share, 0))) (geometry as THREE.BufferGeometry).addEventListener("dispose", freed);
      share.receive("t1", walker("t1"), 0);
      share.step(controller, camera, 0.016, 0);
      expect(freed).toHaveBeenCalled();
      share.receive("t1", walker("t1", "t1"), 0);
      frames(400, 1);
      expect(made.filter((id) => id === "t1")).toHaveLength(2);
      share.dispose();
    });
  });
});

describe("what a walker wears themselves", () => {
  function walking() {
    const controller = new GameWalkController();
    const camera = new THREE.PerspectiveCamera();
    camera.position.set(0, 1.65, 0);
    controller.start(camera, null, () => []);
    return { controller, camera };
  }

  it("sends a new choice at once, only for a type that can be worn", () => {
    const { controller, camera } = walking();
    const mine = new WalkAvatars(host({ costume, plain }).from);
    const send = jest.fn();
    const share = new WalkTogether(new THREE.Scene(), send, jest.fn(), undefined, undefined, mine.wardrobe, () => mine.worn());
    share.step(controller, camera, 0.016, 0);
    expect(send.mock.calls[0]?.[0]).not.toHaveProperty("avatar");
    mine.wear("costume");
    share.step(controller, camera, 0.016, 100);
    expect(send).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ avatar: "costume" }));
    mine.wear("plain");
    share.step(controller, camera, 0.016, 200);
    expect(send.mock.lastCall?.[0]).not.toHaveProperty("avatar");
    controller.stop();
  });

  it("offers the model's avatars and the built-in ones by name, and never a part that isn't one", () => {
    const { from } = host({ costume, plain });
    const { wardrobe } = new WalkAvatars(from);
    const choices = wardrobe.choices();
    expect(choices).toContainEqual({ id: "costume", name: `${costume.familyName}: Folding costume` });
    expect(choices.map((c) => c.id)).not.toContain("plain");
    const builtIn = choices.filter((c) => c.id.startsWith("builtin:avatar-"));
    expect(builtIn).toHaveLength(3);
    // An empty model can still draw one.
    const body = new Wardrobe(host({}).from).wearable(builtIn[0]?.id);
    if (!body) throw new Error("a built-in avatar needs nothing in the model");
    claims.push(wardrobe.claim(body));
    expect(wardrobe.figure(body)).toBeNull();
    wardrobe.step(() => true);
    const figure = wardrobe.figure(body);
    expect(figure && meshesOf(figure.root).length).toBeGreaterThan(10);
    figure?.dispose();
  });

  it("sees hands in the avatar's own colours, or in their own as the default person", () => {
    madeHands();
    const mine = new WalkAvatars(host({ costume, clawed: { ...costume, behaviors: [{ kind: "avatar", hands: { hand: "#2f9157", sleeve: "#c4453a" } }] } }).from);
    expect(mine.hands()).toBeNull();
    mine.wear("clawed");
    const clawed = mine.hands();
    expect(clawed).toEqual({ hand: new THREE.Color("#2f9157"), sleeve: new THREE.Color("#c4453a") });
    mine.wear("costume");
    expect(mine.hands()).toBeNull();

    const hands = new WalkHands(new THREE.Scene(), "walker-1");
    const mesh = hands.group.children[0];
    if (!(mesh instanceof THREE.SkinnedMesh)) throw new Error("the hands are one skinned mesh");
    const tints = () => Array.from(mesh.geometry.getAttribute("color").array);
    const plainGloves = tints();
    hands.wear(clawed);
    expect(tints()).not.toEqual(plainGloves);
    hands.wear(null);
    expect(tints()).toEqual(plainGloves);
    hands.dispose();
  });

  it("sees from the avatar's eyes, and stands it in front for a few seconds", () => {
    const { controller, camera } = walking();
    const mine = new WalkAvatars(host({ costume }).from);
    mine.wear("costume");
    const eyes = () => {
      mine.fitEyes(controller);
      for (let i = 0; i < 120; i++) controller.step(1 / 60);
      return controller.pose()?.eyeHeight;
    };
    expect(eyes()).toBeCloseTo(1.2, 2);
    mine.tryOn(controller, "You");
    const standing = () => mine.group.children.filter(({ name }) => name === "Walk together").length;
    expect(standing()).toBe(1);
    // It stands there until what it wears is made, however long that takes, and for its few seconds after that.
    mine.wardrobe.step(() => true);
    expect(mine.step(0.1, camera)).toBe(true);
    mine.step(10, camera);
    expect(standing()).toBe(0);
    expect(mine.step(0.1, camera)).toBe(false);
    mine.wear(null);
    expect(eyes()).toBeCloseTo(DEFAULT_GAME_WALK_CONFIG.eyeHeightM, 2);
    controller.stop();
  });
});

describe("the default person", () => {
  it("shares its shapes between people and frees them with the last", () => {
    const color = new THREE.Color("teal");
    const one = new PersonFigure({ name: "Ann", color });
    const two = new PersonFigure({ name: "Bo", color });
    expect(geometries(one.root)).toEqual(geometries(two.root));
    const freed = jest.fn();
    for (const geometry of geometries(one.root)) (geometry as THREE.BufferGeometry).addEventListener("dispose", freed);
    one.dispose();
    expect(freed).not.toHaveBeenCalled();
    two.dispose();
    expect(freed).toHaveBeenCalled();
  });

  it.each([["Avery Quinn", "AQ"], ["avery", "A"], ["Ana de la Cruz", "AC"], ["  ", "?"], ["Émile Zola", "ÉZ"]])("puts %s's initials on a face with no picture", (name, initials) => {
    expect(initialsOf(name)).toBe(initials);
  });
});
