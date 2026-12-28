/**
 * What the wiring in a model turns on and off in a walk: a plain library
 * switch and panel work with the use key like anything else, the lights
 * follow, and leaving puts everything back.
 */
import * as THREE from "three";
import { asElementId, bindWalkGame, PartPlay, readWalkStateKey, STILL_MOVER, UsableIndex, walkGameSchema, WalkGamePlay, WalkRound, type PartTypeDefinition, type UseEvent } from "@permitzip/bim-kernel";
import { ELECTRICAL_PACK } from "@permitzip/bim-pack-electrical";
import { PackSet, withPackSet } from "@permitzip/bim-kernel/packs";
import { presenceSchema, WALK_ROUND_QUIET_MS } from "@permitzip/bim-sync";
import { WalkLeases } from "../../bim-sync/src/walk-leases";
import { Building, loadType } from "../../bim-kernel/__tests__/fixtures/electrical-building";
import { SceneLightingController, type SceneLightEmitter } from "../src/scene-lighting";
import { WalkEffects } from "../src/walk-effects";
import { FLICKER_GROUPS } from "../src/walk-light";
import { WalkLighting } from "../src/walk-lighting";
import { WalkUse, walkTargets, type WalkTarget } from "../src/walk-use";
import type { Solid } from "../src/native-geometry";

const PACKS = PackSet.create([ELECTRICAL_PACK]);
const wallSwitch: PartTypeDefinition = { ...loadType("Switch", "electrical_device", 1), familyName: "Switch, single pole" };
const pose = { x: 0, y: 0, z: 0, eyeHeight: 1.65, yaw: 0, pitch: 0 };

function office() {
  const b = new Building();
  b.place("lp1", "panel480", { panel_name: "LP-1" }, "LP-1");
  b.ok({ type: "place_part", partId: "s1", typeId: "type-s", partType: wallSwitch, levelId: "lvl-1", position: { x: 1000, y: 0 }, mark: "S-1", values: { voltage: 277, "electrical.switch_leg": "a" } });
  for (const id of ["lt1", "lt2"]) b.place(id, "light", { voltage: 277, load_va: 40, "electrical.switch_leg": "a" }, id, { x: 3000, y: 0 });
  b.ok({ type: "create_service_link", linkId: "c1", sourceId: "lp1", positions: [1], members: [{ elementId: "s1" }, { elementId: "lt1" }], description: "Office lights" });
  b.ok({ type: "create_service_link", linkId: "c2", sourceId: "lp1", positions: [3], members: [{ elementId: "lt2" }] });
  const uses = new UsableIndex();
  const changed = jest.fn();
  const markOf = (id: string) => { const el = b.head.elements[asElementId(id)]; return el?.kind === "part" ? el.mark ?? "" : ""; };
  const events: UseEvent[] = [];
  const near = jest.fn((): string[] => []);
  const effects: WalkEffects = new WalkEffects({ changed, linked: (ids) => play.linked(ids), near, nameOf: markOf });
  const play = new PartPlay((id) => (uses.usesOf(id).length > 0 ? { uses: uses.usesOf(id), values: {} } : null), () => uses.ids(), (e) => events.push(e));
  const inPacks = (work: () => void) => withPackSet(PACKS, () => { uses.read(b.head.elements); work(); });
  const enter = () => inPacks(() => play.connect(effects.start(b.head.elements, uses)));
  /** Read links: `answers` of them, or all. */
  const step = (answers = Infinity) => { let left = answers; inPacks(() => effects.step(() => --left > 0)); };
  const change = () => inPacks(() => effects.follow(b.head.elements, uses));
  return { b, uses, effects, changed, play, events, near, markOf, enter, step, change, start: () => { enter(); step(); }, follow: () => { change(); step(); } };
}

