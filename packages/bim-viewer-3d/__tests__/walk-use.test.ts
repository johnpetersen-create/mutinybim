/** @mutinybim-bare-kernel First-person input, visibility and local state. */
import * as THREE from "three";
import { asElementId, PartPlay, type Usable } from "@permitzip/bim-kernel";
import { findWalkTarget, WalkUse, type WalkTarget } from "../src/walk-use";
import { WalkThermostat } from "../src/walk-thermostat";
import { WalkDoor } from "../src/walk-door";
import type { WalkPrompt } from "../src/walk-play";
import { madeHands } from "./made-hands";

const camera = new THREE.PerspectiveCamera(60, 1.6, .01, 100);
camera.position.y = 1.6;
camera.updateMatrixWorld();
const fixture: WalkTarget = {
  id: asElementId("door"), kind: "door", mark: "D", standoff: .25, visible: () => true,
  point: new THREE.Vector3(0, 1.3, -1.4),
};

it("narrows use to visible fixtures in front, within reach and on the same floor", () => {
  const blocked = jest.fn(() => false);
  expect(findWalkTarget([fixture], camera, blocked)).toBeUndefined();
  expect(blocked).toHaveBeenCalledTimes(1);
  expect(findWalkTarget([fixture], camera, () => true)).toBe(fixture);
  const off = [[0, 1.3, 1], [0, 1.3, -3], [0, 4, -1], [2, 1, -1]];
  const other = off.map(([x, y, z]) => ({ ...fixture, point: new THREE.Vector3(x, y, z) }));
  expect(findWalkTarget([...other, { ...fixture, visible: () => false }], camera, () => true)).toBeUndefined();
});

it("takes a wide door from anywhere in front of it, and leaves parts to their own interactions", () => {
  const side = { ...fixture, point: new THREE.Vector3(1.4, 1.5, -1.5) };
  expect(findWalkTarget([side], camera, () => true)).toBeUndefined();
  expect(findWalkTarget([{ ...side, span: { along: new THREE.Vector3(1, 0, 0), half: 1.8 } }], camera, () => true)).toBeDefined();
  expect(findWalkTarget([{ ...fixture, kind: "part" }], camera, () => true)).toBeUndefined();
});

const plainDoor = (scene: THREE.Scene) => {
  const door = new WalkDoor(scene, { operation: "ROLLINGUP", along: { x: 1, y: 0 }, sweeps: [] }, [], () => new THREE.MeshBasicMaterial());
  return { step: (fraction: number) => door.step(fraction) };
};

it("opens and closes with E, restores the original when leaving and never relays another walker's action", () => {
  const scene = new THREE.Scene();
  const use = new WalkUse(scene, camera, document.createElement("canvas"), () => true, jest.fn());
  const restore = jest.fn();
  const open = jest.fn(() => ({
    door: plainDoor(scene),
    restore,
  }));
  let drawn = 0;
  const tick = () => { for (let i = 0; i < 12; i++) drawn += Number(use.step(.1)); };
  const key = () => window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyE" }));
  try {
    use.setTargets([{ ...fixture, open }]);
    key();
    expect(use.pending).toMatchObject({ kind: "door", id: "door", value: 1 });
    tick();
    // The hand and the door ask for a drawing while they move, and stop asking once they rest.
    expect(drawn).toBeGreaterThan(5);
    drawn = 0;
    tick();
    expect(drawn).toBe(0);
    key();
    tick();
    expect(use.pending).toMatchObject({ value: 0, seq: 2 });
    expect(restore).toHaveBeenCalledTimes(1);
    use.pending = undefined;
    const pose = { x: 0, y: 0, z: 0, eyeHeight: 1.65, yaw: 0, pitch: 0 };
    const action = { id: "door", kind: "door", value: 1, seq: 12 } as const;
    use.receive(action, { ...pose, y: 4 });
    expect(open).toHaveBeenCalledTimes(1);
    use.receive(action, pose);
    expect(open).toHaveBeenCalledTimes(2);
    expect(use.pending).toBeUndefined();
  } finally { use.dispose(); }
  expect(restore).toHaveBeenCalledTimes(2);
  key();
  expect(open).toHaveBeenCalledTimes(2);
});

