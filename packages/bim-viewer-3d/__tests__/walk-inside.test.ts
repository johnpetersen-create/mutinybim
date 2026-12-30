// SPDX-License-Identifier: Apache-2.0
/**
 * The hand-held viewer: a hole cut in what is drawn while the key is held, and
 * the very same drawing back when it is let go.
 */
import * as THREE from "three";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import type { ModelState } from "@permitzip/bim-kernel";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { WalkInside, type InsideLook, type InsideSpot, type InsideView, type WalkInsideHost } from "../src/walk-inside";
import { CutSource, cutLines, linesOf, windowFace, windowSide, WINDOW_SIDES, type WindowHole } from "../src/window-cut";

installFirstPartyAddOns();

const hole = (over: Partial<WindowHole> = {}): WindowHole => ({
  at: new THREE.Vector3(0, 1.5, 0), axis: new THREE.Vector3(0, 0, -1), u: new THREE.Vector3(1, 0, 0), v: new THREE.Vector3(0, 1, 0), radius: 0.3, depth: 0.05, ...over,
});
/** The drawn area whose middle passes a test (m²). */
function areaOf(geometry: THREE.BufferGeometry, counts: (at: THREE.Vector3) => boolean): number {
  const p = geometry.getAttribute("position");
  let area = 0;
  for (let i = 0; i < p.count; i += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => new THREE.Vector3().fromBufferAttribute(p, i + k)) as [THREE.Vector3, THREE.Vector3, THREE.Vector3];
    if (counts(a.clone().add(b).add(c).divideScalar(3))) area += new THREE.Triangle(a, b, c).getArea();
  }
  return area;
}
const polygon = (r: number) => (WINDOW_SIDES / 2) * r * r * Math.sin((2 * Math.PI) / WINDOW_SIDES);
/** 4 m x 3 m x 0.2 m, its near face at z = 0. */
const box = () => new THREE.Mesh(new THREE.BoxGeometry(4, 3, 0.2).translate(0, 1.5, -0.1), new THREE.MeshStandardMaterial());

describe("a round hole", () => {
  const near = (at: THREE.Vector3) => Math.abs(at.z) < 1e-6, far = (at: THREE.Vector3) => Math.abs(at.z + 0.2) < 1e-6;
  const source = () => new CutSource({ geometry: box().geometry, place: new THREE.Matrix4() });

  it("takes exactly its own area out of the face, and leaves the one past its depth whole", () => {
    const cut = source().cut([hole()]);
    expect(areaOf(cut, near)).toBeCloseTo(12 - polygon(0.3), 5);
    expect(areaOf(cut, far)).toBeCloseTo(12, 5);
    expect(areaOf(source().cut([hole({ depth: 0.5 })]), far)).toBeCloseTo(12 - polygon(0.3), 5);
  });

  it("cuts two that overlap once, and one past the edge only where there is something", () => {
    const both = areaOf(source().cut([hole(), hole({ at: new THREE.Vector3(0.3, 1.5, 0) })]), near);
    expect(both).toBeLessThan(12 - polygon(0.3));
    expect(both).toBeGreaterThan(12 - 2 * polygon(0.3));
    // Its middle is on the edge of the face, so half of it is off the wall.
    expect(areaOf(source().cut([hole({ at: new THREE.Vector3(2, 1.5, 0) })]), near)).toBeCloseTo(12 - polygon(0.3) / 2, 5);
  });

  it("keeps the texture running straight across the cut", () => {
    const cut = source().cut([hole()]);
    const p = cut.getAttribute("position"), uv = cut.getAttribute("uv");
    for (let i = 0; i < p.count; i++) if (Math.abs(p.getZ(i)) < 1e-6 && uv.getX(i) > 0 && uv.getX(i) < 1) expect(uv.getX(i)).toBeCloseTo((p.getX(i) + 2) / 4, 4);
  });

  it("cuts only the triangles it was given, and lines where they are in it", () => {
    const { geometry } = box();
    expect(new CutSource({ geometry, place: new THREE.Matrix4(), triangles: [{ first: 0, count: 2 }] }).cut([]).getAttribute("position").count).toBe(6);
    const line = new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute([-1, 1.5, 0, 1, 1.5, 0, -1, 0, 0, 1, 0, 0], 3));
    const left = cutLines(linesOf(line, new THREE.Matrix4()), [hole()]).getAttribute("position");
    let long = 0;
    for (let i = 0; i < left.count; i += 2) long += new THREE.Vector3().fromBufferAttribute(left, i).distanceTo(new THREE.Vector3().fromBufferAttribute(left, i + 1));
    expect(long).toBeCloseTo(4 - 2 * 0.3 * Math.cos(Math.PI / WINDOW_SIDES), 1);
  });

  it("lays a layer's finish at the size a wall has it, down the side and on the face", () => {
    // `ensureBoxUVs`: one tile is 1.5 m.
    const face = windowFace(hole(), 0, 0.3, 0.04), side = windowSide(hole(), 0.3, 0, 0.12);
    for (const geometry of [face, side]) {
      const p = geometry.getAttribute("position"), uv = geometry.getAttribute("uv");
      for (let i = 0; i < p.count; i += 3) {
        const [a, b] = [i, i + 1].map((k) => [new THREE.Vector3().fromBufferAttribute(p, k), new THREE.Vector2(uv.getX(k), uv.getY(k))] as const) as [readonly [THREE.Vector3, THREE.Vector2], readonly [THREE.Vector3, THREE.Vector2]];
        expect(a[1].distanceTo(b[1]) * 1.5).toBeCloseTo(a[0].distanceTo(b[0]), 3);
      }
    }
  });

  it("closes with a face that looks back out of it", () => {
    const n = windowFace(hole(), 0, 0.3, 0.04).getAttribute("normal");
    expect([n.getX(0), n.getY(0), n.getZ(0)]).toEqual([expect.closeTo(0), expect.closeTo(0), expect.closeTo(1)]);
  });
});

