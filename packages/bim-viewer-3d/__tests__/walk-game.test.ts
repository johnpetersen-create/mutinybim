/**
 * @jest-environment node
 *
 * A saved game on a walk: a person's feet and hands reach the kernel's rules,
 * and the NPCs, markers and carried things are drawn from what comes back.
 */
import * as THREE from "three";
import { asElementId, avatarOf, builtinPartTypes, DEFAULT_SETTINGS, elementsOfKind, exampleFloorDrain, exampleFoldingLeaves, executeCommand, setPartMeshProvider, withUpgradePolicy, type Heard, type ModelState, type UseEvent, type ViewAtmosphere, type WalkGame, type WalkPlace } from "@permitzip/bim-kernel";
import { MeshCache } from "@permitzip/bim-geometry";
import { nodeManifoldEngine } from "../../bim-geometry/testing/node-manifold";
import { GameWalkController } from "../src/game-walk";
import { DEFAULT_ELEVATIONS, elementSolids, partBodySolids, partCarriedSolids, partTypeMeshes, type Solid } from "../src/native-geometry";
import { Wardrobe } from "../src/walk-avatars";
import { WalkGameRun, type WalkGameHost, type WalkGameView } from "../src/walk-game";
import { WalkPlay, type WalkPlayHost } from "../src/walk-play";
import { WalkSounds } from "../src/walk-sounds";

beforeAll(async () => setPartMeshProvider(new MeshCache(await nodeManifoldEngine())));
afterAll(() => setPartMeshProvider(null));

const oven = {
  ...exampleFoldingLeaves(),
  interactions: [{ id: "door", name: "Oven door", trigger: "use", seconds: 0.1, states: [{ name: "Shut", action: "Shut", values: { fold_q: 0 } }, { name: "Open", action: "Open", values: { fold_q: 1 } }] }],
};