it("shows the use key clear of a reading, and asks for no more drawings to keep it there", () => {
  const scene = new THREE.Scene();
  const use = new WalkUse(scene, camera, document.createElement("canvas"), () => true, jest.fn());
  use.setTargets([{ ...fixture, kind: "thermostat", standoff: .05, point: new THREE.Vector3(0, 1.6, -1) }]);
  use.show(true);
  let drawn = 0;
  for (let i = 0; i < 40; i++) {
    const changed = use.step(.1);
    use.show(true);
    if (i >= 20) drawn += Number(changed);
  }
  const key = scene.getObjectByName("Walk markers")?.children[1];
  const face = scene.getObjectByName("Walk thermostat");
  if (!key?.visible || !face) throw new Error("Expected the key and the reading");
  scene.updateMatrixWorld(true);
  const panel = new THREE.Box3().setFromObject(face).max.y;
  // The cap is this tall wherever it stands: it doesn't shrink with distance.
  const half = key.scale.y / 2 * (camera.position.z - key.position.z);
  expect(key.position.y - half).toBeGreaterThan(panel);
  expect(drawn).toBe(0);
  use.dispose();
});

it("a thermostat key changes only the targeted display and ignores focused controls", () => {
  const show = jest.spyOn(WalkThermostat.prototype, "show").mockImplementation(() => true);
  const use = new WalkUse(new THREE.Scene(), camera, document.createElement("canvas"), () => true, jest.fn());
  const target = { ...fixture, kind: "thermostat" as const, point: new THREE.Vector3(0, 1.6, -1) };
  const input = document.body.appendChild(document.createElement("input"));
  try {
    use.setTargets([target]);
    input.dispatchEvent(new KeyboardEvent("keydown", { code: "Equal", bubbles: true }));
    expect(use.pending).toBeUndefined();
    window.dispatchEvent(new KeyboardEvent("keydown", { code: "Equal" }));
    expect(use.pending).toMatchObject({ kind: "thermostat", value: 73 });
    use.show(true);
    expect(show).toHaveBeenLastCalledWith(camera, target.point, "D", 73);
  } finally {
    use.dispose();
    show.mockRestore();
    input.remove();
  }
});

it("uses the part the walker faces before a door beside it, reaches for it, and passes a peer's use on", () => {
  const prompt = { partId: "panel", interactionId: "door", name: "Panel door", action: "Open", at: new THREE.Vector3(0, 1.5, -1) };
  let facing: typeof prompt | null = prompt;
  const parts = { facing: () => facing, use: jest.fn(() => facing && { prompt: facing, state: 1 }), receive: jest.fn(() => true) };
  const report = jest.fn();
  const open = jest.fn(() => null);
  const use = new WalkUse(new THREE.Scene(), camera, document.createElement("canvas"), () => true, report, parts);
  const take = jest.spyOn(use.hands, "take");
  const key = () => window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyE" }));
  try {
    use.setTargets([{ ...fixture, open }]);
    use.step(.1);
    use.show(true);
    expect(use.hands.group.visible).toBe(true);
    use.show(true, true);
    expect(use.hands.group.visible).toBe(false);
    expect(report).toHaveBeenLastCalledWith("Open · Panel door", true);
    key();
    use.show(true, true);
    expect(use.hands.group.visible).toBe(true);
    expect(open).not.toHaveBeenCalled();
    expect(take).toHaveBeenCalledTimes(1);
    expect(take.mock.calls[0]?.[0]).toMatchObject({ grip: { kind: "press" }, frame: { position: prompt.at } });
    expect(use.pending).toEqual({ kind: "part", id: "panel", use: "door", value: 1, seq: 1 });
    facing = null;
    key();
    expect(open).toHaveBeenCalledTimes(1);
    use.receive({ kind: "part", id: "panel", use: "door", value: 0, seq: 4, reached: [{ id: "lamp", use: "lamp", value: 1 }] }, { x: 0, y: 0, z: 0, eyeHeight: 1.65, yaw: 0, pitch: 0 }, "avery");
    // Who used it goes along: a door someone holds doesn't stop for them.
    expect(parts.receive).toHaveBeenCalledWith("panel", "door", 0, new THREE.Vector3(0, 1.65, 0), [{ element: "lamp", use: "lamp", value: 1 }], "avery");
  } finally { use.dispose(); }
});