/** One bare 4 m wall along x with its near face at y = 0, and what a viewer would do for it. */
function look() {
  const m = twoLevels("walk-inside");
  m.ok({ type: "create_element", elementId: "w", kind: "wall", levelId: "L1", size: { thicknessMm: 200, heightMm: 3000 }, placement: { kind: "line", start: { x: -2000, y: 100 }, end: { x: 2000, y: 100 } } });
  const model: ModelState = m.head;
  const drawn = box();
  const scene = new THREE.Scene().add(drawn);
  const done = { asked: 0, opened: 0, restored: 0, standing: [] as string[], built: true, waits: [] as (readonly InsideLook[])[] };
  const spot: { now: InsideSpot | null } = { now: { at: new THREE.Vector3(0, 1.5, 0), way: new THREE.Vector3(0, 0, -1) } };
  const layer = new THREE.MeshStandardMaterial();
  const host: WalkInsideHost = {
    scene, aim: () => spot.now, near: () => ({ drawn: ["w"], unseen: [] }), material: () => layer,
    looks: () => [{ material: drawn.material, lines: false }],
    ready: (looks) => { done.waits.push(looks); return done.built; },
    inModel: (ask) => { done.asked++; return ask(model); },
    open: () => {
      done.opened++;
      drawn.visible = false;
      return { shapes: [{ source: new CutSource({ geometry: drawn.geometry, place: drawn.matrixWorld }), material: drawn.material }], lines: [], restore: () => { done.restored++; drawn.visible = true; } };
    },
    stand: (id) => { done.standing.push(id); return () => { done.standing.splice(done.standing.indexOf(id), 1); }; },
  };
  const inside = new WalkInside(host);
  inside.start();
  const eye = new THREE.Vector3(0, 1.5, 2);
  const key = (type: "keydown" | "keyup") => window.dispatchEvent(new KeyboardEvent(type, { code: "Digit3" }));
  return { inside, drawn, done, spot, key, step: () => inside.step(eye) };
}