/** A walker standing in front of one thing drawn as a box. */
function facing(at: ReturnType<typeof office>, id: string) {
  const solid = { center: [0, 1.5, -1], size: [0.4, 0.3, 0.1] } as unknown as Solid;
  const targets: WalkTarget[] = walkTargets([id], { usesOf: (e) => at.uses.usesOf(e), markOf: at.markOf, solids: () => [solid], shown: () => true, open: () => null });
  const camera = new THREE.PerspectiveCamera(60, 1.6, 0.01, 100);
  camera.position.y = 1.6;
  camera.updateMatrixWorld();
  const report = jest.fn();
  const use = new WalkUse(new THREE.Scene(), camera, document.createElement("canvas"), () => true, report, { play: at.play, facing: () => null, use: () => null, receive: () => false, links: at.effects });
  use.setTargets(targets);
  use.step(0.1);
  const key = (code: string) => { window.dispatchEvent(new KeyboardEvent("keydown", { code })); use.step(0.5); at.play.step(0.5); };
  return { use, targets, key, said: () => report.mock.lastCall?.[0] as unknown };
}

describe("what a walker can throw", () => {
  it("works a library switch, says what E does, and tells others and games in the same words as anything else", () => {
    const at = office();
    at.start();
    const { use, targets, key, said } = facing(at, "s1");
    try {
      expect(targets).toMatchObject([{ kind: STILL_MOVER, mark: "S-1" }]);
      expect(said()).toBe("Turn off · Switch a · S-1");
      key("KeyE");
      expect(said()).toBe("Turn on · Switch a · S-1");
      // The other light has the same letter on another circuit, which is another leg.
      expect([at.effects.light("lt1"), at.effects.light("lt2")]).toEqual(["off", "on"]);
      expect([...at.changed.mock.calls[0][0]]).toEqual(["lt1"]);
      expect(use.pending).toMatchObject({ id: "s1", use: "way:main", value: 1 });
      expect(at.events).toEqual([{ element: "s1", use: "way:main", value: 1, state: "Off", cause: "used" }]);
      expect(use.states()).toEqual([{ id: "s1", use: "way:main", value: 1 }]);
    } finally { use.dispose(); }
  });

  it("is aimed at where it is drawn, when its shape stands away from the point it is placed by", () => {
    const at = office();
    at.start();
    const drawn = { shape: "mesh", center: [4, 0, -2], size: [0.1, 0.2, 0.1], yaw: Math.PI / 2, mesh: { positions: new Float32Array([0.2, 1, 0, 0.3, 1, 0, 0.3, 1.2, 0.1]), indices: new Uint32Array([0, 1, 2]) } } as unknown as Solid;
    const [target] = walkTargets(["s1"], { usesOf: (e) => at.uses.usesOf(e), markOf: at.markOf, solids: () => [drawn], shown: () => true, open: () => null });
    expect(target?.point.toArray().map((v) => Math.round(v * 100) / 100)).toEqual([4.05, 1.1, -2.25]);
  });

  it("picks a circuit on a panel, and tells a light without power from one switched off", () => {
    const at = office();
    at.start();
    const { use, key, said } = facing(at, "lp1");
    try {
      expect(said()).toBe("Turn off · Circuit 1, Office lights · LP-1 · − / + to choose");
      key("Equal");
      expect(said()).toBe("Turn off · Circuit 3 · LP-1 · − / + to choose");
      key("Minus");
      key("KeyE");
      expect([at.effects.light("lt1"), at.effects.light("lt2")]).toEqual(["lost", "on"]);
      // Someone else in the walk closes it again, once they are near enough to reach it.
      const peer = { id: "lp1", use: "way:1", value: 0, seq: 1 };
      use.receive(peer, { ...pose, z: 9 });
      expect(at.effects.light("lt1")).toBe("lost");
      use.receive(peer, pose);
      expect(at.effects.light("lt1")).toBe("on");
      use.receive({ ...peer, use: "way:9", value: 1 }, pose);
      expect(at.effects.light("lt1")).toBe("on");
    } finally { use.dispose(); }
  });

  it("keeps a circuit that is moved as somebody left it, at its new breaker", () => {
    const at = office();
    at.start();
    const lit = () => ["lt1", "lt2"].map((id) => at.effects.light(id));
    at.play.use("lp1", "way:1");
    at.b.ok({ type: "edit_service_link", linkId: "c1", positions: [5] });
    at.follow();
    expect([lit(), at.uses.usesOf("lp1").map((use) => use.id)]).toEqual([["lost", "on"], ["way:3", "way:5"]]);
    expect(at.play.states()).toEqual([{ element: "lp1", use: "way:5", value: 1 }]);
    // The other one comes to breaker 1, which was off for the first. Nobody has thrown it for this one.
    at.b.ok({ type: "edit_service_link", linkId: "c2", positions: [1] });
    at.follow();
    expect(lit()).toEqual(["lost", "on"]);
    at.play.use("lp1", "way:5");
    expect(lit()).toEqual(["on", "on"]);
  });

  it("leaves everything as it is drawn until its links are read, and reads what the walker is near first", () => {
    const at = office();
    for (let i = 0; i < 40; i++) at.b.place(`far${i}`, "light", { voltage: 277, load_va: 40 }, `far${i}`, { x: 9000, y: 0 });
    for (let i = 0; i < 20; i++) at.b.ok({ type: "create_service_link", linkId: `cf${i}`, sourceId: "lp1", positions: [5 + i], members: [{ elementId: `far${i * 2}` }, { elementId: `far${i * 2 + 1}` }] });
    at.near.mockReturnValue(["s1"]);
    at.enter();
    expect([at.uses.usesOf("s1"), at.effects.light("lt1"), at.effects.reading]).toEqual([[], "on", true]);
    for (let i = 0; i < 1000 && at.uses.usesOf("s1").length === 0; i++) at.step(1);
    expect([at.effects.reading, at.uses.usesOf("lp1")]).toEqual([true, []]);
    // The switch works its light already, and still does once the rest is read.
    at.play.use("s1", "way:main");
    expect(at.effects.light("lt1")).toBe("off");
    at.step();
    expect([at.effects.reading, at.effects.light("lt1"), at.uses.usesOf("lp1").length]).toEqual([false, "off", 22]);
  });

  it("keeps a greeting through link discovery without overwriting a more recent local throw", () => {
    const at = office();
    at.enter();
    const { use } = facing(at, "lp1");
    try {
      expect(at.uses.usesOf("lp1")).toHaveLength(0);
      use.join([{ id: "lp1", use: "way:1", value: 1 }, { id: "lp1", use: "way:3", value: 1 }]);
      use.step(0.1);
      at.step();
      expect(at.play.use("lp1", "way:3", 0)).toBe(true);
      use.relink(["lp1"], []);
      expect([at.effects.light("lt1"), at.effects.light("lt2")]).toEqual(["lost", "on"]);
    } finally { use.dispose(); }
  });

  it("drops a pending breaker greeting when the walk starts over", () => {
    const at = office();
    at.enter();
    const { use } = facing(at, "lp1");
    try {
      use.join([{ id: "lp1", use: "way:1", value: 1 }]);
      use.startOver();
      at.step();
      use.relink(["lp1"], []);
      expect(at.effects.light("lt1")).toBe("on");
    } finally { use.dispose(); }
  });

  it("stands breakers where the people already there left them", () => {
    const at = office();
    at.start();
    const { use, said } = facing(at, "lp1");
    try {
      use.join([{ id: "lp1", use: "way:1", value: 1 }]);
      expect(at.effects.light("lt1")).toBe("lost");
      use.step(0.1);
      expect(said()).toContain("Turn on · Circuit 1");
    } finally { use.dispose(); }
  });

  it("reads nothing until a walk starts, keeps what was thrown through an edit, and forgets it when the walk ends", () => {
    const at = office();
    at.follow();
    expect([at.uses.usesOf("lp1"), at.effects.light("lt1"), at.effects.stop()]).toEqual([[], "on", false]);
    at.start();
    at.play.use("lp1", "way:1");
    at.b.place("lt3", "light", { voltage: 277, load_va: 40 }, "lt3", { x: 5000, y: 0 });
    at.b.ok({ type: "create_service_link", linkId: "c3", sourceId: "lp1", positions: [5], members: [{ elementId: "lt3" }] });
    at.follow();
    at.play.modelChanged();
    expect(at.uses.usesOf("lp1")).toHaveLength(3);
    expect([at.effects.light("lt1"), at.play.states()]).toEqual(["lost", [{ element: "lp1", use: "way:1", value: 1 }]]);
    expect(at.effects.stop()).toBe(true);
    expect(at.effects.light("lt1")).toBe("on");
  });
});

