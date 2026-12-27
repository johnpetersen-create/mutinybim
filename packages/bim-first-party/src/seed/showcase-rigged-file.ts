// SPDX-License-Identifier: Apache-2.0
import { writeSkinFile, type SkinFile } from "@permitzip/bim-kernel";

/**
 * A newt with a skeleton, as a file from another program would bring one: one
 * surface, a bone for each stretch of it, and a picture of its markings. It
 * is made here, so the Showcase has one with nobody's work in it but ours.
 */
type Point = readonly [x: number, y: number, z: number];
type Rig = Parameters<typeof writeSkinFile>[0];

/** Everything below is for a newt a metre and a half long; this makes it one to look in the eye. */
const SIZE = 1.6;
const AROUND = 24;

const clamp = (v: number, low = 0, high = 1) => Math.min(high, Math.max(low, v));
const ease = (t: number) => t * t * (3 - 2 * t);
/** Rows of numbers read between, by their first column, which only grows. */
function between(rows: readonly (readonly number[])[], at: number): number[] {
  const i = Math.max(1, rows.findIndex((r) => (r[0] ?? 0) >= at));
  const [a = [], b = []] = [rows[i - 1], rows[i]];
  const t = ease(clamp((at - (a[0] ?? 0)) / ((b[0] ?? 0) - (a[0] ?? 0) || 1)));
  return a.map((v, k) => v + ((b[k] ?? 0) - v) * t);
}

/** From the tail's tip to the nose: how far along, height of the middle, half the width, half the height. */
const BODY: readonly (readonly number[])[] = [
  [-900, 112, 0, 0], [-880, 113, 4, 10], [-820, 116, 8, 24], [-700, 124, 15, 38], [-560, 138, 24, 46], [-420, 158, 38, 50], [-300, 176, 56, 54], [-200, 190, 78, 62], [-100, 198, 97, 69], [0, 202, 106, 73],
  [120, 204, 104, 71], [230, 202, 90, 64], [310, 200, 74, 55], [360, 203, 78, 54], [420, 208, 96, 57], [480, 206, 94, 50], [520, 201, 78, 40], [550, 196, 48, 25], [562, 194, 0, 0],
];
const SPINE: readonly (readonly [bone: string, x: number])[] = [["Tail_4", -740], ["Tail_3", -590], ["Tail_2", -430], ["Tail_1", -270], ["Hips", -150], ["Spine_1", 20], ["Spine_2", 170], ["Head", 330]];
const LEGS = [
  { name: "Front", bones: [[225, 70, 185], [245, 185, 150], [285, 225, 34], [385, 248, 9]], hangs: "Spine_2" },
  { name: "Hind", bones: [[-150, 62, 180], [-120, 180, 150], [-135, 238, 34], [-40, 268, 9]], hangs: "Hips" },
] as const;

const BACK = [0x2f, 0x4d, 0x3c], BELLY = [0xe2, 0x7a, 0x2c], SPOT = [0xf0, 0xc9, 0x3d], RIDGE = [0x1d, 0x30, 0x27];
const [WIDE, TALL] = [96, 192];

/** Its markings, belly at the left and right edges and the back up the middle, nose at the top. */
function markings(): Uint8Array {
  const spots = Array.from({ length: 34 }, (_, i) => ({ u: 0.24 + 0.52 * ((i * 0.618) % 1), v: 0.08 + 0.9 * ((i + 0.5) / 34), r: 2.2 + ((i * 7) % 5) * 0.55 }));
  const rows = new Uint8Array(TALL * (1 + WIDE * 3));
  for (let y = 0; y < TALL; y++) for (let x = 0; x < WIDE; x++) {
    const [u, v] = [(x + 0.5) / WIDE, 1 - (y + 0.5) / TALL];
    const off = Math.abs(u - 0.5);
    const edge = 0.3 + 0.018 * Math.sin(v * 46) + 0.012 * Math.sin(v * 97);
    const spotted = spots.some((s) => Math.hypot((u - s.u) * WIDE, (v - s.v) * TALL) < s.r);
    const color = off > edge ? BELLY : spotted ? SPOT : off < 0.028 + 0.008 * Math.sin(v * 70) ? RIDGE : BACK;
    color.forEach((c, k) => { rows[y * (1 + WIDE * 3) + 1 + x * 3 + k] = c; });
  }
  return png(WIDE, TALL, rows);
}

/** A PNG of rows already led by their filter byte (0), packed as they are: the simplest file that is one. */
function png(width: number, height: number, rows: Uint8Array): Uint8Array {
  const table = Uint32Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c;
  });
  const big = (n: number) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
  const chunk = (name: string, data: ArrayLike<number>): number[] => {
    const body = [...Array.from(name, (c) => c.charCodeAt(0)), ...Array.from(data)];
    let crc = 0xffffffff;
    for (const b of body) crc = (table[(crc ^ b) & 255] ?? 0) ^ (crc >>> 8);
    return [...big(data.length), ...body, ...big((crc ^ 0xffffffff) >>> 0)];
  };
  let [a, b] = [1, 0];
  for (const v of rows) { a = (a + v) % 65521; b = (b + a) % 65521; }
  const size = rows.length;
  if (size > 65535) throw new Error("the picture is too big for one block");
  const packed = [0x78, 0x01, 1, size & 255, size >> 8, ~size & 255, (~size >> 8) & 255, ...rows, ...big(((b << 16) | a) >>> 0)];
  return Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, ...chunk("IHDR", [...big(width), ...big(height), 8, 2, 0, 0, 0]), ...chunk("IDAT", packed), ...chunk("IEND", [])]);
}

