/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import type { SkinFileInfo, SkinFileMove } from "@permitzip/bim-kernel";
import * as THREE from "three";
import { figureOf, type Figure } from "../src/skin-rig";

/** A spine, two arms, and fingers on each: more bones than a part has joints. */
const bones: SkinFileInfo["bones"] = [
  { name: "Armature", parent: -1, at: [0, 0, 0] }, { name: "rig:Hips", parent: 0, at: [0, 0, 1000] }, { name: "Chest", parent: 1, at: [20, 0, 1400] },
  ...[1, -1].flatMap((s, i) => [
    { name: `Arm.${"LR"[i]}`, parent: 2, at: [0, 200 * s, 1450] as [number, number, number] },
    { name: `Hand.${"LR"[i]}`, parent: 3 + i * 32, at: [0, 700 * s, 1450] as [number, number, number] },
    ...Array.from({ length: 30 }, (_, f) => ({ name: `Finger.${"LR"[i]}.${f}`, parent: 4 + i * 32, at: [f, 800 * s, 1450] as [number, number, number] })),
  ]),
];
const POSES = 16;
const wave = (p: number, most: number, late = 0) => most * Math.sin((2 * Math.PI * p) / POSES + late);
const move = (turn: (bone: number, p: number) => readonly number[]): SkinFileMove => ({
  name: "Walk", seconds: 1, travelMm: 1200, center: 1, shift: Array.from({ length: POSES }, (_, p) => [wave(p, 5), wave(p, 30), wave(p, 20, 1)]).flat(),
  turns: bones.map((_, bone) => ({ bone, by: Array.from({ length: POSES }, (_, p) => turn(bone, p)).flat() })),
});
const info = { bones, bounds: { min: [-300, -900, 0], max: [300, 900, 1800] } } satisfies Pick<SkinFileInfo, "bones" | "bounds">;

const about = (spot: readonly number[], turn: THREE.Matrix4) => new THREE.Matrix4().makeTranslation(spot[0] ?? 0, spot[1] ?? 0, spot[2] ?? 0).multiply(turn).multiply(new THREE.Matrix4().makeTranslation(-(spot[0] ?? 0), -(spot[1] ?? 0), -(spot[2] ?? 0)));
/** Where the file has each bone at a position. */
function fileHas({ turns, shift }: SkinFileMove, p: number): THREE.Matrix4[] {
  const out: THREE.Matrix4[] = [];
  bones.forEach((bone, i) => {
    const by = new THREE.Vector3(...((turns[i]?.by.slice(p * 3, p * 3 + 3) ?? [0, 0, 0]) as [number, number, number]));
    const own = about(bone.at, new THREE.Matrix4().makeRotationAxis(by.clone().normalize(), (by.length() * Math.PI) / 180));
    if (i === 1) own.premultiply(new THREE.Matrix4().makeTranslation(shift[p * 3] ?? 0, shift[p * 3 + 1] ?? 0, shift[p * 3 + 2] ?? 0));
    out.push((out[bone.parent] ?? new THREE.Matrix4()).clone().multiply(own));
  });
  return out;
}
/** Where the part's joints have each body at the same one. */
function partHas({ joints, poses }: Figure, p: number): Map<string, THREE.Matrix4> {
  const out = new Map([["ground", new THREE.Matrix4()]]);
  for (const { id, from, kind, at, along, param } of joints) {
    const axis = new THREE.Vector3(Number(along === "x"), Number(along === "y"), Number(along === "z"));
    const v = poses[0]?.[p]?.[param] ?? 0;
    const own = kind === "prismatic" ? new THREE.Matrix4().makeTranslation(axis.multiplyScalar(v)) : about(at, new THREE.Matrix4().makeRotationAxis(axis, (v * Math.PI) / 180));
    out.set(id, (out.get(from) ?? new THREE.Matrix4()).clone().multiply(own));
  }
  return out;
}

it("puts every body where the file has its bone, whichever way it turns", () => {
  // The fingers and the hand stay as they are beside the arm; the arms swing past a right angle.
  const walk = move((bone, p) => (bone === 1 ? [wave(p, 6), wave(p, 8, 1), wave(p, 15, 2)] : bone === 2 ? [0, wave(p, 10), wave(p, 20)] : bone === 3 ? [-70, wave(p, 100), wave(p, 20, 1)] : bone === 35 ? [70, wave(p, 100, 3), wave(p, 20, 1)] : [0, 0, 0]));
  const figure = figureOf(info, [walk]);
  expect(figure.bodies).toEqual({ "rig:Hips": "hips", Chest: "chest", "Arm.L": "arm_l", "Arm.R": "arm_r" });
  for (let p = 0; p < POSES; p++) {
    const [file, part] = [fileHas(walk, p), partHas(figure, p)];
    for (const [i, tip] of [[1, 2], [2, 3], [3, 4], [35, 36]] as const) {
      const spot = new THREE.Vector3(...(bones[tip]?.at ?? [0, 0, 0]));
      const [want, got] = [file[i], part.get(figure.bodies[bones[i]?.name ?? ""] ?? "")].map((m) => spot.clone().applyMatrix4(m ?? new THREE.Matrix4()));
      expect(want?.distanceTo(got ?? new THREE.Vector3(NaN))).toBeLessThan(4);
    }
  }
  // Nothing spins round on its way from one position to the next.
  for (const { param } of figure.joints) for (let p = 1; p < POSES; p++) expect(Math.abs((figure.poses[0]?.[p]?.[param] ?? 0) - (figure.poses[0]?.[p - 1]?.[param] ?? 0))).toBeLessThan(120);
});

it("keeps the bones that move the most of it when there are more than a part holds", () => {
  const figure = figureOf(info, [move((bone, p) => [wave(p, 8), wave(p, 9, 1), wave(p, 9, bone)])], ["Finger.R.29"]);
  expect(figure.joints.length).toBeLessThanOrEqual(70);
  expect(Object.keys(figure.bodies)).toEqual(expect.arrayContaining(["rig:Hips", "Chest", "Arm.L", "Arm.R", "Hand.L", "Hand.R", "Finger.R.29"]));
  expect(new Set(figure.joints.map((j) => j.param)).size).toBe(figure.joints.length);
});

it("leaves out the turns nobody would see before it leaves out a finger", () => {
  // Sixty fingers bend a lot one way and hardly at all the other two.
  const figure = figureOf(info, [move((bone, p) => (bones[bone]?.name.startsWith("Finger") ? [wave(p, 1.5, 1), wave(p, 30), wave(p, 1.5)] : [0, 0, 0]))]);
  expect(figure.joints.length).toBeLessThanOrEqual(70);
  expect(Object.keys(figure.bodies).filter((name) => name.startsWith("Finger"))).toHaveLength(60);
});