describe("a breaker in a round two people play", () => {
  const KEY = "part:panel:way:1";
  const game = walkGameSchema.parse({
    version: 1, title: "Lights out", roles: [{ id: "player", name: "Player", start: "start", many: 2 }],
    bindings: { levels: { floor: "lvl-1" }, parts: { panel: "lp1" }, places: { start: { level: "floor", x: 0, y: 0 } } },
    rules: [{ id: "out", when: [{ kind: "timer", seconds: 1 }], do: [{ kind: "set", part: "panel", interaction: "way:1", state: "Off" }] }],
  });

  /** People in one walk, each on a page of their own, over what the hub reads and who it lets run the round. */
  function walk() {
    const leases = new WalkLeases(WALK_ROUND_QUIET_MS);
    const line: (() => void)[] = [];
    const pages: { readonly name: string; readonly at: ReturnType<typeof office>; readonly round: WalkRound }[] = [];
    const said: string[] = [];
    let now = 0;
    const enter = (name: string) => {
      const at = office();
      at.enter();
      const round = new WalkRound(game, {
        fresh: () => new WalkGamePlay(game, bindWalkGame(game, at.b.head.elements), { parts: at.play }),
        reset: () => undefined,
        ready: () => !at.effects.readingAt(["lp1"]),
        send: (text, runs) => line.push(() => {
          const heard = presenceSchema.parse({
            actor: { id: name, name, kind: "human" },
            activity: { kind: "idle", walk: { x: 0, y: 0, z: 0, yaw: 0, pitch: 0, eyeHeight: 1.65, round: { id: "game", said: text, ...(runs ? { runs } : {}) } } },
          });
          const news = heard.activity.kind === "idle" ? heard.activity.walk?.round : undefined;
          if (!news) throw new Error("the hub dropped it");
          if (!news.runs) leases.free(news.id, name, now);
          else if (!leases.hold(news.id, name, now)) return;
          said.push(news.said);
          for (const to of pages) if (to.name !== name) to.round.hear(name, news.said, news.runs === true, now);
        }),
      }, `page-${name}`, () => `round-${name}`);
      const page = { name, at, round };
      pages.push(page);
      return page;
    };
    const run = (seconds: number) => {
      for (const end = now + seconds * 1000; now < end;) {
        now += 50;
        for (const say of line.splice(0)) say();
        for (const { round } of pages) round.step(0.05, new Map(), now);
      }
    };
    const leave = (name: string) => {
      leases.leave(name);
      pages.splice(pages.findIndex((page) => page.name === name), 1);
      for (const { round } of pages) round.gone(name, now);
    };
    return { enter, run, leave, said, begin: (of: { readonly round: WalkRound }) => of.round.begin("player", now) };
  }
  const lights = ({ at }: { readonly at: ReturnType<typeof office> }) => ["lt1", "lt2", "lt3"].filter((id) => at.effects.light(id) !== "on");

  it("stands the same for someone who comes late and is still reading, after an edit to its circuit, and when they go on alone", () => {
    expect(readWalkStateKey(KEY)).toEqual({ kind: "part", name: "panel", more: "way:1" });
    const w = walk();
    const a = w.enter("a");
    w.begin(a);
    w.run(1);
    // It began nothing before it had read the panel.
    expect([a.round.now(), lights(a)]).toEqual([null, []]);
    a.at.step();
    w.run(2);
    expect(lights(a)).toEqual(["lt1"]);

    const b = w.enter("b");
    w.run(1);
    expect([b.round.round(), lights(b)]).toEqual([a.round.round(), []]);
    b.at.step();
    w.run(0.2);
    expect(lights(b)).toEqual(["lt1"]);
    expect(w.said.some((text) => text.includes(KEY))).toBe(true);

    const addLight = ({ at }: { readonly at: ReturnType<typeof office> }) => {
      at.b.place("lt3", "light", { voltage: 277, load_va: 40 }, "lt3", { x: 5000, y: 0 });
      at.b.ok({ type: "add_link_members", linkId: "c1", members: [{ elementId: "lt3" }] });
      at.change();
      at.play.modelChanged();
    };
    [a, b].forEach(addLight);
    w.run(0.5);
    for (const { at } of [a, b]) at.step();
    w.run(0.5);
    // A third person comes in after the edit.
    const c = w.enter("c");
    addLight(c);
    c.at.step();
    w.run(1);
    expect([a, b, c].map(lights)).toEqual([["lt1", "lt3"], ["lt1", "lt3"], ["lt1", "lt3"]]);

    w.leave("a");
    w.run(4);
    expect([b.round.running(), lights(b), b.round.now()?.save()[KEY]]).toEqual([true, ["lt1", "lt3"], "Off"]);
    // Whoever goes on can put it back for everyone.
    expect(b.at.play.send("lp1", "way:1", "On")).toBeNull();
    w.run(1);
    expect([lights(b), lights(c)]).toEqual([[], []]);
  });
});

