/**
 * What an add-on adds to a walk: something to use, and how it moves. The
 * add-on here is one outside this repository could ship: it imports only
 * `@permitzip/bim-pack/runtime` and `@permitzip/bim-viewer-3d/walk-mover-point`.
 */
import * as THREE from "three";
import { asElementId, DEFAULT_SETTINGS, executeCommand, UsableIndex, withUpgradePolicy, type ModelState, type Usable, type UseEvent } from "@permitzip/bim-kernel";
import { bindModelPacks, unbindModelPacks } from "@permitzip/bim-kernel/packs";
import { PackSet, runPackConformance, withPackSet } from "@permitzip/bim-pack";
import { ARCHITECTURE_PACK } from "@permitzip/bim-pack-architecture";
import { contribute, declaredPoint, definePack, PACK_CONTRACT_VERSION, USABLE_SOURCE_POINT } from "@permitzip/bim-pack/runtime";
import { WALK_MOVER_POINT, walkMoverRowProblems, type WalkMover } from "@permitzip/bim-viewer-3d/walk-mover-point";
import { DEFAULT_ELEVATIONS, elementSolids, type Solid } from "../src/native-geometry";
import { ModelViewer3D } from "../src/viewer";
import { WalkPlay } from "../src/walk-play";
import { walkMover } from "../src/walk-movers";
import { WalkEffects } from "../src/walk-effects";
import { WalkUse, walkTargets } from "../src/walk-use";

const heights: number[] = [];
const disposed = jest.fn();
const hoist: WalkMover = {
  id: "hoist.lift",
  label: "Lifts whole",
  problem: (how) => (typeof how === "object" && how !== null && "riseMm" in how && typeof how.riseMm === "number" ? null : "it needs riseMm"),
  start({ how, scene, meshes }) {
    const rise = (how as { riseMm: number }).riseMm / 1000; // Checked by `problem`.
    const moving = new THREE.Group();
    moving.add(...meshes());
    scene.add(moving);
    return { step(fraction) { moving.position.y = fraction * rise; heights.push(moving.position.y); }, dispose() { moving.removeFromParent(); disposed(); } };
  },
};

const wall = (patch: Partial<Usable>): Usable => ({
  id: "wall", name: "Wall", trigger: "use", seconds: 0.2, aim: { missMm: 900 }, mover: "hoist.lift", how: { riseMm: 3000 },
  states: [{ name: "Down", action: "Lower", values: { up: 0 } }, { name: "Up", action: "Raise", values: { up: 1 } }], ...patch,
});
const outside = (patch: Partial<Usable> = {}, mover: WalkMover = hoist, point = WALK_MOVER_POINT) => definePack(
  { id: "hoist", name: "Hoists (test)", version: "1.0.0", kernel: `^${PACK_CONTRACT_VERSION}` },
  [contribute(USABLE_SOURCE_POINT, [{ id: "hoist.walls", label: "Walls that lift", kinds: ["wall"], ofElement: () => [wall(patch)] }]), contribute(point, [mover])],
);

