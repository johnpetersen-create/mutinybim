/** @mutinybim-bare-kernel Local first-person markers. */
import * as THREE from "three";
import { NOTICE_M, WalkMarkers, WalkNear, type WalkUsable } from "../src/walk-near";

const thing = (id: string, x: number, z: number, y = 1.4): WalkUsable => ({ id, point: new THREE.Vector3(x, y, z), standoff: 0.25, visible: () => true });
const eye = new THREE.Vector3(0.5, 1.65, -0.5);

test("finds exactly what is close, across cells and on the walker's own floor", () => {
  const all = Array.from({ length: 4000 }, (_, i) => thing(`t${i}`, ((i * 37) % 200) - 100, ((i * 91) % 170) - 85, (i % 3) * 4));
  const near = new WalkNear(all);
  const brute = all.filter((t) => t.point.distanceTo(eye) <= NOTICE_M).map((t) => t.id).sort();
  expect(brute.length).toBeGreaterThan(0);
  expect(near.within(eye, NOTICE_M).map((t) => t.id).sort()).toEqual(brute);
});

test("looks only at what is nearby, however much the model holds", () => {
  const read = (count: number) => {
    let reads = 0;
    const items = Array.from({ length: count }, (_, i) => {
      const point = new THREE.Vector3((i % 100) * 3, 1.4, Math.floor(i / 100) * 3);
      const from = point.distanceToSquared.bind(point);
      point.distanceToSquared = (v) => { reads++; return from(v); };
      return { ...thing(`t${i}`, 0, 0), point };
    });
    new WalkNear(items).within(new THREE.Vector3(30, 1.65, 30), NOTICE_M);
    return reads;
  };
  expect(read(100_000)).toBe(read(5_000));
});

test("dots come up as the walker gets close, and the one in reach gets a ring instead", () => {
  const scene = new THREE.Scene();
  const marks = new WalkMarkers(scene);
  const [dots, ring] = marks.root.children;
  if (!(dots instanceof THREE.Points) || !(ring instanceof THREE.Sprite)) throw new Error("Expected the dots and the ring");
  const alpha = (i: number) => dots.geometry.getAttribute("color").getW(i);
  const items = [thing("far", 0.5, -6.2), thing("near", 0.5, -2.5)];
  marks.notice(items, eye);
  marks.step(eye, undefined);
  expect(dots.geometry.drawRange.count).toBe(2);
  expect(alpha(0)).toBeLessThan(alpha(1));
  expect(ring.visible).toBe(false);
  // Each stands off its middle toward the walker, so a door's own leaf can't hide it.
  expect(dots.geometry.getAttribute("position").getZ(1)).toBeCloseTo(-2.5 + 0.25, 1);
  marks.step(eye, "near");
  expect(dots.geometry.drawRange.count).toBe(1);
  expect(ring.visible).toBe(true);
  marks.notice([], eye);
  marks.step(eye, "near");
  expect(ring.visible || dots.visible).toBe(false);
  marks.dispose();
  expect(scene.children).toHaveLength(0);
});

test("asks for a drawing only while a marker moves, fades, comes or goes", () => {
  const marks = new WalkMarkers(new THREE.Scene());
  marks.notice([thing("far", 0.5, -5.2), thing("near", 0.5, -2.5)], eye);
  const step = (at = eye, ready?: string) => marks.step(at, ready);
  expect([step(), step()]).toEqual([true, false]);
  const closer = eye.clone().setZ(-0.8);
  expect([step(closer), step(closer)]).toEqual([true, false]);
  expect([step(closer, "near"), step(closer, "near")]).toEqual([true, false]);
  marks.notice([], eye);
  expect([step(closer, "near"), step(closer, "near")]).toEqual([true, false]);
});

test("finds a rotated opening past its center cell and places one marker at the reachable end", () => {
  const door = { ...thing("wide", 0, 4.1), span: { along: new THREE.Vector3(0, 0, 1), half: 1.8288 } };
  const near = new WalkNear([door]);
  const at = new THREE.Vector3(.8, 1.65, 2.5);
  expect(near.within(at, 1)).toEqual([door]);
  expect(near.within(new THREE.Vector3(.8, 1.65, 1), 1)).toEqual([]);
  expect(near.within(at, NOTICE_M)).toEqual([door]);
  const marks = new WalkMarkers(new THREE.Scene());
  marks.notice([door], at);
  marks.step(at, door.id);
  expect(marks.root.children[1]?.position.z).toBeCloseTo(2.5);
  expect(door.point.z).toBe(4.1);
  marks.dispose();
});