function kitchen(): ModelState {
  let state: ModelState = { modelId: "walk-game", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const run = (command: Parameters<typeof executeCommand>[1]) => {
    const result = withUpgradePolicy(() => true, () => executeCommand(state, command));
    if (!result.ok) throw new Error(result.error.message);
    state = result.model;
  };
  run({ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  run({ type: "place_part", partId: "oven", typeId: "oven-type", partType: oven, levelId: "L1", position: { x: 0, y: 0 }, mark: "OVEN" });
  run({ type: "place_part", partId: "plate", typeId: "plate-type", partType: { ...exampleFoldingLeaves(), typeName: "Plate" }, levelId: "L1", position: { x: 6000, y: 0 }, mark: "PLATE" });
  return state;
}

function meshOf(solid: Solid): THREE.Mesh {
  if (!solid.mesh) throw new Error("the part should be drawn as a mesh");
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(solid.mesh.positions, 3));
  geometry.setIndex(new THREE.BufferAttribute(solid.mesh.indices, 1));
  const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
  mesh.position.set(...solid.center);
  mesh.rotation.y = solid.yaw;
  mesh.userData.elementId = solid.elementId;
  return mesh;
}

const at = (x: number, y: number): WalkPlace => ({ level: "floor", x, y });
const game: WalkGame = {
  version: 1, title: "Dinner",
  bindings: {
    levels: { floor: "L1" }, parts: { oven: "oven", plate: "plate" },
    places: { "chef-start": at(0, -3000), "server-start": at(9000, -3000), counter: at(6000, -1000), range: at(0, -1200), table: at(9000, -4000) },
  },
  roles: [{ id: "chef", name: "Chef", start: "chef-start" }, { id: "server", name: "Server", start: "server-start", speedMmPerSec: 2000 }],
  items: [{ part: "plate", name: "Plate", at: "counter" }],
  objectives: [
    { id: "open", label: "Open the oven", role: "chef", kind: "use", at: "range", part: "oven", interaction: "door", state: "Open", points: 10 },
    { id: "serve", label: "Serve", role: "server", kind: "bring", at: "table", part: "plate", heightMm: 700, points: 5, after: ["open"] },
  ],
};

type Spot = readonly [number, number, number];
function walkIn(eye: Spot, lookAt: Spot, saved: WalkGame = game, together: Pick<WalkGameHost, "tell" | "others" | "wardrobe"> = {}) {
  let model = kitchen();
  const scene = new THREE.Scene();
  const still = new THREE.Group();
  const floor = new THREE.Mesh(new THREE.BoxGeometry(40, 0.1, 40), new THREE.MeshBasicMaterial());
  floor.position.y = -0.05;
  const draw = () => { still.clear(); for (const part of elementsOfKind(model.elements, "part")) for (const solid of elementSolids(part, DEFAULT_ELEVATIONS, model)) still.add(meshOf(solid)); };
  draw();
  const host: WalkPlayHost = {
    part: (id) => {
      const part = model.elements[asElementId(id)];
      const type = part?.kind === "part" ? model.elements[part.typeId] : undefined;
      return part?.kind === "part" && type?.kind === "part_type" ? { part, definition: type.definition } : null;
    },
    partIds: () => elementsOfKind(model.elements, "part").map((part) => part.id),
    partIdOf: (hit) => { const id: unknown = hit.object.userData.elementId; return typeof id === "string" ? id : null; },
    solids: (part) => partBodySolids(part, DEFAULT_ELEVATIONS, model),
    mesh: ({ solid }) => meshOf(solid),
    hide: (id) => still.children.filter((o) => o.visible && o.userData.elementId === id).map((o) => { o.visible = false; return () => { o.visible = true; }; }),
    settled: () => {},
  };
  const listeners = new Set<(event: UseEvent) => void>();
  const play = new WalkPlay({ ...host, used: (event) => { for (const tell of listeners) tell(event); } });
  const camera = new THREE.PerspectiveCamera();
  const walk = new GameWalkController();
  const views: (WalkGameView | null)[] = [];
  const worn: (string | null)[] = [];
  const lights: (ViewAtmosphere | null)[] = [];
  const steady: boolean[] = [];
  const run = new WalkGameRun({
    scene, drawing: { ...host, solids: (part) => partCarriedSolids(part, DEFAULT_ELEVATIONS, model) }, parts: play, hear: (tell) => { listeners.add(tell); return () => listeners.delete(tell); }, elements: () => model.elements, resetParts: () => play.restart(walk),
    stand: (feet, yaw) => walk.standAt(feet, yaw), pose: () => walk.pose(), dress: (typeId) => worn.push(typeId), light: (atmosphere) => lights.push(atmosphere), steady: (on) => steady.push(on), ...together,
  }, saved, (view) => views.push(view));
  const stand = (from: readonly [number, number, number], to: readonly [number, number, number]) => {
    camera.position.set(...from);
    camera.lookAt(...to);
    camera.updateMatrixWorld();
    walk.resetFromCamera();
  };
  stand(eye, lookAt);
  walk.start(camera, null, () => [still, floor]);
  const tick = (seconds: number) => {
    let drew = false;
    for (let t = 0; t < seconds - 1e-9; t += 0.02) { walk.step(0.02); play.step(0.02, walk, camera); drew = run.step(walk.pose(), camera, 0.02) || drew; }
    return drew;
  };
  const shown = (id: string) => still.children.some((o) => o.visible && o.userData.elementId === id);
  const last = () => { const view = views[views.length - 1]; if (!view) throw new Error("nothing was reported"); return view; };
  return { scene, still, listeners, play, walk, camera, run, stand, tick, shown, views, last, worn, lights, steady, redrawWith: (next: (m: ModelState) => ModelState) => { model = next(model); draw(); walk.invalidateColliders(); play.redraw(walk); run.redraw(); } };
}

it("lets a person carry a thing with no moving parts", () => {
  const { run, stand, tick, shown, redrawWith, last } = walkIn([7, 1.65, 1.2], [7, 1.65, 5]);
  redrawWith((m) => {
    const type = m.elements[asElementId("plate-type")];
    return type?.kind === "part_type" ? { ...m, elements: { ...m.elements, [type.id]: { ...type, definition: { ...exampleFloorDrain(), typeName: "Plate" } } } } : m;
  });
  run.begin("server");
  stand([6, 1.65, 1.2], [6, 0, 0]);
  tick(0.1);
  expect(run.facing()).toMatchObject({ partId: "plate", action: "Pick up" });
  run.use();
  tick(0.1);
  expect([shown("plate"), last().status.carrying]).toEqual([false, { server: "Plate" }]);
  expect(run.group.children.some((c) => c.visible && c.children.some((mesh) => mesh instanceof THREE.Mesh))).toBe(true);
});

it("runs itself with NPCs: the oven opens, the plate is carried, and the model gets everything back", () => {
  const { scene, still, run, tick, shown, views, last, walk } = walkIn([0, 1.65, 12], [0, 1.65, 0]);
  expect(run.missing()).toEqual([]);
  expect(tick(0.1)).toBe(false);
  expect(views).toEqual([]);
  run.begin(null);
  expect(run.group.children.map((c) => c.name)).toEqual(["Chef (NPC)", "Server (NPC)"]);
  expect(last()).toMatchObject({ role: null, status: { phase: "playing", score: 0 } });
  tick(2);
  expect(last().status.objectives.map((o) => o.state)).toEqual(["done", "open"]);
  expect(shown("oven")).toBe(false);
  tick(1.5);
  // On its way: the still plate is hidden, and one rides in front of the server, above the floor.
  expect(shown("plate")).toBe(false);
  const plate = run.group.children.find((c) => !c.name);
  const server = run.group.getObjectByName("Server (NPC)");
  expect(plate?.position.y).toBeGreaterThan(1);
  expect(plate?.position.distanceTo(server?.position ?? new THREE.Vector3(NaN))).toBeLessThan(4);
  tick(4);
  expect(last().status).toMatchObject({ phase: "complete", score: 15 });
  expect(plate?.position.distanceTo(new THREE.Vector3(9, 0.7, 4))).toBeCloseTo(0);
  expect(tick(1)).toBe(false);
  run.end();
  expect(views[views.length - 1]).toBeNull();
  expect(run.group.children).toHaveLength(0);
  expect(still.children.every((o) => o.visible)).toBe(true);
  run.dispose();
  expect(scene.children).toHaveLength(0);
  walk.stop();
});

it("takes over the chef: their own use counts, and the server NPC then moves", () => {
  const { play, run, tick, last, walk, camera, stand } = walkIn([8, 1.65, 8], [8, 1.65, 0]);
  run.begin("chef");
  // They begin where the role does, looking at the first thing to do.
  expect(camera.position.x).toBeCloseTo(0);
  expect(camera.position.z).toBeCloseTo(3);
  expect(camera.getWorldDirection(new THREE.Vector3()).z).toBeCloseTo(-1);
  stand([1.9, 1.65, 1.5], [1.9, 1.65, 0]);
  tick(0.2);
  expect(run.group.children.map((c) => c.name)).toEqual(["Server (NPC)", ""]);
  // One marker, where to stand for the oven. Nothing to pick up, so E stays with the parts.
  expect(run.group.children[1]?.position.toArray()).toEqual([0, 0, 1.2]);
  expect(run.facing()).toBeNull();
  expect(play.use(walk, camera)).not.toBeNull();
  tick(0.1);
  expect(last().status.objectives.map((o) => o.state)).toEqual(["done", "open"]);
  tick(8);
  expect(last().status).toMatchObject({ phase: "complete", roles: [{ id: "chef", npc: false }, { id: "server", npc: true, done: 1 }] });
  // Again, from the start: the oven is shut and the plate is back.
  run.begin("chef");
  expect(play.play.stateOf("oven", "door")).toBe("Shut");
  expect(last().status).toMatchObject({ phase: "playing", score: 0, elapsedSeconds: 0 });
  walk.stop();
});

it("takes over the server: looks at the plate to pick it up, keeps it through a redraw, and sets it down", () => {
  const { run, stand, tick, last, shown, redrawWith, walk } = walkIn([7, 1.65, 1.8], [7, 1.2, 0]);
  run.begin("server");
  stand([7, 1.65, 1.8], [7, 1.2, 0]);
  tick(2.5);
  stand([7, 1.65, 1.2], [7, 1.65, 5]);
  tick(0.1);
  // Within reach, but behind them.
  expect(run.facing()).toBeNull();
  stand([7, 1.65, 1.2], [6.9, 1.2, 0]);
  tick(0.1);
  expect(run.facing()).toMatchObject({ partId: "plate", action: "Pick up", name: "Plate" });
  expect(run.use()).toMatchObject({ local: true });
  tick(0.1);
  expect(shown("plate")).toBe(false);
  expect([run.moved("plate"), run.moved("oven")]).toEqual([true, false]);
  expect(last().status.carrying).toEqual({ server: "Plate" });
  redrawWith((m) => ({ ...m }));
  expect(shown("plate")).toBe(false);
  // Looking ahead, E is free for doors. Looking down sets the plate on the floor.
  stand([7, 1.65, 1.2], [7, 1.65, 5]);
  tick(0.1);
  expect(run.facing()).toBeNull();
  stand([7, 1.65, 1.2], [7, 0, 2]);
  tick(0.1);
  expect(run.facing()).toMatchObject({ action: "Set down" });
  run.use();
  tick(0.1);
  expect(last().status.carrying).toEqual({});
  // Pick it up again and take it where it belongs, however they look.
  stand([7, 1.65, 1.2], [7, 1, 0.9]);
  tick(0.1);
  expect(run.use()).not.toBeNull();
  stand([9, 1.65, 4.3], [9, 1.65, 0]);
  tick(0.1);
  expect(run.facing()).toMatchObject({ action: "Set down" });
  run.use();
  tick(0.1);
  expect(last().status).toMatchObject({ phase: "complete", score: 15 });
  walk.stop();
});

it("holds a thing in each hand and one on the belt, and says why a fourth stays where it is", () => {
  const things = ["plate", "cup", "meter", "chest"];
  const carrying: WalkGame = {
    ...game, carries: {},
    bindings: { ...game.bindings, parts: { oven: "oven", ...Object.fromEntries(things.map((id) => [id, id])) } },
    items: [{ part: "plate", name: "Plate", at: "counter", kg: 2 }, { part: "cup", name: "Cup", at: "counter", kg: 1 }, { part: "meter", name: "Meter", at: "counter", hands: 0 }, { part: "chest", name: "Chest", at: "counter", hands: 2, kg: 40 }],
  };
  const { run, stand, tick, last, redrawWith, camera, walk } = walkIn([7, 1.65, 1.8], [7, 1.2, 0], carrying);
  redrawWith((m) => {
    const plate = m.elements[asElementId("plate")];
    return plate?.kind === "part" ? { ...m, elements: { ...m.elements, ...Object.fromEntries(things.slice(1).map((id) => [id, { ...plate, id: asElementId(id), mark: id }])) } } : m;
  });
  run.begin("server");
  const look = () => { stand([7, 1.65, 1.2], [6.9, 1.2, 0]); tick(0.1); };
  look();
  for (const name of ["Meter", "Cup", "Plate"]) {
    expect(run.facing()).toMatchObject({ action: "Pick up", name });
    expect(run.use()).toMatchObject({ local: true });
    look();
  }
  expect(last().status.carrying).toEqual({ server: "Meter, Cup, Plate" });
  // It says why, and the key does nothing.
  expect(run.facing()).toMatchObject({ partId: "chest", text: "Chest weighs 89 lb. You can carry 50 lb", idle: true });
  expect(run.use()).toBeNull();
  stand([7, 1.65, 1.2], [7, 1.65, 5]);
  tick(0.1);
  const held = run.holding(walk.pose());
  if (!held) throw new Error("nothing held");
  expect(held.map((hand) => hand !== null)).toEqual([true, true]);
  expect(held[0]?.frame).not.toBe(held[1]?.frame);
  // One on each side, and what is on the belt isn't seen.
  const shownGroups = run.group.children.filter((c) => c.visible && c.children.some((mesh) => mesh instanceof THREE.Mesh));
  expect(shownGroups).toEqual(expect.arrayContaining([held[0]?.frame, held[1]?.frame]));
  const across = (frame: THREE.Object3D | undefined) => (frame ? new THREE.Box3().setFromObject(frame).getCenter(new THREE.Vector3()).x - camera.position.x : 0);
  // Facing south, the right hand is to the west.
  expect(across(held[1]?.frame)).toBeLessThan(0);
  expect(across(held[0]?.frame)).toBeGreaterThan(0);
  stand([7, 1.65, 1.2], [7, 0, 2]);
  tick(0.1);
  expect(run.facing()).toMatchObject({ action: "Set down", name: "Plate" });
  run.use();
  tick(0.1);
  expect(last().status.carrying).toEqual({ server: "Meter, Cup" });
});

it("releases a deleted plate and takes hold of it again after undo without restarting the round", () => {
  const { run, stand, tick, last, redrawWith, walk, shown } = walkIn([7, 1.65, 1.8], [7, 1.2, 0]);
  run.begin("server");
  stand([7, 1.65, 1.8], [7, 1.2, 0]);
  tick(2.5);
  stand([7, 1.65, 1.2], [6.9, 1.2, 0]);
  tick(0.1);
  expect(run.use()).toMatchObject({ local: true });
  tick(0.1);
  expect(run.holding(walk.pose())).not.toBeNull();
  const score = last().status.score;
  let before: ModelState;
  redrawWith((m) => {
    before = m;
    return { ...m, elements: Object.fromEntries(Object.entries(m.elements).filter(([id]) => id !== "plate")) };
  });
  tick(0.1);
  expect(run.holding(walk.pose())).toBeNull();
  expect(last().said.map((line) => line.text)).toContain("Plate is no longer visible in the model.");
  redrawWith(() => before);
  tick(0.1);
  expect(run.holding(walk.pose())).not.toBeNull();
  expect(shown("plate")).toBe(false);
  expect(last().status).toMatchObject({ phase: "playing", score, carrying: { server: "Plate" } });
  run.dispose();
  walk.stop();
});

it("says which parts are gone, and an edit that deletes one mid-play doesn't stop the walk", () => {
  const { run, tick, redrawWith, walk } = walkIn([0, 1.65, 12], [0, 1.65, 0]);
  run.begin(null);
  tick(3);
  redrawWith((m) => ({ ...m, elements: Object.fromEntries(Object.entries(m.elements).filter(([id]) => id !== "plate")) }));
  expect(run.missing()).toEqual(['part "plate"']);
  expect(() => tick(4)).not.toThrow();
  run.dispose();
  walk.stop();
});

const locked: WalkGame = {
  version: 1, title: "Vault",
  bindings: { levels: { floor: "L1" }, parts: { oven: "oven", plate: "plate" }, places: { start: { ...at(1900, -1500), turnDeg: 90 }, far: { ...at(15_000, 15_000), turnDeg: 0 } } },
  roles: [{ id: "me", name: "Me", start: "start", avatar: "robot" }, { id: "guard", name: "Guard", start: "far", npc: true, does: [{ kind: "wait", seconds: 1 }, { kind: "say", text: "Halt" }] }],
  items: [{ part: "plate", name: "Plate" }],
  locks: [{ part: "oven", if: [{ kind: "holds", part: "plate" }], say: "Bring the plate" }],
  rules: [
    { id: "opened", when: [{ kind: "state", part: "oven", interaction: "door", state: "Open" }], do: [{ kind: "say", text: "It opens" }, { kind: "move", place: "far" }] },
    { id: "auto", when: [{ kind: "timer", seconds: 3 }], do: [{ kind: "set", part: "oven", interaction: "door", state: "Open" }] },
  ],
};

it("shows what the design keeps shut like anything else, until someone tries it", () => {
  const { locks: _none, rules: _rules, ...open } = locked;
  const say = "The door needs 30 in. to open. There is 14 in. to the wall.";
  const { play, run, tick, last, walk, camera } = walkIn([8, 1.65, 8], [8, 1.65, 0], { ...open, stops: [{ id: "door", part: "oven", interaction: "door", say }] });
  run.begin("me");
  tick(0.2);
  expect(run.prompted(play.current())).toMatchObject({ partId: "oven", action: "Open" });
  expect(play.use(walk, camera)).toBeNull();
  tick(0.1);
  expect(play.play.stateOf("oven", "door")).toBe("Shut");
  expect(last().said.map(({ text }) => text)).toEqual([say]);
  expect(last().status.stops).toMatchObject([{ id: "door", foundAtSeconds: expect.any(Number) }]);
  run.dispose();
  walk.stop();
});

it("leaves something light where it is when it can't be brought where it should go, and says why once they try", () => {
  const say = "The hatch is 20 in. wide. The plate needs 22 in.";
  const { run, stand, tick, shown, last, walk } = walkIn([7, 1.65, 1.2], [7, 1.65, 5], { ...game, objectives: [{ id: "serve", label: "Serve", role: "server", kind: "bring", at: "table", part: "plate" }, { id: "go", label: "Go", role: "server", kind: "reach", at: "table" }], stops: [{ id: "hatch", part: "plate", say, objectives: ["serve"] }] });
  run.begin("server");
  stand([7, 1.65, 1.2], [6.9, 1.2, 0]);
  tick(0.2);
  expect(run.facing()).toMatchObject({ partId: "plate", action: "Pick up" });
  expect(last().said).toEqual([]);
  expect(run.use()).toBeNull();
  tick(0.1);
  expect([shown("plate"), last().status.carrying, last().said.map(({ text }) => text)]).toEqual([true, {}, [say]]);
  expect(last().status.stops).toMatchObject([{ id: "hatch", foundAtSeconds: expect.any(Number) }]);
  run.dispose();
  walk.stop();
});

it("keeps a locked part shut under the walker's hand, and lets a rule open it and move them", () => {
  const { play, run, tick, last, walk, camera, worn, listeners } = walkIn([8, 1.65, 8], [8, 1.65, 0], locked);
  run.begin("me");
  expect(worn.at(-1)).toBe("robot");
  tick(0.2);
  expect(run.prompted(play.current())).toMatchObject({ partId: "oven", action: "Locked" });
  expect(play.use(walk, camera)).toBeNull();
  tick(0.1);
  expect(play.play.stateOf("oven", "door")).toBe("Shut");
  expect(last().said.map(({ text, from }) => ({ text, from }))).toEqual([{ text: "Bring the plate", from: null }]);
  tick(1);
  // Said too far off to hear: only a sign over there.
  expect(last().said.map((s) => s.text)).not.toContain("Halt");
  expect(run.group.getObjectByName("Walk sign")).toBeDefined();
  tick(2);
  expect(play.play.stateOf("oven", "door")).toBe("Open");
  expect(camera.position.x).toBeCloseTo(15);
  expect(camera.position.z).toBeCloseTo(-15);
  expect(camera.getWorldDirection(new THREE.Vector3()).x).toBeCloseTo(1);
  expect(last().said.map((s) => s.text)).toContain("It opens");
  tick(6);
  expect(last().said.map((s) => s.text)).not.toContain("It opens");
  // A new play has the lock back and the part shut, and leaving gives them back what they wore.
  run.end();
  expect(worn.at(-1)).toBeNull();
  expect(play.play.stateOf("oven", "door")).toBe("Shut");
  expect(play.use(walk, camera)).toBeNull();
  run.dispose();
  expect([play.allows, listeners.size]).toEqual([null, 0]);
  walk.stop();
});

const spooky: WalkGame = {
  version: 1, title: "Lights out",
  bindings: { levels: { floor: "L1" }, places: { start: at(0, -8000), den: at(9000, -8000) } },
  roles: [{ id: "me", name: "Me", start: "start" }, { id: "it", name: "It", start: "den", npc: true, away: true, does: [{ kind: "wait", seconds: 60 }] }],
  rules: [
    { id: "jump", when: [{ kind: "timer", seconds: 1 }], do: [{ kind: "move", role: "it", before: "me", aheadMm: 2000 }] },
    { id: "gone", when: [{ kind: "timer", seconds: 2 }], do: [{ kind: "away", role: "it" }] },
    { id: "dark", when: [{ kind: "begin" }], do: [{ kind: "look", atmosphere: { darkness: 0.9 } }] },
  ],
};

it("puts someone right before the walker at once and takes them away again", () => {
  const { run, tick, walk, camera } = walkIn([0, 1.65, 8], [0, 1.65, 0], spooky);
  run.begin("me");
  tick(0.5);
  const it = () => run.group.getObjectByName("It (NPC)");
  expect(it()?.visible).toBe(false);
  tick(0.6);
  const seen = it();
  if (!seen) throw new Error("it isn't drawn");
  expect(seen.visible).toBe(true);
  // Two metres ahead of the eye, not on its way there from the den.
  const ahead = camera.getWorldDirection(new THREE.Vector3()).setY(0).normalize().multiplyScalar(2).add(camera.position);
  expect(Math.hypot(seen.position.x - ahead.x, seen.position.z - ahead.z)).toBeLessThan(0.1);
  tick(1);
  expect(it()?.visible).toBe(false);
  run.dispose();
  walk.stop();
});

it("makes what its people wear from when it is there to play, so whoever jumps out is dressed", () => {
  const [mascot] = builtinPartTypes().filter(({ definition }) => avatarOf(definition));
  if (!mascot) throw new Error("no built-in avatar");
  const material = new THREE.MeshStandardMaterial();
  const wardrobe = new Wardrobe({ definition: () => null, types: () => [], meshes: (d) => partTypeMeshes(d, "m"), skins: () => [], material: () => material });
  const { run, tick, walk } = walkIn([0, 1.65, 8], [0, 1.65, 0], { ...spooky, roles: spooky.roles.map((role) => (role.id === "it" ? { ...role, avatar: mascot.id } : role)) }, { wardrobe });
  expect(wardrobe.busy).toBe(true);
  // They are away when the game begins, and what they wear is made before anyone sees them.
  run.begin("me");
  tick(0.1);
  wardrobe.step(() => true);
  const it = () => run.group.getObjectByName("It (NPC)");
  tick(0.5);
  expect(it()?.visible).toBe(false);
  for (let i = 0; i < 40 && !it()?.visible; i++) tick(0.02);
  expect(it()?.visible).toBe(true);
  expect(it()?.getObjectByName("Vest")).toBeUndefined();
  // Nothing of them is on the floor before they jump out, nor once they are gone.
  const patch = () => {
    const [drawn] = wardrobe.shadows.group.children;
    return drawn instanceof THREE.InstancedMesh ? drawn.geometry.getAttribute("strength").getX(0) : 0;
  };
  expect(patch()).toBeGreaterThan(0.9);
  tick(1);
  expect(it()?.visible).toBe(false);
  expect(patch()).toBe(0);
  // Kept between two plays, and let go with the game.
  run.end();
  const kept = wardrobe.figure(mascot.definition);
  expect(kept).not.toBeNull();
  kept?.dispose();
  run.dispose();
  expect(wardrobe.figure(mascot.definition)).toBeNull();
  walk.stop();
});

it("lights the walk as the game asks, steadily in a gentle play, and gives it back", () => {
  const { run, tick, lights, steady } = walkIn([0, 1.65, 8], [0, 1.65, 0], spooky);
  run.gentle(true);
  run.begin("me");
  expect(steady).toEqual([true]);
  tick(0.1);
  expect(lights).toEqual([{ darkness: 0.9 }]);
  run.end();
  expect(lights).toEqual([{ darkness: 0.9 }, null]);
  run.gentle(false);
  run.begin("me");
  tick(0.1);
  expect(steady).toEqual([true, false]);
  run.dispose();
  expect(lights.at(-1)).toBeNull();
});

it("hears the game's sounds from where they are, and less far in a place that says so", () => {
  const played = jest.spyOn(WalkSounds.prototype, "play").mockImplementation(() => undefined);
  const bell = { id: "bell", when: [{ kind: "timer" as const, seconds: 1, every: true }], do: [{ kind: "sound" as const, sound: "bell", place: "east" }, { kind: "sound" as const, sound: "chime" }] };
  const { run, tick, stand, walk } = walkIn([0, 1.65, 12], [0, 1.65, 0], {
    ...game, rules: [bell], hearing: { faintFromMm: 60_000 },
    bindings: { ...game.bindings, places: { ...game.bindings.places, east: at(12_000, -12_000), hall: { ...at(0, 0), sizeMm: { x: 6000, y: 6000 }, hearing: { fullWithinMm: 1000, faintFromMm: 8000 } } } },
  });
  const from = (sound: string) => played.mock.calls.filter(([name]) => name === sound).at(-1)?.[1]?.();
  const feet = () => { const pose = walk.pose(); if (!pose) throw new Error("not walking"); return pose; };
  expect(run.hearing(feet())).toBeUndefined();
  run.begin(null);
  tick(1.1);
  // Looking north, the bell is 12 m to the right.
  expect(from("bell")?.volume).toBeGreaterThan(0.5);
  expect(from("bell")?.balance).toBeGreaterThan(0.6);
  expect(played.mock.calls.find(([name]) => name === "chime")?.[1]).toBeNull();
  expect(run.hearing(feet())).toEqual({ faintFromMm: 60_000 });
  stand([0, 1.65, 0], [0, 1.65, -5]);
  tick(1);
  expect(run.hearing(feet())?.faintFromMm).toBe(8000);
  expect(from("bell")?.volume).toBe(0);
  run.end();
  expect(run.hearing(feet())).toBeUndefined();
  run.dispose();
  walk.stop();
  played.mockRestore();
});

/** Two people's pages in one walk, telling each other what the walk would. */
function oneWalk(saved: WalkGame = game) {
  let now = 0;
  const clock = jest.spyOn(performance, "now").mockImplementation(() => now);
  const post: (() => void)[] = [];
  const names = ["a", "b"] as const;
  type Name = (typeof names)[number];
  const pages = new Map<Name, ReturnType<typeof walkIn>>();
  const other = (name: Name): Name => (name === "a" ? "b" : "a");
  const roots = new Map(names.map((name) => [name, new THREE.Object3D()]));
  const enter = (name: Name, eye: Spot, look: Spot) => {
    const page = walkIn(eye, look, saved, {
      tell: (said, runs) => post.push(() => pages.get(other(name))?.run.heard(name, said, runs)),
      others: () => [other(name)].flatMap((connection) => {
        const pose = pages.get(connection)?.walk.pose();
        const root = roots.get(connection);
        if (!pose || !root) return [];
        root.position.copy(pose);
        root.rotation.y = pose.yaw;
        return [{ connection, feet: pose, root }];
      }),
    });
    pages.set(name, page);
    return page;
  };
  const tick = (seconds: number) => {
    for (let t = 0; t < seconds - 1e-9; t += 0.02) {
      now += 20;
      for (const deliver of post.splice(0)) deliver();
      for (const page of pages.values()) page.tick(0.02);
    }
  };
  return { enter, tick, pages, over: () => { clock.mockRestore(); for (const page of pages.values()) page.walk.stop(); } };
}

it("is one round for two people in one walk: the same NPCs, things and score, and someone goes on when the other leaves", () => {
  const { enter, tick, pages, over } = oneWalk();
  const a = enter("a", [0, 1.65, 12], [0, 1.65, 0]);
  tick(1);
  a.run.begin("chef");
  tick(0.5);
  const b = enter("b", [9, 1.65, 3], [9, 1.65, 0]);
  tick(1);
  // They came in after it began, and got the free role without asking.
  expect([a.last(), b.last()]).toMatchObject([{ role: "chef", others: 1 }, { role: "server", others: 1 }]);
  expect([a, b].map((p) => p.run.group.children.filter((c) => c.name.endsWith("(NPC)")).length)).toEqual([0, 0]);
  // The chef opens the oven on one page, by hand. Both score it.
  a.stand([1.9, 1.65, 1.5], [1.9, 1.65, 0]);
  tick(0.2);
  expect(a.play.use(a.walk, a.camera)).not.toBeNull();
  tick(0.5);
  for (const page of [a, b]) expect(page.last().status).toMatchObject({ score: 10, phase: "playing" });
  // The server takes the plate: gone from its place on both, and in their hands on the other's page.
  b.stand([7, 1.65, 1.2], [6.9, 1.2, 0]);
  tick(0.2);
  expect(b.run.facing()).toMatchObject({ partId: "plate", action: "Pick up" });
  expect(b.run.use()).toMatchObject({ local: true });
  tick(0.4);
  for (const page of [a, b]) expect([page.shown("plate"), page.last().status.carrying]).toEqual([false, { server: "Plate" }]);
  const carried = a.run.group.children.find((c) => !c.name && Math.hypot(c.position.x - 7, c.position.z - 1.2) < 2 && c.position.y > 1);
  expect(carried?.position.y).toBeCloseTo(1.05, 1);
  // The chef, whose page plays it, leaves. The server's goes on, with an NPC as the chef and the plate still in hand.
  pages.delete("a");
  b.run.left("a");
  tick(1);
  expect(b.last()).toMatchObject({ others: 0, role: "server", status: { score: 10, carrying: { server: "Plate" } } });
  expect(b.run.group.getObjectByName("Chef (NPC)")).toBeTruthy();
  b.stand([9, 1.65, 4], [9, 0.7, 3]);
  tick(0.2);
  expect(b.run.use()).not.toBeNull();
  tick(0.2);
  expect(b.last().status).toMatchObject({ phase: "complete", score: 15 });
  over();
  a.walk.stop();
});

it("lets each person in a round hear it from where they stand, on their own page, whichever page plays it", () => {
  const heard = new Map<WalkSounds, Heard | null>();
  const played = jest.spyOn(WalkSounds.prototype, "play").mockImplementation(function (this: WalkSounds, _sound, hears) { heard.set(this, hears && hears()); });
  const saved: WalkGame = {
    ...game, hearing: { faintFromMm: 60_000 },
    rules: [{ id: "bell", when: [{ kind: "timer", seconds: 1, every: true }], do: [{ kind: "sound", sound: "bell", place: "east" }] }],
    bindings: { ...game.bindings, places: { ...game.bindings.places, east: at(12_000, -12_000), hall: { ...at(0, 0), sizeMm: { x: 6000, y: 6000 }, hearing: { fullWithinMm: 1000, faintFromMm: 8000 } } } },
  };
  const { enter, tick, pages, over } = oneWalk(saved);
  const hearing = ({ run, walk }: ReturnType<typeof walkIn>) => { const pose = walk.pose(); return pose ? run.hearing(pose)?.faintFromMm : undefined; };
  const volumes = () => [...heard.values()].map((how) => how?.volume);
  // The one whose page plays it stands in the hall, where little is heard. The other is outside, with the bell 12 m to their right.
  const a = enter("a", [0, 1.65, 0], [0, 1.65, -5]);
  a.run.begin("chef");
  a.stand([0, 1.65, 0], [0, 1.65, -5]);
  const b = enter("b", [0, 1.65, 12], [0, 1.65, 0]);
  tick(0.5);
  b.stand([0, 1.65, 12], [0, 1.65, 0]);
  tick(1.5);
  expect([a.last(), b.last()]).toMatchObject([{ role: "chef", others: 1 }, { role: "server", others: 1 }]);
  expect([hearing(a), hearing(b)]).toEqual([8000, 60_000]);
  expect(heard.size).toBe(2);
  expect(Math.min(...volumes().map(Number))).toBe(0);
  expect(Math.max(...volumes().map(Number))).toBeGreaterThan(0.5);
  expect([...heard.values()].find((how) => how?.volume)?.balance).toBeGreaterThan(0.6);
  // They change places, so now it is the follower who hears little.
  b.stand([0, 1.65, 0], [0, 1.65, -5]);
  a.stand([0, 1.65, 12], [0, 1.65, 0]);
  tick(1.2);
  expect([hearing(a), hearing(b)]).toEqual([60_000, 8000]);
  expect(volumes().filter((volume) => volume === 0)).toHaveLength(1);
  // Someone sets the hall another way while they play, and then the one whose page played it leaves.
  const hall = saved.bindings.places?.hall;
  if (!hall) throw new Error("no hall");
  const louder = { ...saved, bindings: { ...saved.bindings, places: { ...saved.bindings.places, hall: { ...hall, hearing: { faintFromMm: 90_000 } } } } };
  for (const page of [a, b]) page.run.change(louder);
  tick(0.5);
  expect(hearing(b)).toBe(90_000);
  pages.delete("a");
  b.run.left("a");
  tick(1);
  expect(hearing(b)).toBe(90_000);
  a.walk.stop();
  over();
  played.mockRestore();
});

/** The hall carries sound 8 m and everywhere else 60 m. The bell is 12 m from both spots, and further than either from the other. */
const loudHall: WalkGame["bindings"] = {
  ...game.bindings,
  places: {
    ...game.bindings.places, inside: at(0, 0), outside: at(0, -12_000), "bell-in": at(12_000, 0), "bell-out": at(12_000, -12_000),
    hall: { ...at(0, 0), sizeMm: { x: 6000, y: 6000 }, hearing: { fullWithinMm: 1000, faintFromMm: 8000 } },
  },
};

it.each([
  ["out of the hall", "inside", "outside", "bell-out", true],
  ["into the hall", "outside", "inside", "bell-in", false],
])("hears a sound and words from a rule that moves them %s from where they end up, on either page", (_way, from, to, bell, hears) => {
  const heard = new Map<WalkSounds, Heard | null>();
  const played = jest.spyOn(WalkSounds.prototype, "play").mockImplementation(function (this: WalkSounds, sound, how) { if (sound === "bell") heard.set(this, how && how()); });
  const { enter, tick, over } = oneWalk({
    ...game, hearing: { faintFromMm: 60_000 }, bindings: loudHall,
    rules: [
      { id: "ready", when: [{ kind: "timer", seconds: 2 }], do: [{ kind: "move", role: "chef", place: from }, { kind: "move", role: "server", place: from }] },
      { id: "go", when: [{ kind: "timer", seconds: 4 }], do: [{ kind: "move", role: "chef", place: to }, { kind: "move", role: "server", place: to }, { kind: "sound", sound: "bell", place: bell }, { kind: "say", text: "Mind the door", place: "server-start" }] },
    ],
  });
  const a = enter("a", [0, 1.65, 9], [0, 1.65, 0]);
  a.run.begin("chef");
  const b = enter("b", [9, 1.65, 9], [9, 1.65, 0]);
  tick(5);
  expect([a.last(), b.last()]).toMatchObject([{ role: "chef", others: 1 }, { role: "server", others: 1 }]);
  const volumes = [...heard.values()].map((how) => how?.volume ?? NaN);
  expect(volumes).toHaveLength(2);
  // The words are near enough to read from inside the hall, not from outside.
  expect([a, b].map((page) => page.last().said.map(({ text }) => text))).toEqual(hears ? [[], []] : [["Mind the door"], ["Mind the door"]]);
  for (const volume of volumes) if (hears) expect(volume).toBeGreaterThan(0.5); else expect(volume).toBe(0);
  over();
  played.mockRestore();
});

it("charges a slow visible frame to the full game clock", () => {
  const { run, walk, camera, last } = walkIn([0, 1.65, 12], [0, 1.65, 0], { ...game, timeLimitSeconds: 2 });
  run.begin("chef");
  run.step(walk.pose(), camera, 0.25, false, 1.1);
  expect(last().status.phase).toBe("playing");
  run.step(walk.pose(), camera, 0.25, false, 1.1);
  expect(last().status.phase).toBe("time_up");
  walk.stop();
});

it.each([
  ["complete", { rules: [{ id: "over", when: [{ kind: "timer", seconds: 2 }], do: [{ kind: "sound", sound: "bell", place: "bell-out" }, { kind: "end", won: true }] }] }],
  ["lost", { rules: [{ id: "over", when: [{ kind: "timer", seconds: 2 }], do: [{ kind: "sound", sound: "bell", place: "bell-out" }, { kind: "end" }] }] }],
  ["time_up", { timeLimitSeconds: 2 }],
] satisfies readonly [string, Partial<WalkGame>][])("lets voices carry as usual on both pages once the round is over: %s", (phase, ends) => {
  const played = jest.spyOn(WalkSounds.prototype, "play").mockImplementation(() => undefined);
  const { enter, tick, over } = oneWalk({ ...game, hearing: { faintFromMm: 60_000 }, bindings: loudHall, ...ends });
  const a = enter("a", [0, 1.65, 12], [0, 1.65, 0]);
  a.run.begin("chef");
  const b = enter("b", [9, 1.65, 9], [9, 1.65, 0]);
  const hearing = () => [a, b].map(({ run, walk }) => { const pose = walk.pose(); return pose ? run.hearing(pose)?.faintFromMm : null; });
  tick(1);
  // The chef starts in the hall and the server outside it.
  expect(hearing()).toEqual([8000, 60_000]);
  tick(2);
  // The panel with how it went is still up.
  expect([a.last().status.phase, b.last().status.phase]).toEqual([phase, phase]);
  expect(hearing()).toEqual([undefined, undefined]);
  over();
  played.mockRestore();
});

it("goes on when someone changes the game or the building: an NPC is added, a place moves, and the plate stays in hand", () => {
  const { run, stand, tick, last, shown, redrawWith, walk } = walkIn([7, 1.65, 1.8], [7, 1.2, 0]);
  run.begin("server");
  stand([7, 1.65, 1.8], [7, 1.2, 0]);
  tick(2.5);
  stand([7, 1.65, 1.2], [6.9, 1.2, 0]);
  tick(0.1);
  run.use();
  tick(0.1);
  const { score, elapsedSeconds } = last().status;
  expect(last().status.carrying).toEqual({ server: "Plate" });
  run.change({ ...game, roles: [...game.roles, { id: "ghost", name: "Ghost", start: game.roles[0]?.start ?? "", npc: true }] });
  tick(0.1);
  expect(last()).toMatchObject({ role: "server", status: { phase: "playing", score, carrying: { server: "Plate" } } });
  expect(last().status.elapsedSeconds).toBeGreaterThanOrEqual(elapsedSeconds);
  expect(run.group.children.map((c) => c.name).filter(Boolean).sort()).toEqual(["Chef (NPC)", "Ghost (NPC)"]);
  expect(shown("plate")).toBe(false);
  // The oven is moved in the model while they play.
  redrawWith((m) => ({ ...m, elements: Object.fromEntries(Object.entries(m.elements).map(([id, el]) => [id, id === "oven" && el.kind === "part" ? { ...el, position: { x: el.position.x + 500, y: el.position.y } } : el])) }));
  tick(0.1);
  expect(last().status.carrying).toEqual({ server: "Plate" });
  expect([last().status.score, shown("plate")]).toEqual([score, false]);
  stand([9, 1.65, 4.3], [9, 1.65, 0]);
  tick(0.1);
  run.use();
  tick(0.1);
  expect(last().status).toMatchObject({ phase: "complete", score: 15 });
  walk.stop();
});

it("uses the actual view pitch and heading when throwing a carried item", () => {
  const practice: WalkGame = {
    ...game, roles: [{ id: "server", name: "Server", start: "counter" }],
    bindings: { ...game.bindings, places: { ...game.bindings.places, goal: at(7000, 2800) } },
    objectives: [{ id: "exit", kind: "reach", role: "server", label: "Exit", at: "table" }],
    rules: [{ id: "scoreIt", when: [{ kind: "through", part: "plate" }], do: [{ kind: "count", counter: "score", by: 2 }] }],
    items: [{ part: "plate", name: "Ball", at: "counter", toss: { target: "goal", heightMm: 2440, openingMm: 229,
      radiusMm: 115, edgeMm: 10, loftDeg: 48, speedMmPerSec: 7100, releaseMm: 1700, bounce: 0.7, returnSeconds: 3,
      handling: { passSpeedMmPerSec: 8500, reachMm: 680, pushMmPerSec: 5000,
        follow: [{ seconds: 0, sideMm: 110, aheadMm: 300, belowMm: 270 }, { seconds: 0.3, sideMm: 80, aheadMm: 480, belowMm: -50 }] } } }],
  };
  const { run, stand, tick, last, walk } = walkIn([7, 1.65, 1.2], [6.9, 1.2, 0], practice);
  run.begin("server");
  stand([7, 1.65, 1.2], [6.9, 1.2, 0]);
  tick(0.1);
  expect(run.facing()?.action).toBe("Pick up");
  run.use();
  stand([7, 1.65, 1.2], [7, 0, 0.2]);
  tick(0.1);
  expect(run.facing()?.action).toBe("Set down");
  stand([7, 1.65, 1.2], [7, 1.65, 0.2]);
  tick(0.1);
  expect(run.facing()?.action).toBe("Pass");
  stand([7, 1.65, 1.2], [7, 0.95, 0.2]);
  tick(0.1);
  expect(run.facing()?.action).toBe("Dribble");
  run.use();
  tick(0.1);
  expect(run.holding(walk.pose())?.[1]?.grip.kind).toBe("push");
  tick(0.5);
  expect(run.facing()?.action).toBe("Dribble");
  stand([7, 1.65, 1.2], [7, 1.65 + Math.tan(11 * Math.PI / 180), 0.2]);
  tick(0.1);
  expect(run.facing()?.action).toBe("Throw");
  run.use();
  tick(0.04);
  const early = run.holding(walk.pose())?.[1]?.frame.position.y ?? Infinity;
  tick(0.2);
  expect(run.holding(walk.pose())?.[1]?.frame.position.y).toBeGreaterThan(early);
  tick(1.36);
  expect(run.holding(walk.pose())).toBeNull();
  expect(last().status.score).toBe(2);
});