describe("lights that follow", () => {
  const emitter = (id: string, x: number, more: Partial<SceneLightEmitter> = {}): SceneLightEmitter => ({
    id, elementId: id, positionMm: [x, 0, 2700], direction: [0, 0, -1], intensityCandela: 1200, lumens: 4000, colorHex: 0xffffff, beamAngleDeg: 100, rangeMm: 6000, apertureMm: [600, 1200],
    mountKind: "ceiling", penumbra: 0.5, emitterRole: "standard", activeInNormal: true, ...more,
  });

  it.each([false, true])("keeps a queued switch off screen through an emitter rebuild (steady %s)", (steady) => {
    const scene = new THREE.Scene();
    const root = new THREE.Group();
    const lights = new SceneLightingController({ toneMappingExposure: 1 } as unknown as THREE.WebGLRenderer, scene, new THREE.HemisphereLight(), new THREE.DirectionalLight(), new THREE.DirectionalLight(), root, null, new THREE.Color());
    const rebuild = () => lights.setEmitters([emitter("plain", 0)], true, "standard");
    const lit = () => {
      let shining = false;
      root.traverse((o) => { if (o instanceof THREE.SpotLight && o.intensity > 0) shining = true; });
      return shining;
    };
    let on = false;
    const walk = new WalkLighting(scene, {
      mood: () => ({ flicker: 0, flashlight: null }),
      relight: () => {},
      lamps: (levels) => lights.setLampLevels(levels),
      switched: (ids) => lights.setEmitterStates(() => on ? "on" : "off", ids, true, "standard"),
    });
    rebuild();
    expect(lit()).toBe(true);
    walk.setSteady(steady);
    walk.start();
    const ids = new Set(["plain"]);
    walk.switch(ids);
    walk.step(0.01);
    expect(lit()).toBe(false);
    on = true;
    walk.switch(ids);
    walk.step(steady ? 0.9 : 0.1);
    rebuild();
    expect(lit()).toBe(false);
    walk.step(0.11);
    expect(lit()).toBe(true);
    walk.dispose();
  });

  it("goes dark without changing how many lights there are, and a battery takes over when power is lost", () => {
    const root = new THREE.Group();
    const lights = new SceneLightingController({ toneMappingExposure: 1 } as unknown as THREE.WebGLRenderer, new THREE.Scene(), new THREE.HemisphereLight(), new THREE.DirectionalLight(), new THREE.DirectionalLight(), root, null, new THREE.Color());
    lights.setEmitters([emitter("plain", 0), emitter("battery", 5000, { activeInBlackout: true, blackoutScale: 0.3 })], true, "standard");
    const spots = () => {
      const out: THREE.SpotLight[] = [];
      root.traverse((o) => { if (o instanceof THREE.SpotLight) out.push(o); });
      return out;
    };
    const total = () => spots().reduce((sum, s) => sum + s.intensity, 0);
    const [count, full] = [spots().length, total()];
    expect(count).toBeGreaterThan(0);
    /** The faces of the lamps, and the material each is drawn with. */
    const faces = () => {
      const out: THREE.Material[] = [];
      root.traverse((o) => { if (o instanceof THREE.Mesh && !Array.isArray(o.material)) out.push(o.material as THREE.Material); });
      return out;
    };
    const glowing = () => faces().map((m) => m instanceof THREE.MeshBasicMaterial);
    expect(glowing()).toEqual([true, true]);
    const all = new Set(["plain", "battery"]);
    lights.setEmitterStates(() => "off", all, true, "standard");
    // Both faces are still there, in one dull material: the body behind one can glow by itself.
    expect([glowing(), new Set(faces()).size]).toEqual([[false, false], 1]);
    expect([spots().length, total()]).toEqual([count, 0]);
    // A flicker brings a lamp back to its own level, so one switched off must not count as a lamp.
    lights.setLampLevels(new Float32Array(FLICKER_GROUPS).fill(1));
    expect(total()).toBe(0);
    lights.setEmitterStates(() => "lost", all, true, "standard");
    expect(glowing()).toEqual([true, false]);
    expect(spots().length).toBe(count);
    expect(total()).toBeGreaterThan(0);
    expect(total()).toBeLessThan(full / 2);
    const drawn = root.children[0];
    expect(lights.setEmitterStates(() => "lost", new Set(["chair"]), true, "standard")).toBe(false);
    expect(root.children[0]).toBe(drawn);
    lights.setEmitterStates(null, null, true, "standard");
    expect(total()).toBeCloseTo(full);
  });

  it("covers what glows on a lamp that is off, and leaves one that shines on its battery alone", () => {
    const root = new THREE.Group();
    const piece = (material: THREE.Material) => new THREE.Mesh(new THREE.BoxGeometry(), material);
    const asked: string[] = [];
    const lights = new SceneLightingController({ toneMappingExposure: 1 } as unknown as THREE.WebGLRenderer, new THREE.Scene(), new THREE.HemisphereLight(), new THREE.DirectionalLight(), new THREE.DirectionalLight(), root, null, new THREE.Color(),
      (id, material) => { asked.push(id); return id === "bare" ? [] : [piece(material), piece(material)]; });
    lights.setEmitters([emitter("wall", 0), emitter("bare", 3000), emitter("battery", 6000, { activeInBlackout: true, blackoutScale: 0.3 })], true, "standard");
    const drawn = () => {
      const out = { faces: 0, pieces: 0 };
      root.traverse((o) => { if (o instanceof THREE.Mesh) out[o.geometry instanceof THREE.BoxGeometry ? "pieces" : "faces"]++; });
      return out;
    };
    // Nothing is asked while every lamp is on.
    expect([asked, drawn()]).toEqual([[], { faces: 3, pieces: 0 }]);
    lights.setEmitterStates(() => "lost", null, true, "standard");
    // The one with nothing to cover still gets a dull face.
    expect([asked, drawn()]).toEqual([["wall", "bare"], { faces: 2, pieces: 2 }]);
    lights.setEmitterStates(null, null, true, "standard");
    expect(drawn()).toEqual({ faces: 3, pieces: 0 });
  });
});