const model = (() => {
  let state: ModelState = { modelId: "movers", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  for (const command of [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    { type: "create_element", elementId: "w", kind: "wall", levelId: "L1", size: { thicknessMm: 100, heightMm: 3000 }, placement: { kind: "line", start: { x: -500, y: 1500 }, end: { x: 500, y: 1500 } } },
  ] as const) {
    const result = withUpgradePolicy(() => true, () => executeCommand(state, command));
    if (!result.ok) throw new Error(result.error.message);
    state = result.model;
  }
  return state;
})();

/** One person's walk, wired as the viewer wires it. */
function walker(opened = jest.fn()) {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(60, 1.6, 0.01, 100);
  camera.position.y = 1.4;
  camera.updateMatrixWorld();
  const events: UseEvent[] = [];
  const index = new UsableIndex();
  index.read(model.elements);
  const el = model.elements[asElementId("w")];
  if (!el) throw new Error("no wall");
  const solids: readonly Solid[] = elementSolids(el, DEFAULT_ELEVATIONS, model);
  let use: WalkUse | undefined;
  const play = new WalkPlay({
    usesOf: (id) => index.usesOf(id), usableIds: () => index.ids(), move: (id, values) => void use?.move(id, values), near: (id, mm) => use?.near(id, mm), used: (e) => events.push(e),
    part: () => null, partIds: () => [], partIdOf: () => null, solids: () => [], mesh: () => new THREE.Mesh(), hide: () => [], settled: () => {},
  });
  const hints: string[] = [];
  use = new WalkUse(scene, camera, document.createElement("canvas"), () => true, (hint) => hints.push(hint), { play: play.play, facing: () => null, use: () => null, receive: () => false });
  use.setTargets(walkTargets(index.ids(), {
    usesOf: (id) => index.usesOf(id), markOf: () => "W-1", solids: () => solids, shown: () => true,
    open(id, usable, drawn) {
      opened();
      const motion = usable.mover === undefined ? null : walkMover(usable.mover)?.start?.({ elementId: id, scene, colliders: new THREE.Group(), how: usable.how, solids: drawn, material: () => new THREE.MeshBasicMaterial(), meshes: () => drawn.map(() => new THREE.Mesh()), take: () => [] });
      return motion ? { door: motion, restore: () => motion.dispose() } : null;
    },
  }));
  const tick = (seconds: number) => {
    for (let left = seconds; left > 0; left -= 0.05) {
      const { moved } = play.play.step(0.05);
      for (const id of moved) use.move(id, play.play.valuesOf(id));
      use.step(0.05);
    }
  };
  return { use, play, events, hints, tick, opened };
}
const press = () => window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyE" }));
const pose = { x: 0, y: 0, z: 0, eyeHeight: 1.4, yaw: 0, pitch: 0 };

beforeEach(() => { heights.length = 0; disposed.mockClear(); });

it("uses and moves something only an outside add-on knows about, and another walker sees it", () => {
  expect(runPackConformance(outside(), { points: [declaredPoint(WALK_MOVER_POINT, walkMoverRowProblems)] })).toEqual({ ok: true, problems: [] });
  withPackSet(PackSet.create([ARCHITECTURE_PACK, outside()]), () => {
    const a = walker();
    const b = walker();
    try {
      a.tick(0.1);
      expect(a.hints.at(-1)).toBe("Raise · Wall");
      press();
      // Both hear the key in one window; only what each does with a message matters after this.
      expect(a.use.pending).toEqual({ id: "w", use: "wall", value: 1, seq: 1 });
      a.tick(1);
      expect(heights.at(-1)).toBeCloseTo(3);
      expect(a.events).toEqual([{ element: "w", use: "wall", value: 1, state: "Up", cause: "used" }]);
      const c = walker();
      c.use.receive({ id: "w", use: "wall", value: 1, seq: 1 }, { ...pose, z: 9 });
      expect(c.events).toEqual([]);
      c.use.receive({ id: "w", use: "wall", value: 1, seq: 1 }, pose);
      c.tick(1);
      expect(c.events).toMatchObject([{ element: "w", value: 1, cause: "peer" }]);
      // Someone who joins now is told once, and finds it up.
      const late = walker();
      late.use.join(a.use.states());
      late.tick(0.05);
      expect(late.use.states()).toEqual([{ id: "w", use: "wall", value: 1 }]);
      expect(late.opened).toHaveBeenCalledTimes(1);
      expect(late.events).toEqual([]);
      c.use.dispose();
      late.use.dispose();
    } finally {
      a.use.dispose();
      b.use.dispose();
    }
    expect(disposed).toHaveBeenCalledTimes(4);
  });
});

it("puts the walker's hand on what the mover says, and tells it how long until it goes", () => {
  const leads: number[] = [];
  const frame = new THREE.Object3D();
  const grip = { kind: "bar", at: new THREE.Vector3(0, 1, -1), out: new THREE.Vector3(0, 0, 1), along: new THREE.Vector3(1, 0, 0), radius: 0.02 } as const;
  const barred: WalkMover = { ...hoist, start: () => ({ step(_fraction, _values, lead) { leads.push(lead); }, hold: (_eye, seconds) => ({ grip, frame, seconds }), dispose: disposed }) };
  withPackSet(PackSet.create([ARCHITECTURE_PACK, outside({ delaySeconds: 0.2 }, barred)]), () => {
    const a = walker();
    const take = jest.spyOn(a.use.hands, "take");
    try {
      a.tick(0.1);
      press();
      expect(take).toHaveBeenCalledWith(expect.objectContaining({ grip, frame }), expect.anything());
      expect(take.mock.calls[0]?.[0].seconds).toBeGreaterThan(0.4);
      a.tick(1);
      // It is drawn through its wait too, so something can turn before the rest moves.
      expect(leads[0]).toBeCloseTo(0.25);
      expect(leads).toContain(1);
      expect([...leads].sort((x, y) => x - y)).toEqual(leads);
    } finally {
      a.use.dispose();
    }
  });
});

it.each<[string, Partial<Usable>, WalkMover, RegExp]>([
  ["a mover nobody has", { mover: "hoist.gone" }, hoist, /nothing here draws "hoist\.gone"/],
  ["a description it can't read", { how: { riseMm: "tall" } }, hoist, /needs riseMm/],
  ["a mover that throws while it is checked", {}, { ...hoist, problem() { throw new Error("boom"); } }, /failed/],
  ["a mover that throws as it starts", {}, { ...hoist, start() { throw new Error("boom"); } }, /drawing it failed/],
  ["a mover that throws in a frame", {}, { ...hoist, start: () => ({ step() { throw new Error("boom"); }, dispose: disposed }) }, /drawing it failed/],
])("leaves it standing and says so: %s", (_why, patch, mover, message) => {
  withPackSet(PackSet.create([ARCHITECTURE_PACK, outside({ ...patch, how: patch.how ?? { riseMm: 3000, case: _why } }, mover)]), () => {
    const a = walker();
    try {
      a.tick(0.1);
      press();
      expect(() => a.tick(0.5)).not.toThrow();
      expect(a.hints.join("\n")).toMatch(message);
      expect(a.hints.join("\n")).toMatch(/W-1 can't move here/);
      const before = a.events.length;
      press();
      a.tick(0.5);
      expect(a.events).toHaveLength(before);
    } finally {
      a.use.dispose();
    }
  });
});

it("refuses a mover written for version 1 of the point, says which versions, and leaves the thing standing", () => {
  const v1 = { ...WALK_MOVER_POINT, version: 1 };
  const other = definePack({ id: "lifts", name: "Lifts (test)", version: "1.0.0", kernel: `^${PACK_CONTRACT_VERSION}` }, [contribute(WALK_MOVER_POINT, [{ ...hoist, id: "lifts.up" }])]);
  expect(() => PackSet.create([outside({}, hoist, v1), other])).toThrow(/different versions of How things move in a walk \(v1, v2\)/);
  withPackSet(PackSet.create([ARCHITECTURE_PACK, outside({ how: { riseMm: 3000, case: "v1" } }, hoist, v1)]), () => {
    const a = walker();
    try {
      a.tick(0.1);
      expect(a.hints.at(-1)).toMatch(/W-1 can't move here: .*v1; this release reads v2/);
      press();
      expect(a.opened).not.toHaveBeenCalled();
    } finally {
      a.use.dispose();
    }
  });
});

it("clamps a level someone else sends to this thing's own limits, and ignores a value that isn't one", () => {
  const readout: WalkMover = { id: "hoist.lift", label: "Dial", readout: () => ({ show() {}, aim: () => 1, press: (_delta, seconds) => ({ grip: { kind: "press", at: new THREE.Vector3(), out: new THREE.Vector3(0, 0, 1), along: new THREE.Vector3(1, 0, 0), radius: 0.01 }, frame: new THREE.Object3D(), seconds }), hide() {}, dispose() {} }) };
  withPackSet(PackSet.create([ARCHITECTURE_PACK, outside({ states: undefined, how: undefined, level: { param: "set", min: 60, max: 85, step: 1, start: 72 } }, readout)]), () => {
    const a = walker();
    try {
      a.use.receive({ id: "w", use: "wall", value: 32, seq: 1 }, pose);
      a.use.receive({ id: "w", use: "wall", value: Number.NaN, seq: 2 }, pose);
      a.use.receive({ id: "w", use: "other", value: 80, seq: 3 }, pose);
      expect(a.events.map((e) => e.value)).toEqual([60]);
    } finally {
      a.use.dispose();
    }
  });
});

/** The parts of the real viewer a walk's targets come from, with nothing drawn on a screen. */
function viewerOf(state: ModelState) {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(60, 1.6, 0.01, 100);
  camera.position.y = 1.4;
  camera.updateMatrixWorld();
  const hints: string[] = [];
  const use = new WalkUse(scene, camera, document.createElement("canvas"), () => true, (hint) => hints.push(hint));
  const el = state.elements[asElementId("w")];
  if (!el) throw new Error("no wall");
  const noop = () => undefined;
  const viewer = Object.assign(Object.create(ModelViewer3D.prototype) as { refreshWalkTargets(): void; usablesNow(): UsableIndex }, {
    pace: { changed: noop }, lastAuthored: { accepted: state, view: state }, usables: new UsableIndex(), walkUse: use, scene, walkDoorColliders: new THREE.Group(),
    solidsById: new Map([["w", elementSolids(el, DEFAULT_ELEVATIONS, state)]]), nativeEntriesByElement: new Map([["w", [{ object: new THREE.Object3D() }]]]), instanceSlotsByElement: new Map(),
    walkEffects: new WalkEffects({ changed: noop, linked: noop, near: () => [], nameOf: String }), walkPlay: { connect: noop, linksChanged: noop },
    hidePartForPreview: () => [noop], material: () => new THREE.MeshBasicMaterial(), invalidateShadows: noop,
    gameWalk: { colliderBuild: () => 0, setDoorMovers: noop, invalidateColliders: noop },
  });
  viewer.refreshWalkTargets();
  return { viewer, use, hints, tick: (seconds: number) => { for (let left = seconds; left > 0; left -= 0.05) use.step(0.05); } };
}

it("uses the add-ons of the model being walked, and no others", () => {
  bindModelPacks("movers", PackSet.create([ARCHITECTURE_PACK, outside()]));
  try {
    const here = viewerOf(model);
    here.tick(0.1);
    expect(here.hints.at(-1)).toBe("Raise · Wall");
    press();
    here.tick(1);
    expect(heights.at(-1)).toBeCloseTo(3);
    here.use.dispose();
    heights.length = 0;

    const elsewhere = viewerOf({ ...model, modelId: "movers-without" });
    elsewhere.tick(0.1);
    press();
    elsewhere.tick(1);
    expect([elsewhere.hints, heights]).toEqual([[], []]);
    elsewhere.use.dispose();

    // Switched off for this model, with nothing in it edited.
    expect(here.viewer.usablesNow().usesOf("w")).toHaveLength(1);
    bindModelPacks("movers", PackSet.create([ARCHITECTURE_PACK]));
    expect(here.viewer.usablesNow().usesOf("w")).toEqual([]);
  } finally {
    unbindModelPacks("movers");
  }
});
