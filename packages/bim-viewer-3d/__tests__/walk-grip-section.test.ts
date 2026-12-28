/** @mutinybim-bare-kernel A hand closed on something whose section isn't round. */
import * as THREE from "three";
import { fingerFrames, graspFor, thumbFrames } from "../src/walk-grip";
import { FINGERS, THUMB } from "../src/walk-hand-shape";

/** How far the bones of each digit are off a flat bar with these half measures: each bone's least, and the fingertip. */
function gaps(along: number, deep: number) {
  const { closed, centre } = graspFor("bar", along, deep);
  const frames = [new THREE.Matrix4(), new THREE.Matrix4(), new THREE.Matrix4()] as const, p = new THREE.Vector3();
  const off = () => { const dy = Math.abs(p.y - centre.y) - along, dz = Math.abs(p.z - centre.z) - deep; return Math.hypot(Math.max(dy, 0), Math.max(dz, 0)) + Math.min(Math.max(dy, dz), 0); };
  const bones = (lengths: readonly number[], radii: readonly number[]) => frames.map((frame, b) => Math.min(...Array.from({ length: 11 }, (_, k) => {
    p.set(0, ((lengths[b] ?? 0) * k) / 10, 0).applyMatrix4(frame);
    return off() - THREE.MathUtils.lerp(radii[b] ?? 0, radii[b + 1] ?? 0, k / 10);
  })));
  const fingers = FINGERS.map((finger, i) => { fingerFrames(finger, closed, 4 * i, frames); return bones(finger.bones, finger.radii); });
  thumbFrames(closed, frames);
  return { fingers, thumb: bones(THUMB.bones, THUMB.radii) };
}

it.each([
  ["a ladder's rail, 30 by 75 mm, on its edge", 15, 37.5],
  ["a handle, 30 mm square", 15, 15.01],
  ["a flat rung, 40 by 20 mm", 20, 10],
])("lays every finger on %s, its end too, and nothing in it", (_, along, deep) => {
  const { fingers, thumb } = gaps(along / 1000, deep / 1000);
  for (const [first, , end] of fingers) {
    expect(first).toBeLessThan(0.002);
    expect(end).toBeLessThan(0.002);
  }
  for (const gap of [...fingers.flat(), ...thumb]) expect(gap).toBeGreaterThan(-0.002);
});

it("gets every finger over the far edge of a rail as broad as a palm, 75 by 30 mm", () => {
  const { fingers, thumb } = gaps(0.0375, 0.015);
  for (const [first, , end] of fingers) {
    expect(first).toBeLessThan(0.002);
    expect(end).toBeLessThan(0.002);
  }
  for (const gap of fingers.flat()) expect(gap).toBeGreaterThan(-0.002);
  // The root of the thumb is soft, and gives a little on its near edge.
  for (const gap of thumb) expect(gap).toBeGreaterThan(-0.004);
});

it("holds a round bar the same whether or not its depth is said", () => {
  expect(graspFor("bar", 0.011, 0.011)).toBe(graspFor("bar", 0.011));
});
