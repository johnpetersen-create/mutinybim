/**
 * @jest-environment node
 *
 * A saved game on a walk: a person's feet and hands reach the kernel's rules,
 * and the NPCs, markers and carried things are drawn from what comes back.
 */
import * as THREE from "three";
import { asElementId, DEFAULT_SETTINGS, elementsOfKind, exampleFoldingLeaves, executeCommand, setPartMeshProvider, withUpgradePolicy, type ModelState, type UseEvent, type WalkGame, type WalkPlace } from "@permitzip/bim-kernel";
import { MeshCache } from "@permitzip/bim-geometry";
import { nodeManifoldEngine } from "../../bim-geometry/testing/node-manifold";
import { GameWalkController } from "../src/game-walk";
import { DEFAULT_ELEVATIONS, elementSolids, partBodySolids, type Solid } from "../src/native-geometry";
import { WalkGameRun, type WalkGameHost, type WalkGameView } from "../src/walk-game";
import { WalkPlay, type WalkPlayHost } from "../src/walk-play";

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
function walkIn(eye: Spot, lookAt: Spot, saved: WalkGame = game, together: Pick<WalkGameHost, "tell" | "others"> = {}) {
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
  const run = new WalkGameRun({
    scene, drawing: host, parts: play, hear: (tell) => { listeners.add(tell); return () => listeners.delete(tell); }, elements: () => model.elements, resetParts: () => play.restart(walk),
    stand: (feet, yaw) => walk.standAt(feet, yaw), dress: (typeId) => worn.push(typeId), ...together,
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
  return { scene, still, listeners, play, walk, camera, run, stand, tick, shown, views, last, worn, redrawWith: (next: (m: ModelState) => ModelState) => { model = next(model); draw(); walk.invalidateColliders(); play.redraw(walk); run.redraw(); } };
}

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

it("is one round for two people in one walk: the same NPCs, things and score, and someone goes on when the other leaves", () => {
  let now = 0;
  const clock = jest.spyOn(performance, "now").mockImplementation(() => now);
  const post: (() => void)[] = [];
  const names = ["a", "b"] as const;
  type Name = (typeof names)[number];
  const pages = new Map<Name, ReturnType<typeof walkIn>>();
  const other = (name: Name): Name => (name === "a" ? "b" : "a");
  const roots = new Map(names.map((name) => [name, new THREE.Object3D()]));
  const enter = (name: Name, eye: Spot, look: Spot) => {
    const page = walkIn(eye, look, game, {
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
  clock.mockRestore();
  for (const page of [a, b]) page.walk.stop();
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