it("tells other walkers when a part is used, but not when someone gets on one, and a click while driving stays on", () => {
  const canvas = document.createElement("canvas");
  const at = new THREE.Vector3(0, 1.3, -1.4);
  let driving: string | null = null;
  const used = jest.fn(() => ({ prompt: { partId: "truck", interactionId: "seat", name: "Truck", action: "Drive", at }, state: 1, local: true } as const));
  const use = new WalkUse(new THREE.Scene(), camera, canvas, () => true, jest.fn(), { facing: () => null, use: used, receive: () => false, driving: () => driving });
  Object.defineProperty(document, "pointerLockElement", { value: canvas, configurable: true });
  const take = jest.spyOn(use.hands, "take");
  const click = () => canvas.dispatchEvent(new MouseEvent("mousedown", { button: 0, bubbles: true }));
  try {
    click();
    expect(used).toHaveBeenCalledTimes(1);
    expect(use.pending).toBeUndefined();
    expect(take).not.toHaveBeenCalled();
    driving = "Truck";
    click();
    expect(used).toHaveBeenCalledTimes(1);
  } finally {
    Reflect.deleteProperty(document, "pointerLockElement");
    use.dispose();
  }
});

it("marks a part to drive until someone drives it off", () => {
  const scene = new THREE.Scene();
  let gone = false;
  const parts = { facing: () => null, use: () => null, receive: () => false, moved: (id: string) => gone && id === "truck" };
  const use = new WalkUse(scene, camera, document.createElement("canvas"), () => true, jest.fn(), parts);
  const dots = () => scene.getObjectByName("Walk markers")?.children[0]?.visible;
  try {
    use.setTargets([{ ...fixture, id: asElementId("truck"), kind: "part" }]);
    use.step(.1);
    expect(dots()).toBe(true);
    gone = true;
    expect(use.step(.1)).toBe(true);
    expect(dots()).toBe(false);
  } finally { use.dispose(); }
});

it("leaves what it picks up to the hands that carry it, and keeps that to itself", () => {
  const at = new THREE.Vector3(0, 1.1, -1);
  const use = new WalkUse(new THREE.Scene(), camera, document.createElement("canvas"), () => true, jest.fn(), {
    facing: () => null, receive: () => false,
    use: () => ({ prompt: { partId: "plate", interactionId: "carry", name: "Plate", action: "Pick up", at }, state: 0, local: true }),
  });
  const take = jest.spyOn(use.hands, "take");
  try {
    window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyE" }));
    expect(take).not.toHaveBeenCalled();
    expect(use.pending).toBeUndefined();
  } finally { use.dispose(); }
});

const overhead = {
  ...fixture, point: new THREE.Vector3(4.1, 1.4, 0),
  span: { along: new THREE.Vector3(1, 0, 0), half: 1.8288 },
};

it.each([1, -1])("checks reach and the sight line at the aimed section of a 12 ft door from side %d", side => {
  const eye = camera.clone();
  eye.position.set(2.5, 1.65, side * 2.3);
  eye.lookAt(2.5, 1.65, 0);
  const clear = jest.fn(() => true);
  expect(findWalkTarget([overhead], eye, clear)).toBe(overhead);
  expect(clear).toHaveBeenCalledWith(overhead, expect.objectContaining({ x: expect.closeTo(2.5), y: 1.4, z: 0 }));
  // A wall covers the left section while the middle is clear.
  expect(findWalkTarget([overhead], eye, (_, at) => at.x >= 3)).toBeUndefined();
  eye.position.x = 2.2; // Outside the jamb, still looking straight ahead.
  expect(findWalkTarget([overhead], eye, clear)).toBeUndefined();
  eye.position.set(2.5, 1.65, side * 2.45);
  expect(findWalkTarget([overhead], eye, clear)).toBeUndefined();
  eye.position.set(2.5, 1.65, side * .35);
  eye.lookAt(2.5, 1.65, side);
  expect(findWalkTarget([overhead], eye, clear)).toBeUndefined();
});

