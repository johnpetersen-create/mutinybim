/** @mutinybim-bare-kernel People a host offers to whoever walks: who somebody is who chose nobody, and changing into them once. */
import * as THREE from "three";
import { exampleFoldingLeaves, lookFor, meshFileBodies, setPartMeshProvider, withModelInForce, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { MeshCache } from "@permitzip/bim-geometry";
import { OfferedFigures } from "@permitzip/bim-script/offered-figures";
import { listOf, offered as offeredFigure, smallFigure } from "../../bim-script/__tests__/support/small-figure";
import { nodeManifoldEngine } from "../../bim-geometry/testing/node-manifold";
import { setDeviceTierOverrideForTests } from "../src/device-profile";
import { DEFAULT_GAME_WALK_CONFIG, GameWalkController } from "../src/game-walk";
import { partTypeMeshes, partTypeSkins, partTypeSkinSteps } from "../src/native-geometry";
import { PLAIN_PERSON, WalkAvatars, type OfferedLooks, type WardrobeHost } from "../src/walk-avatars";
import { WalkBehind } from "../src/walk-behind";
import { WalkTogether } from "../src/walk-together";

beforeAll(async () => setPartMeshProvider(new MeshCache(await nodeManifoldEngine())));
afterAll(() => setPartMeshProvider(null));
afterEach(() => setDeviceTierOverrideForTests(null));

const avatarType = (typeName: string): PartTypeDefinition => ({ ...exampleFoldingLeaves(), typeName, behaviors: [{ kind: "avatar", eyeHeightMm: 1200, motions: [] }] });
const crew = { "people.ann": avatarType("Ann"), "people.ben": avatarType("Ben") };
const suit = avatarType("Suit");

/** A host with a crew, whose figures come when `come` says so. */
function people() {
  const asked = new Set<string>(), here = new Set<string>();
  let everyday: readonly string[] | null = null;
  const offered: OfferedLooks = {
    begin: () => undefined,
    everyday: () => everyday,
    choices: () => (everyday ? Object.keys(crew).map((id) => ({ id, name: id })) : []),
    has: (id) => (everyday ? id in crew : null),
    figure: (id) => { asked.add(id); return here.has(id) ? Object.entries(crew).find(([name]) => name === id)?.[1] ?? null : null; },
    hands: (id) => (id === "people.ann" ? { hand: "#c48d76", sleeve: "#0c3c73", finish: "skin" } : id === "people.ben" ? { hand: "#905e46", finish: "skin" } : null),
    awaits: (id) => id in crew && !here.has(id),
    filesOf: () => null,
    onChange: () => () => undefined,
  };
  const material = new THREE.MeshStandardMaterial();
  const host: WardrobeHost = {
    definition: (id) => (id === "suit" ? suit : null), types: () => [["suit", suit]], meshes: (definition) => partTypeMeshes(definition, "crew"), skins: () => [], material: () => material, offered: () => offered,
  };
  const avatars = new WalkAvatars(host);
  avatars.who("avery");
  return { avatars, offered, asked, come: (id: string) => here.add(id), list: (ids: readonly string[] = Object.keys(crew)) => { everyday = ids; } };
}

function walkBehind({ avatars }: ReturnType<typeof people>) {
  const floor = new THREE.Mesh(new THREE.BoxGeometry(20, 0.2, 20), new THREE.MeshBasicMaterial());
  floor.position.y = -0.1;
  const camera = new THREE.PerspectiveCamera(60, 1.6);
  camera.position.y = 1.65;
  const walk = new GameWalkController();
  walk.start(camera, null, () => [floor]);
  const behind = new WalkBehind(avatars);
  behind.name({ id: "avery", name: "Avery" });
  behind.start(true);
  const body = () => avatars.group.getObjectByName("Yourself")?.children ?? [];
  const run = (frames: number) => {
    const seen = new Set<THREE.Object3D | undefined>();
    for (let i = 0; i < frames; i++) {
      walk.step(1 / 60);
      behind.step(1 / 60, walk, camera, null);
      avatars.step(1 / 60, camera);
      expect(body()).toHaveLength(1);
      seen.add(body()[0]);
    }
    return seen;
  };
  return { body, run, see: (on: boolean) => { behind.set(on); }, end: () => { behind.dispose(); walk.stop(); } };
}

it("makes whoever chose nobody one of the crew, always the same one, and says so to others", () => {
  const at = people();
  expect(at.avatars.worn()).toBeUndefined();
  at.list();
  const mine = lookFor("avery", Object.keys(crew));
  expect(at.avatars.worn()).toBe(mine);
  expect(at.avatars.choices().map((c) => c.id)).toEqual(expect.arrayContaining([PLAIN_PERSON, "people.ann", "people.ben", "suit"]));
});

it("keeps a choice made before, the plain person too, and the view's crew goes before the host's", () => {
  const { avatars, list } = people();
  list();
  avatars.wear("suit");
  expect(avatars.worn()).toBe("suit");
  avatars.wear(PLAIN_PERSON);
  expect(avatars.worn()).toBeUndefined();
  avatars.wear("a part of another model");
  expect(Object.keys(crew)).toContain(avatars.worn());
  avatars.viewWears(["nobody here", "suit"]);
  expect(avatars.worn()).toBe("suit");
  avatars.viewWears([]);
  expect(avatars.worn()).toBeUndefined();
});

it("waits for a view's whole crew to be known, so nobody is one and then another", () => {
  const { avatars, list } = people();
  avatars.viewWears(["suit", "people.ann"]);
  expect(avatars.worn()).toBeUndefined();
  list();
  expect(["suit", "people.ann"]).toContain(avatars.worn());
});

it("stands as the plain person until the figure is ready, then changes once", () => {
  const at = people(), walk = walkBehind(at);
  const [plain, ...others] = walk.run(20);
  expect(others).toHaveLength(0);
  expect(plain?.getObjectByName("Vest")).toBeDefined();
  at.list();
  expect([...walk.run(20)]).toEqual([plain]);
  at.come(at.avatars.worn() ?? "");
  const seen = [...walk.run(120)];
  expect(seen).toHaveLength(2);
  expect(seen[0]).toBe(plain);
  expect(seen[1]?.getObjectByName("Vest")).toBeUndefined();
  expect([...walk.run(120)]).toEqual([seen[1]]);
  walk.end();
});

it("is themselves at once when they look again, and leaves nothing made after the walk", () => {
  const at = people(), walk = walkBehind(at);
  at.list();
  at.come(at.avatars.worn() ?? "");
  walk.run(120);
  const freed = jest.fn();
  walk.body()[0]?.traverse((o) => { if (o instanceof THREE.Mesh) (o.geometry as THREE.BufferGeometry).addEventListener("dispose", freed); });
  walk.see(false);
  expect(walk.body()).toHaveLength(0);
  walk.see(true);
  const [first, ...others] = walk.run(60);
  expect(others).toHaveLength(0);
  expect(first?.getObjectByName("Vest")).toBeUndefined();
  expect(freed).not.toHaveBeenCalled();
  walk.end();
  expect(freed).toHaveBeenCalled();
});

it("shows a chosen avatar from behind in a walk alone", () => {
  const at = people(), walk = walkBehind(at);
  at.avatars.wear("suit");
  walk.run(60);
  expect(walk.body()[0]?.getObjectByName("Vest")).toBeUndefined();
  walk.end();
});

it("leaves the eyes of whoever chose nobody where they are", () => {
  const { avatars, list, come, asked } = people();
  list();
  for (const id of Object.keys(crew)) come(id);
  const walker = { setEyeHeight: jest.fn() } as unknown as GameWalkController;
  avatars.fitEyes(walker);
  expect(walker.setEyeHeight).toHaveBeenLastCalledWith(DEFAULT_GAME_WALK_CONFIG.eyeHeightM, expect.any(Number));
  // Their figure isn't fetched to find out: nothing would change.
  expect(asked.size).toBe(0);
  avatars.wear("people.ann");
  avatars.fitEyes(walker);
  expect(walker.setEyeHeight).toHaveBeenLastCalledWith(1.2, expect.any(Number));
});

it("keeps plain gloves when an older host offers figures without hand colours", () => {
  const { avatars, offered, list, asked } = people();
  delete offered.hands;
  list(["people.ann"]);
  expect(avatars.worn()).toBe("people.ann");
  expect(avatars.hands()).toBeNull();
  expect(asked.size).toBe(0);
});

it("gives whoever chose nobody the hands of the one of the crew others see, before that figure is read", () => {
  const { avatars, list, asked } = people();
  expect(avatars.hands()).toBeNull();
  list();
  avatars.viewWears(["people.ann"]);
  expect(avatars.hands()).toEqual({ hand: new THREE.Color("#c48d76"), sleeve: new THREE.Color("#0c3c73"), bare: true });
  avatars.viewWears(["people.ben"]);
  expect(avatars.hands()).toEqual({ hand: new THREE.Color("#905e46"), bare: true });
  expect(asked.size).toBe(0);
  // Whom they choose goes before whom they are given. This one names no hands.
  avatars.wear("suit");
  expect(avatars.hands()).toBeNull();
});

it("shows a computer that draws them plain the plain gloves, and never asks who the plain person is", () => {
  const { avatars, list, asked } = people();
  list();
  setDeviceTierOverrideForTests("constrained");
  expect(avatars.worn()).toBeDefined();
  expect(avatars.hands()).toBeNull();
  setDeviceTierOverrideForTests(null);
  avatars.wear(PLAIN_PERSON);
  const walker = { setEyeHeight: jest.fn() } as unknown as GameWalkController;
  expect(avatars.hands()).toBeNull();
  avatars.fitEyes(walker);
  expect(walker.setEyeHeight).toHaveBeenLastCalledWith(DEFAULT_GAME_WALK_CONFIG.eyeHeightM, expect.any(Number));
  expect([...asked]).toEqual([]);
});

it("reads no figure on a machine without a real graphics card, and still tells others who to draw", () => {
  setDeviceTierOverrideForTests("constrained");
  const at = people(), walk = walkBehind(at);
  at.list();
  for (const id of Object.keys(crew)) at.come(id);
  expect(walk.run(60).size).toBe(1);
  expect(walk.body()[0]?.getObjectByName("Vest")).toBeDefined();
  expect(at.asked.size).toBe(0);
  const worn = at.avatars.worn();
  expect(Object.keys(crew)).toContain(worn);
  // They are told they see the plain person. One of the model's own is drawn here too.
  expect([worn, "suit"].map((id) => at.avatars.wardrobe.plainHere(id ?? ""))).toEqual([true, false]);
  walk.end();
});

it("draws someone else as the one of the crew they say, once that figure is here", () => {
  const at = people();
  at.list();
  const share = new WalkTogether(new THREE.Scene(), jest.fn(), jest.fn(), undefined, undefined, at.avatars.wardrobe);
  const person = { id: "blake", name: "Blake", pose: { x: 0, y: 0, z: -4, yaw: 0, pitch: 0, eyeHeight: 1.65, avatar: "people.ben" } };
  const controller = new GameWalkController(), camera = new THREE.PerspectiveCamera();
  share.receive("b", person, 0);
  const frames = (n: number) => { for (let i = 1; i <= n; i++) { at.avatars.wardrobe.step(() => true); share.receive("b", person, i * 16); share.step(controller, camera, 0.016, i * 16); } };
  const vest = () => share.group.getObjectByName("Vest") !== undefined;
  frames(30);
  expect(vest()).toBe(true);
  at.come("people.ben");
  frames(30);
  expect(vest()).toBe(false);
});

it("draws whoever went quiet for a while as themselves from the first frame they are back", () => {
  const at = people();
  at.list();
  at.come("people.ben");
  const share = new WalkTogether(new THREE.Scene(), jest.fn(), jest.fn(), undefined, undefined, at.avatars.wardrobe);
  const person = { id: "blake", name: "Blake", pose: { x: 0, y: 0, z: -4, yaw: 0, pitch: 0, eyeHeight: 1.65, avatar: "people.ben" } };
  const controller = new GameWalkController(), camera = new THREE.PerspectiveCamera();
  const until = (seconds: number) => { at.avatars.wardrobe.step(() => true); share.step(controller, camera, 0.016, seconds * 1000); };
  share.receive("b", person, 0);
  for (let i = 1; i < 60; i++) until(i / 60);
  const freed = jest.fn();
  share.group.children[0]?.traverse((o) => { if (o instanceof THREE.Mesh) (o.geometry as THREE.BufferGeometry).addEventListener("dispose", freed); });
  until(60);
  expect(share.group.children).toHaveLength(0);
  // Back on another connection.
  share.receive("c", person, 61_000);
  expect(share.group.children).toHaveLength(1);
  expect(share.group.getObjectByName("Vest")).toBeUndefined();
  expect(freed).not.toHaveBeenCalled();
  // Whoever stays away is not kept for ever.
  until(120);
  until(600);
  expect(freed).toHaveBeenCalled();
  share.dispose();
});

test("somebody the host offers is shaped by their own file, whichever building is open", async () => {
  const reed = smallFigure(1700);
  const definition = await new OfferedFigures([listOf(offeredFigure("firm.reed", reed))], { get: async () => reed.bytes }).lookFor("firm.reed", true);
  if (!definition) throw new Error("nobody by that name");
  const close = meshFileBodies.open("figures", { apart: true });
  expect(meshFileBodies.add("figures", reed.info.digest, reed.bytes)).toBeNull();
  withModelInForce("a-building", () => {
    expect([...partTypeSkinSteps(definition, "figures")].length).toBeGreaterThan(0);
    expect(partTypeSkins(definition, "figures")).toHaveLength(1);
    // The building has no such file.
    expect(partTypeSkins(definition, "a-building")).toEqual([]);
  });
  close();
});