function newt(): Rig {
  const bones: { name: string; parent: number; at: Point }[] = [];
  const bone = (name: string, parent: string | null, [x, y, z]: Point) => bones.push({ name, parent: bones.findIndex((b) => b.name === parent), at: [x * SIZE, y * SIZE, z * SIZE] });
  const onSpine = (name: string): Point => {
    const x = SPINE.find(([n]) => n === name)?.[1] ?? 0;
    return [x, 0, between(BODY, x)[1] ?? 0];
  };
  bone("Hips", null, onSpine("Hips"));
  for (const [name, parent] of [["Spine_1", "Hips"], ["Spine_2", "Spine_1"], ["Head", "Spine_2"], ["Tail_1", "Hips"], ["Tail_2", "Tail_1"], ["Tail_3", "Tail_2"], ["Tail_4", "Tail_3"]] as const) bone(name, parent, onSpine(name));
  for (const leg of LEGS) for (const [k, s] of [["L", 1], ["R", -1]] as const) ["Upper", "Lower", "Foot"].forEach((part, i) => {
    const [x, y, z] = leg.bones[i] ?? [0, 0, 0];
    bone(`${leg.name}_${part}_${k}`, i === 0 ? leg.hangs : `${leg.name}_${["Upper", "Lower"][i - 1]}_${k}`, [x, y * s, z]);
  });

  const positions: number[] = [], uvs: number[] = [], boneIndex: number[] = [], boneWeight: number[] = [], indices: number[] = [], normals: number[] = [];
  const pieces: { material: number; from: number; count: number }[] = [];
  const place = (name: string) => bones.findIndex((b) => b.name === name);
  /** A closed tube through rings, each with what it follows: `names` in turn, the change from one to the next spread over a stretch either side of `joints`. */
  const tube = (rings: readonly { readonly at: Point; readonly across: Point; readonly up: Point; readonly along: number }[], names: readonly string[], joints: readonly number[], spread: number) => {
    const [from, start] = [indices.length, positions.length / 3];
    rings.forEach(({ at, across, up, along }, r) => {
      const past = joints.map((j) => ease(clamp((along - j + spread) / (2 * spread))));
      const shares = names.map((name, i) => ({ bone: place(name), share: (i === 0 ? 1 : (past[i - 1] ?? 0)) - (past[i] ?? 0) })).filter((s) => s.share > 0).sort((a, b) => b.share - a.share).slice(0, 4);
      for (let j = 0; j <= AROUND; j++) {
        // Round from below, up the right side.
        const turn = (2 * Math.PI * (j % AROUND)) / AROUND;
        for (let k = 0; k < 3; k++) positions.push(SIZE * ((at[k] ?? 0) - (across[k] ?? 0) * Math.sin(turn) - (up[k] ?? 0) * Math.cos(turn)));
        uvs.push(j / AROUND, r / (rings.length - 1));
        for (let k = 0; k < 4; k++) { boneIndex.push(shares[k]?.bone ?? 0); boneWeight.push(shares[k]?.share ?? 0); }
        const v = start + r * (AROUND + 1) + j;
        if (r > 0 && j > 0) indices.push(v - AROUND - 2, v, v - AROUND - 1, v - AROUND - 2, v - 1, v);
      }
    });
    // Its corners face away from the middle of it, whichever way its rings ran.
    const facing = new Map<string, number[]>();
    const spot = (v: number) => positions.slice(v * 3, v * 3 + 3).map((n) => Math.round(n * 100)).join();
    let volume = 0;
    const faces: [string, string, string, number[]][] = [];
    for (let i = from; i < indices.length; i += 3) {
      const [a = 0, b = 0, c = 0] = indices.slice(i, i + 3);
      const [p = [], q = [], s = []] = [a, b, c].map((v) => positions.slice(v * 3, v * 3 + 3));
      const [u, w] = [q, s].map((e) => e.map((n, k) => n - (p[k] ?? 0))) as [number[], number[]];
      const n = [0, 1, 2].map((k) => (u[(k + 1) % 3] ?? 0) * (w[(k + 2) % 3] ?? 0) - (u[(k + 2) % 3] ?? 0) * (w[(k + 1) % 3] ?? 0));
      volume += n.reduce((sum, d, k) => sum + d * (p[k] ?? 0), 0);
      faces.push([spot(a), spot(b), spot(c), n]);
    }
    const sign = volume < 0 ? -1 : 1;
    if (sign < 0) for (let i = from; i < indices.length; i += 3) [indices[i + 1], indices[i + 2]] = [indices[i + 2] ?? 0, indices[i + 1] ?? 0];
    for (const [a, b, c, n] of faces) for (const key of [a, b, c]) {
      const sum = facing.get(key) ?? [0, 0, 0];
      facing.set(key, sum.map((d, k) => d + sign * (n[k] ?? 0)));
    }
    for (let v = start; v < positions.length / 3; v++) {
      const n = facing.get(spot(v)) ?? [0, 0, 1];
      const long = Math.hypot(...n) || 1;
      normals.push(...n.map((d) => d / long));
    }
  };
  const wear = (material: number, draw: () => void) => {
    const from = indices.length;
    draw();
    pieces.push({ material, from, count: indices.length - from });
  };

  wear(0, () => {
    const stations = Array.from({ length: 75 }, (_, i) => -900 + (1462 * i) / 74);
    tube(stations.map((x) => {
      const [, z = 0, wide = 0, high = 0] = between(BODY, x);
      return { at: [x, 0, z], across: [0, wide, 0], up: [0, 0, high], along: x };
    }), SPINE.map(([name]) => name), SPINE.slice(1).map(([, x]) => x), 60);
  });
  wear(1, () => {
    for (const leg of LEGS) for (const [k, s] of [["L", 1], ["R", -1]] as const) {
      const path = leg.bones.map(([x, y, z]): Point => [x, y * s, z]);
      const straight = (t: number): Point => {
        const n = Math.min(path.length - 2, Math.max(0, Math.floor(t)));
        const [a = [0, 0, 0], b = [0, 0, 0]] = [path[n], path[n + 1]];
        return [a[0] + (b[0] - a[0]) * (t - n), a[1] + (b[1] - a[1]) * (t - n), a[2] + (b[2] - a[2]) * (t - n)];
      };
      // Its bends are rounded: each place is the middle of a stretch of the straight ones.
      const middle = (t: number): Point => {
        const near = Array.from({ length: 9 }, (_, i) => straight(t + (i - 4) * 0.09));
        const mean = (k: 0 | 1 | 2) => near.reduce((sum, p) => sum + p[k], 0) / near.length;
        return [mean(0), mean(1), mean(2)];
      };
      const rings = Array.from({ length: 37 }, (_, i) => {
        const t = i / 12;
        const [size = 0, flat = 0] = between([[0, 40, 40], [1, 27, 27], [1.9, 18, 17], [2.3, 30, 9], [2.8, 40, 6], [3, 0, 0]], t).slice(1);
        const [a, b] = [middle(t - 0.05), middle(t + 0.05)];
        const [dx, dy, dz] = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
        const [run, long] = [Math.hypot(dx, dy) || 1, Math.hypot(dx, dy, dz) || 1];
        // Level across and square to the way the leg goes, so a foot lies flat on the ground.
        const [ax, ay] = [dy / run, -dx / run];
        const up: Point = [(ay * dz * flat) / long, (-ax * dz * flat) / long, ((ax * dy - ay * dx) * flat) / long];
        return { at: middle(t), across: [ax * size, ay * size, 0] as Point, up, along: t };
      });
      tube(rings, [`${leg.name}_Upper_${k}`, `${leg.name}_Lower_${k}`, `${leg.name}_Foot_${k}`], [1, 2], 0.25);
    }
  });
  wear(2, () => {
    for (const s of [1, -1]) tube(Array.from({ length: 11 }, (_, i) => {
      const [c, r] = [Math.cos((Math.PI * i) / 10), Math.sin((Math.PI * i) / 10)];
      return { at: [452, s * 65, 239 - c * 16] as Point, across: [0, r * 16, 0] as Point, up: [r * 16, 0, 0] as Point, along: i };
    }), ["Head"], [], 1);
  });
  return {
    bones, positions: Float32Array.from(positions), normals: Float32Array.from(normals), uvs: Float32Array.from(uvs), boneIndex: Uint16Array.from(boneIndex), boneWeight: Float32Array.from(boneWeight), indices: Uint32Array.from(indices), pieces,
    materials: [
      { name: "Hide", color: "#2f4d3c", metalness: 0, roughness: 0.42, bothSides: false, picture: 0 },
      { name: "Legs", color: "#35543f", metalness: 0, roughness: 0.5, bothSides: false },
      { name: "Eyes", color: "#0d0b08", metalness: 0, roughness: 0.08, bothSides: false },
    ],
    pictures: [{ type: "image/png", bytes: markings() }], notes: [],
  };
}

let made: SkinFile | undefined;
/** The newt's file. */
export function showcaseRiggedFile(): SkinFile {
  if (made) return made;
  const file = writeSkinFile(newt(), { title: "River newt", author: "MutinyBIM contributors", license: "Apache-2.0" });
  if (typeof file === "string") throw new Error(`showcase: the newt's file can't be kept (${file})`);
  return (made = file);
}
