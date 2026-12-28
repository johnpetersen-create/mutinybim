/** @jest-environment node */
import * as THREE from "three";
import { WalkRedraw } from "../src/walk-redraw";

function walk() {
  const scene = new THREE.Scene(), people = new THREE.Group();
  scene.add(people);
  const body = new THREE.Mesh(new THREE.BoxGeometry(1, 2, 1));
  body.position.z = -5;
  people.add(body);
  const camera = new THREE.PerspectiveCamera(90, 2, .1, 100);
  const redraw = new WalkRedraw();
  const box = new THREE.Vector4(0, 0, 1000, 500);
  const frames: (THREE.Vector4 | null)[] = [];
  let clipped = false;
  const renderer = {
    getSize: (out: THREE.Vector2) => out.set(1000, 500),
    getPixelRatio: () => .7,
    getScissor: (out: THREE.Vector4) => out.copy(box),
    setScissor(x: THREE.Vector4 | number, y = 0, w = 0, h = 0) {
      if (typeof x === "number") box.set(x, y, w, h);
      else box.copy(x);
    },
    setScissorTest(on: boolean) { clipped = on; },
    render() { frames.push(clipped ? box.clone() : null); },
  };
  const draw = (onlyPeople = true) => redraw.render(renderer, scene, camera, people, onlyPeople);
  return { people, body, camera, frames, draw, renderer, box, clipped: () => clipped };
}

it("paints both positions including the old one on departure and restores the full canvas", () => {
  const { people, body, frames, draw, box, clipped } = walk();
  body.position.x = -2;
  draw();
  expect(frames).toEqual([null]);
  body.position.x = 2;
  draw();
  const rect = frames[1]!;
  // The near corners project to 500 ± 250 * 2.5 / 4.5 and 250 ± 250 / 4.5.
  expect(rect.x).toBeLessThan(361);
  expect(rect.x + rect.z).toBeGreaterThan(639);
  expect(rect.y).toBeLessThan(194);
  expect(rect.y + rect.w).toBeGreaterThan(306);
  expect(rect.z * rect.w).toBeLessThan(50000);
  expect(clipped()).toBe(false);
  expect(box.toArray()).toEqual([0, 0, 1000, 500]);
  people.remove(body);
  draw();
  expect(frames[2]!.x).toBeGreaterThan(500);
  draw();
  expect(frames).toHaveLength(3);
});

it("includes a billboard facing the viewer and a second guest crossing the near plane", () => {
  const { people, body, frames, draw } = walk();
  draw();
  const tag = new THREE.Sprite();
  tag.position.set(0, 1.5, 0);
  tag.scale.set(6, .5, 1);
  body.rotation.y = Math.PI / 2;
  body.add(tag);
  draw();
  expect(frames[1]!.x).toBeLessThan(350);
  expect(frames[1]!.y + frames[1]!.w).toBeGreaterThan(337);
  const close = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1));
  close.position.z = -.2;
  people.add(close);
  draw();
  expect(frames[2]!.toArray()).toEqual([0, 0, 1000, 500]);
});

it("uses a full frame for camera, lens and background changes, then resumes clipping", () => {
  const { camera, frames, draw } = walk();
  draw();
  camera.position.x += 1e-7;
  draw();
  camera.zoom = 2;
  camera.updateProjectionMatrix();
  draw();
  draw(false);
  draw();
  expect(frames.slice(0, 4)).toEqual([null, null, null, null]);
  expect(frames[4]!.z).toBeLessThan(200);
});

it("restores the renderer after a failed draw and rebuilds the picture next time", () => {
  const { draw, renderer, clipped, frames } = walk();
  draw();
  jest.spyOn(renderer, "render").mockImplementationOnce(() => { throw new Error("lost"); });
  expect(() => draw()).toThrow("lost");
  expect(clipped()).toBe(false);
  draw();
  expect(frames).toEqual([null, null]);
});