it("accepts a peer near one edge and delays closing on a walker in the other half", () => {
  const scene = new THREE.Scene();
  const eye = camera.clone();
  eye.position.set(5.7, 1.65, .2);
  const use = new WalkUse(scene, eye, document.createElement("canvas"), () => true, jest.fn());
  const restore = jest.fn();
  const open = jest.fn(() => ({
    door: plainDoor(scene),
    restore,
  }));
  const tick = () => { for (let i = 0; i < 12; i++) use.step(.1); };
  const pose = { x: 2.35, y: 0, z: 2.35, eyeHeight: 1.65, yaw: 0, pitch: 0 };
  const action = { id: "door", kind: "door", value: 1, seq: 1 } as const;
  try {
    use.setTargets([{ ...overhead, open }]);
    use.receive(action, { ...pose, z: 3 });
    use.receive(action, { ...pose, x: -1 });
    use.receive(action, { ...pose, y: 4 });
    expect(open).not.toHaveBeenCalled();
    use.receive(action, pose);
    expect(open).toHaveBeenCalledTimes(1);
    tick();
    use.receive({ ...action, value: 0, seq: 2 }, pose);
    tick();
    expect(restore).not.toHaveBeenCalled();
    eye.position.z = 1;
    tick();
    expect(restore).toHaveBeenCalledTimes(1);
    expect(use.pending).toBeUndefined();
  } finally { use.dispose(); }
});

it("keeps a door and a thermostat a game has locked shut under the hand, and says why when the key is pressed", () => {
  const show = jest.spyOn(WalkThermostat.prototype, "show").mockImplementation(() => false);
  let shut = true;
  const tried: string[] = [];
  const parts = { facing: () => null, use: () => null, receive: () => false, locked: (id: string, useId: string, now: boolean) => { if (now && shut) tried.push(`${id} ${useId}`); return shut; } };
  const report = jest.fn();
  const use = new WalkUse(new THREE.Scene(), camera, document.createElement("canvas"), () => true, report, parts);
  const key = (code: string) => window.dispatchEvent(new KeyboardEvent("keydown", { code }));
  try {
    use.setTargets([{ ...fixture, open: jest.fn(() => null) }]);
    use.step(.1);
    // The key still does something here: it says why.
    expect(report).toHaveBeenLastCalledWith("Locked · D", true);
    key("KeyE");
    use.setTargets([{ ...fixture, kind: "thermostat", point: new THREE.Vector3(0, 1.6, -1) }]);
    key("Equal");
    expect(tried).toEqual(["door door", "door thermostat"]);
    expect(use.pending).toBeUndefined();
    shut = false;
    key("Equal");
    expect(use.pending).toMatchObject({ value: 73 });
  } finally {
    use.dispose();
    show.mockRestore();
  }
});

it("tells the others the state a door went to, when an earlier one has the same values", () => {
  const door: Usable = { id: "door", name: "Door", trigger: "use", seconds: 0, aim: { missMm: 800 }, states: [{ name: "Closed", values: { open: 0 } }, { name: "Open", values: { open: 1 } }, { name: "Closed again", values: { open: 0 } }] };
  const play = new PartPlay((id) => (id === "door" ? { uses: [door], values: {} } : null), () => ["door"]);
  const use = new WalkUse(new THREE.Scene(), camera, document.createElement("canvas"), () => true, jest.fn(), { play, facing: () => null, use: () => null, receive: () => false });
  try {
    use.setTargets([{ ...fixture, use: door }]);
    const said = [1, 2].map(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyE" }));
      for (let i = 0; i < 12; i++) use.step(.1);
      return use.pending?.value;
    });
    expect(said).toEqual([1, 2]);
  } finally { use.dispose(); }
});