it("does nothing with the key up, opens while it is held, and gives everything back", () => {
  const { inside, drawn, done, key, step, spot } = look();
  const heard: (InsideView | null)[] = [];
  inside.onChange((view) => heard.push(view));
  for (let i = 0; i < 100; i++) expect(step()).toBe(false);
  expect(done).toMatchObject({ asked: 0, opened: 0 });
  expect(inside.said()).toBeUndefined();

  key("keydown");
  step();
  expect(step()).toBe(true);
  expect([drawn.visible, done.standing]).toEqual([false, ["w"]]);
  expect(inside.said()).toMatchObject({ x: 0, y: 1.5, z: 0, dz: -1 });
  expect(heard.at(-1)).toMatchObject({ by: null, window: { opened: [{ elementId: "w" }], radiusMm: 600 } });
  // Held still, it is worked out once.
  for (let i = 0; i < 100; i++) expect(step()).toBe(false);
  const { asked } = done;
  for (let i = 0; i < 10; i++) step();
  expect(done).toMatchObject({ asked, opened: 1 });
  // Moved along, the same wall stays out of the drawing and only the hole is cut again.
  spot.now = { at: new THREE.Vector3(0.5, 1.5, 0), way: new THREE.Vector3(0, 0, -1) };
  step();
  expect(done).toMatchObject({ asked: asked + 1, opened: 1, restored: 0 });

  key("keyup");
  expect(step()).toBe(true);
  expect([drawn.visible, done.standing, done.restored]).toEqual([true, [], 1]);
  expect(inside.group.children).toHaveLength(0);
  expect(heard.at(-1)).toBeNull();
  expect(step()).toBe(false);
  inside.dispose();
});

it("closes when it looks past everything, when the page loses the keyboard and when the walk ends", () => {
  const { inside, drawn, key, step, spot } = look();
  const shut = () => expect([drawn.visible, inside.view()]).toEqual([true, null]);
  key("keydown");
  step();
  const at = spot.now;
  spot.now = null;
  step();
  shut();
  spot.now = at;
  step();
  expect(drawn.visible).toBe(false);
  window.dispatchEvent(new Event("blur"));
  step();
  shut();
  key("keydown");
  step();
  expect(drawn.visible).toBe(false);
  inside.stop();
  shut();
});

it("cuts where someone else looks, says whose it is, and shuts it when they do", () => {
  const { inside, drawn, step } = look();
  const aim = { x: 0.5, y: 1.2, z: 0, dx: 0, dy: 0, dz: -1 };
  const avery = { name: "Avery", color: new THREE.Color("#ff8800") };
  inside.hear("a", avery, aim);
  step();
  expect(step()).toBe(true);
  expect(drawn.visible).toBe(false);
  expect(inside.view()).toMatchObject({ by: "Avery", window: { radiusMm: 600 } });
  // Theirs, not something this walker holds up.
  expect(inside.said()).toBeUndefined();
  inside.hear("a", avery, null);
  step();
  expect(drawn.visible).toBe(true);
  // Too far off to see.
  inside.hear("a", avery, { ...aim, x: 40 });
  step();
  expect(inside.view()).toBeNull();
  inside.dispose();
});

it("opens again in the new drawing when the building changes under it", () => {
  const { inside, drawn, done, key, step } = look();
  key("keydown");
  step();
  step();
  // A new drawing starts whole.
  drawn.visible = true;
  inside.redrawn();
  expect([drawn.visible, done.opened, done.standing]).toEqual([false, 2, ["w"]]);
  key("keyup");
  step();
  expect([drawn.visible, done.standing]).toEqual([true, []]);
  inside.dispose();
});

it("leaves the picture as it is until what a window needs can be drawn, then opens, and never waits for the same again", () => {
  const { inside, drawn, done, key, step, spot } = look();
  done.built = false;
  key("keydown");
  for (let i = 0; i < 20; i++) expect(step()).toBe(false);
  expect(done).toMatchObject({ opened: 0, standing: [] });
  expect([drawn.visible, inside.view(), inside.said(), inside.group.children.length]).toEqual([true, null, undefined, 0]);
  // The ring, the wall and what the model has no look for: each once, however long it takes.
  expect(done.waits.at(-1)?.map(({ material }) => material)).toContain(drawn.material);
  expect(new Set(done.waits.map((looks) => looks.length)).size).toBe(1);

  done.built = true;
  expect(step()).toBe(true);
  expect(drawn.visible).toBe(false);
  const { length } = done.waits;
  spot.now = { at: new THREE.Vector3(0.5, 1.5, 0), way: new THREE.Vector3(0, 0, -1) };
  expect(step()).toBe(true);
  key("keyup");
  step();
  key("keydown");
  expect(step()).toBe(true);
  expect(done.waits).toHaveLength(length);
  inside.dispose();
});