it("shuts a door again when a game starts over, and the same key opens it afterwards", () => {
  const door: Usable = { id: "door", name: "Door", trigger: "use", seconds: 0, aim: { missMm: 800 }, states: [{ name: "Closed", values: { open: 0 } }, { name: "Open", values: { open: 1 } }] };
  const fresh = () => new PartPlay((id) => (id === "door" ? { uses: [door], values: {} } : null), () => ["door"]);
  let play = fresh();
  const scene = new THREE.Scene();
  const use = new WalkUse(scene, camera, document.createElement("canvas"), () => true, jest.fn(), { get play() { return play; }, facing: () => null, use: () => null, receive: () => false });
  const restore = jest.fn();
  const open = jest.fn(() => ({ door: plainDoor(scene), restore }));
  const key = () => { window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyE" })); for (const id of play.step(1).moved) use.move(id, play.valuesOf(id)); for (let i = 0; i < 12; i++) use.step(.1); };
  try {
    use.setTargets([{ ...fixture, use: door, open }]);
    key();
    expect([play.stateOf("door", "door"), restore.mock.calls.length]).toEqual(["Open", 0]);
    play = fresh();
    use.startOver();
    expect([use.states(), restore.mock.calls.length]).toEqual([[], 1]);
    key();
    expect([play.stateOf("door", "door"), open.mock.calls.length]).toEqual(["Open", 2]);
  } finally { use.dispose(); }
});

it("reports changed machine controls and identity even when the prompt words stay the same, and clears them on leave", () => {
  const at = new THREE.Vector3(0, 1.5, -1);
  const driving = { partId: "truck", name: "Truck", travels: true, controls: [{ name: "Forks", keys: ["R", "F"] as const }], stopped: null };
  let facing: WalkPrompt | null = { partId: "truck", interactionId: "drive", name: "Truck", action: "Get off", at, driving };
  const report = jest.fn();
  const use = new WalkUse(new THREE.Scene(), camera, document.createElement("canvas"), () => true, report, { facing: () => facing, use: () => null, receive: () => false });
  try {
    use.step(.1);
    expect(report).toHaveBeenLastCalledWith("Get off · Truck", true, driving);
    const next = { ...driving, partId: "other-truck", travels: false };
    facing = { ...facing, partId: next.partId, driving: next };
    use.step(.1);
    expect(report).toHaveBeenLastCalledWith("Get off · Truck", true, next);
    const calls = report.mock.calls.length;
    use.step(.1);
    expect(report).toHaveBeenCalledTimes(calls);
    facing = null;
    use.step(.1);
    expect(report).toHaveBeenLastCalledWith("", false);
  } finally { use.dispose(); }
});

it("passes a settled return through a Walk greeting without starting its hold again", () => {
  const button: Usable = { id: "button", name: "Button", trigger: "use", seconds: 0, returnAfterSeconds: 1,
    states: [{ name: "Up", values: { down: 0 } }, { name: "Down", values: { down: 1 } }] };
  const walker = () => {
    const play = new PartPlay(() => ({ uses: [button], values: {} }), () => ["panel"]);
    const use = new WalkUse(new THREE.Scene(), camera, document.createElement("canvas"), () => true, jest.fn(),
      { play, facing: () => null, use: () => null, receive: () => false, ordered: () => true });
    return { play, use };
  };
  const host = walker(), late = walker();
  try {
    host.play.orderedUse({ element: "panel", use: "button", value: 1, order: { at: 1200, origin: "first", seq: 1 }, lead: .16 }, "used");
    host.play.step(2);
    host.play.step(.1);
    const history = host.use.history();
    expect(history).toMatchObject([{ elapsedMs: 2100 }]);
    late.use.joinHistory(history);
    expect(late.play.stateOf("panel", "button")).toBe("Up");
  } finally {
    host.use.dispose();
    late.use.dispose();
  }
});

it("restores the ordinary use prompt without another key press when history becomes ready", () => {
  const door: Usable = {id:"door",name:"Door",trigger:"use",states:[{name:"Closed",values:{open:0}},{name:"Open",values:{open:1}}]};
  const play = new PartPlay(id => id === "door" ? {uses:[door],values:{}} : null, () => ["door"]);
  const prompt = {partId:"door",interactionId:"door",name:"Panel door",action:"Open",at:new THREE.Vector3(0,1.5,-1)};
  const use = jest.fn(() => ({prompt,state:1}));
  const report = jest.fn();
  let ready = false;
  const controller = new WalkUse(new THREE.Scene(), camera, document.createElement("canvas"), () => true, report,
    {play,facing:()=>prompt,use,receive:()=>false,ordered:()=>true,historyReady:()=>ready});
  const press = () => window.dispatchEvent(new KeyboardEvent("keydown",{code:"KeyE"}));
  try {
    controller.step(.1);
    expect(report).toHaveBeenLastCalledWith("Waiting for shared controls",false);
    press();
    expect(use).not.toHaveBeenCalled();
    ready = true;
    controller.step(.1);
    expect(report).toHaveBeenLastCalledWith("Open · Panel door",true);
    press();
    expect(use).toHaveBeenCalledTimes(1);
  } finally { controller.dispose(); }
});

it("says when E is offered for something, so flight leaves it the key", () => {
  const offers: boolean[] = [];
  const use = new WalkUse(new THREE.Scene(), camera, document.createElement("canvas"), () => true, (_, usable) => offers.push(usable));
  try {
    expect(use.offersUse()).toBe(false);
    use.setTargets([fixture]);
    use.step(.1);
    expect(use.offersUse()).toBe(true);
    use.setTargets([]);
    use.step(.1);
    expect(use.offersUse()).toBe(false);
    expect(offers).toEqual([true, false]);
  } finally { use.dispose(); }
});

it("names a repeated action once and keeps the target and custom Walk hints when distinct", () => {
  const report = jest.fn();
  let prompt: WalkPrompt = {
    partId: "control", interactionId: "start", action: "Wash hands for 20 seconds",
    name: "Wash hands for 20 seconds", at: new THREE.Vector3(0, 1, -1),
  };
  const controller = new WalkUse(new THREE.Scene(), camera, document.createElement("canvas"), () => true, report, {
    play: new PartPlay(() => null, () => []), facing: () => prompt, use: () => null, receive: () => false,
  });
  try {
    controller.step(.1);
    expect(report).toHaveBeenLastCalledWith("Wash hands for 20 seconds", true);
    prompt = { ...prompt, name: "A", action: "Grab" };
    controller.step(.1);
    expect(report).toHaveBeenLastCalledWith("Grab · A", true);
    prompt = { ...prompt, name: "Ball", action: "Pass", text: "Pass · Ball · 1°" };
    controller.step(.1);
    expect(report).toHaveBeenLastCalledWith("Pass · Ball · 1°", true);
    prompt = { ...prompt, name: "Gate", action: "Locked", text: undefined, idle: true };
    controller.step(.1);
    expect(report).toHaveBeenLastCalledWith("Locked · Gate", false);
  } finally { controller.dispose(); }
});

it("keeps doors, thermostats, parts and prompts working identically when first-person hands are hidden", () => {
  madeHands();
  const scene = new THREE.Scene();
  const report = jest.fn();
  const restore = jest.fn();
  const open = jest.fn(() => ({ door: plainDoor(scene), restore }));
  const use = new WalkUse(scene, camera, document.createElement("canvas"), () => true, report);
  const [mesh] = use.hands.group.children;
  const key = (code: string) => window.dispatchEvent(new KeyboardEvent("keydown", { code }));
  try {
    use.setTargets([{ ...fixture, open }]);
    use.step(.1);
    use.show(true);
    expect(use.hands.group.visible).toBe(true);
    expect(mesh?.visible).toBe(true);
    expect(report).toHaveBeenLastCalledWith("Open door", true);

    use.hands.setShown(false);
    use.show(true);
    expect(use.hands.group.visible).toBe(false);
    expect(mesh?.visible).toBe(false);

    // Open and close the door while hands are hidden: hand group & mesh stay hidden even while reaching.
    key("KeyE");
    expect(use.hands.busy()).toBe(true);
    use.show(true);
    expect(use.hands.group.visible).toBe(false);
    expect(mesh?.visible).toBe(false);
    use.show(true, true);
    expect(use.hands.group.visible).toBe(false);
    expect(use.pending).toMatchObject({ kind: "door", id: "door", value: 1 });
    for (let i = 0; i < 12; i++) use.step(.1);
    expect(open).toHaveBeenCalledTimes(1);

    key("KeyE");
    for (let i = 0; i < 12; i++) use.step(.1);
    expect(use.pending).toMatchObject({ kind: "door", id: "door", value: 0, seq: 2 });
    expect(restore).toHaveBeenCalledTimes(1);

    // Thermostat adjustments still work while hands are hidden.
    const show = jest.spyOn(WalkThermostat.prototype, "show").mockImplementation(() => true);
    try {
      use.setTargets([{ ...fixture, kind: "thermostat", point: new THREE.Vector3(0, 1.6, -1) }]);
      key("Equal");
      expect(use.pending).toMatchObject({ kind: "thermostat", value: 73 });
      use.show(true);
      expect(show).toHaveBeenLastCalledWith(camera, expect.any(THREE.Vector3), "D", 73);
      expect(use.hands.group.visible).toBe(false);
    } finally {
      show.mockRestore();
    }

    // Re-enabling hands restores hand visibility cleanly.
    use.hands.setShown(true);
    use.show(true);
    expect(use.hands.group.visible).toBe(true);
    expect(mesh?.visible).toBe(true);
  } finally { use.dispose(); }
});
