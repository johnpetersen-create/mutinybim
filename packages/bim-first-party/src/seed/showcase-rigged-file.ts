// SPDX-License-Identifier: Apache-2.0
import { writeSkinFile, type SkinFile } from "@permitzip/bim-kernel";

/**
 * A newt with a skeleton, as a file from another program would bring one: one
 * surface, a bone for each stretch of it, pictures of its markings, its warts
 * and how wet it looks, a crest cut to the shape its picture has, and how it
 * rests and walks. It is made here, so the Showcase has one with nobody's work in it but ours.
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
const [WIDE, TALL] = [256, 512];
const wrapped = (n: number, size: number) => ((n % size) + size) % size;
/** The same number from 0 to 1 every time for the same place. */
const chance = (x: number, y: number) => { const v = Math.sin(x * 127.1 + y * 311.7) * 43758.5453; return v - Math.floor(v); };

/** Rows of pixels, each led by its filter byte (0): what `paint` says of each, from the top left. */
function pixels(width: number, height: number, channels: number, paint: (x: number, y: number) => readonly number[]): Uint8Array {
  const rows = new Uint8Array(height * (1 + width * channels));
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) paint(x, y).forEach((v, k) => { rows[y * (1 + width * channels) + 1 + x * channels + k] = Math.round(clamp(v, 0, 255)); });
  return rows;
}

const SPOTS = Array.from({ length: 34 }, (_, i) => ({ u: 0.24 + 0.52 * ((i * 0.618) % 1), v: 0.08 + 0.9 * ((i + 0.5) / 34), r: 6 + ((i * 7) % 5) * 1.5 }));
/** What a place on its hide is, belly at the left and right edges and the back up the middle, nose at the top. */
function hide(x: number, y: number): "belly" | "spot" | "ridge" | "back" {
  const [u, v] = [(x + 0.5) / WIDE, 1 - (y + 0.5) / TALL];
  const off = Math.abs(u - 0.5);
  if (off > 0.3 + 0.018 * Math.sin(v * 46) + 0.012 * Math.sin(v * 97)) return "belly";
  if (SPOTS.some((s) => Math.hypot((u - s.u) * WIDE, (v - s.v) * TALL) < s.r)) return "spot";
  return off < 0.028 + 0.008 * Math.sin(v * 70) ? "ridge" : "back";
}
/** How high the hide stands, 0 to 1: a wart in each cell of a grid, none quite in its middle, small ones on the belly. */
function warts(x: number, y: number): number {
  const CELL = 8;
  const [cx, cy] = [Math.floor(x / CELL), Math.floor(y / CELL)];
  let high = 0;
  for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
    const [gx, gy] = [wrapped(cx + i, WIDE / CELL), cy + j];
    const [px, py] = [(cx + i + 0.1 + 0.8 * chance(gx, gy)) * CELL, (gy + 0.1 + 0.8 * chance(gy + 0.5, gx)) * CELL];
    const size = 1.2 + 3 * chance(gx + 9, gy + 4) ** 2;
    high = Math.max(high, clamp(1 - Math.hypot(x - px, y - py) / size) * (size / 4.2));
  }
  return high * (hide(wrapped(x, WIDE), y) === "belly" ? 0.35 : 1);
}

/** Its colors, which way its warts face, and how wet it looks. */
const PICTURES = {
  colors: () => png(WIDE, TALL, 3, (x, y) => ({ belly: BELLY, spot: SPOT, ridge: RIDGE, back: BACK })[hide(x, y)].map((c) => c * (0.86 + 0.2 * warts(x, y) + 0.08 * chance(x, y)))),
  bumps: () => png(WIDE, TALL, 3, (x, y) => {
    const n = [2.2 * (warts(x - 1, y) - warts(x + 1, y)), 2.2 * (warts(x, y + 1) - warts(x, y - 1)), 1];
    const long = Math.hypot(...n);
    return n.map((v) => 127.5 + (127.5 * v) / long);
  }),
  wet: () => png(WIDE, TALL, 3, (x, y) => [0, 255 * ({ belly: 0.34, spot: 0.4, ridge: 0.6, back: 0.5 }[hide(x, y)] + 0.12 * chance(x + 3, y) - 0.14 * warts(x, y)), 0]),
  /** Clear above its ragged edge. */
  crest: () => png(512, 32, 4, (x, y) => {
    const up = 1 - (y + 0.5) / 32;
    const tooth = Math.abs(((x / 19) % 1) - 0.42);
    const fades = ease(clamp(up * 1.5));
    return [0x23 + 150 * fades, 0x38 + 60 * fades, 0x2c, up < 0.94 - 0.9 * tooth ? 255 : 0];
  }),
} as const;

/** A PNG with its pixels as they are, unpacked: the simplest file that is one. */
function png(width: number, height: number, channels: 3 | 4, paint: (x: number, y: number) => readonly number[]): Uint8Array {
  const rows = pixels(width, height, channels, paint);
  const table = Uint32Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c;
  });
  const big = (n: number) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
  const chunk = (name: string, data: Uint8Array): Uint8Array => {
    const out = new Uint8Array(12 + data.length);
    out.set([...big(data.length), ...Array.from(name, (c) => c.charCodeAt(0))]);
    out.set(data, 8);
    let crc = 0xffffffff;
    for (let i = 4; i < 8 + data.length; i++) crc = (table[(crc ^ (out[i] ?? 0)) & 255] ?? 0) ^ (crc >>> 8);
    out.set(big((crc ^ 0xffffffff) >>> 0), 8 + data.length);
    return out;
  };
  let [a, b] = [1, 0];
  for (const v of rows) { a = (a + v) % 65521; b = (b + a) % 65521; }
  // Kept in blocks of what one may hold.
  const BLOCK = 65535;
  const blocks = Math.ceil(rows.length / BLOCK);
  const packed = new Uint8Array(2 + blocks * 5 + rows.length + 4);
  packed.set([0x78, 0x01]);
  for (let i = 0; i < blocks; i++) {
    const part = rows.subarray(i * BLOCK, (i + 1) * BLOCK), to = 2 + i * (BLOCK + 5), n = part.length;
    packed.set([i === blocks - 1 ? 1 : 0, n & 255, n >> 8, ~n & 255, (~n >> 8) & 255], to);
    packed.set(part, to + 5);
  }
  packed.set(big(((b << 16) | a) >>> 0), packed.length - 4);
  const parts = [Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]), chunk("IHDR", Uint8Array.from([...big(width), ...big(height), 8, channels === 4 ? 6 : 2, 0, 0, 0])), chunk("IDAT", packed), chunk("IEND", new Uint8Array())];
  const file = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0));
  let to = 0;
  for (const part of parts) { file.set(part, to); to += part.length; }
  return file;
}

/** How far each bone is turned about `x` and `z` at a share of the way round, degrees. */
type Turning = (bone: string, t: number) => { readonly x?: number; readonly z: number };
const wave = (t: number) => Math.cos(2 * Math.PI * t);
/** The body bends one way as much as the tail the other, so its head stays ahead. */
const bent = (bone: string, sway: number, tail: number) => ({ Hips: -sway, Spine_1: 1.6 * sway, Spine_2: 0.4 * sway, Head: -sway, Tail_1: 0.8 * tail, Tail_2: tail, Tail_3: 1.2 * tail, Tail_4: 1.4 * tail }[bone] ?? 0);
const resting: Turning = (bone, t) => ({ z: bent(bone, wave(t), 9 * wave(t)) });
/** Opposite feet step together, each lifted as it comes forward, and the body bends towards the pair that is back. */
const walking: Turning = (bone, t) => {
  const [leg, part, side] = bone.split("_");
  if (leg !== "Front" && leg !== "Hind") return { z: bent(bone, 9 * wave(t), 12 * wave(t - 0.2)) };
  const [out, way] = [side === "L" ? 1 : -1, t + ((leg === "Front") === (side === "L") ? 0 : 0.5)];
  const [swing, lift] = [26 * wave(way) * out, 16 * Math.max(0, -Math.sin(2 * Math.PI * way)) * out];
  return part === "Upper" ? { x: lift, z: -swing } : { x: -0.5 * lift, z: 0.5 * swing };
};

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
  /** What a place `along` a chain of bones follows: `names` in turn, the change from one to the next spread over a stretch either side of `joints`. */
  const follow = (along: number, names: readonly string[], joints: readonly number[], spread: number) => {
    const past = joints.map((j) => ease(clamp((along - j + spread) / (2 * spread))));
    return names.map((name, i) => ({ bone: place(name), share: (i === 0 ? 1 : (past[i - 1] ?? 0)) - (past[i] ?? 0) })).filter((s) => s.share > 0).sort((a, b) => b.share - a.share).slice(0, 4);
  };
  const follows = (shares: ReturnType<typeof follow>) => { for (let k = 0; k < 4; k++) { boneIndex.push(shares[k]?.bone ?? 0); boneWeight.push(shares[k]?.share ?? 0); } };
  /** A closed tube through rings, each with what it follows (`follow`). */
  const tube = (rings: readonly { readonly at: Point; readonly across: Point; readonly up: Point; readonly along: number }[], names: readonly string[], joints: readonly number[], spread: number) => {
    const [from, start] = [indices.length, positions.length / 3];
    rings.forEach(({ at, across, up, along }, r) => {
      const shares = follow(along, names, joints, spread);
      for (let j = 0; j <= AROUND; j++) {
        // Round from below, up the right side.
        const turn = (2 * Math.PI * (j % AROUND)) / AROUND;
        for (let k = 0; k < 3; k++) positions.push(SIZE * ((at[k] ?? 0) - (across[k] ?? 0) * Math.sin(turn) - (up[k] ?? 0) * Math.cos(turn)));
        uvs.push(j / AROUND, r / (rings.length - 1));
        follows(shares);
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

  const ALONG_SPINE = [SPINE.map(([name]) => name), SPINE.slice(1).map(([, x]) => x), 60] as const;
  wear(0, () => {
    const stations = Array.from({ length: 75 }, (_, i) => -900 + (1462 * i) / 74);
    tube(stations.map((x) => {
      const [, z = 0, wide = 0, high = 0] = between(BODY, x);
      return { at: [x, 0, z], across: [0, wide, 0], up: [0, 0, high], along: x };
    }), ...ALONG_SPINE);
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
  // The crest is one thin sheet down its back, cut to the shape its picture has.
  wear(3, () => {
    const start = positions.length / 3;
    const COLUMNS = 60;
    for (let i = 0; i <= COLUMNS; i++) {
      const t = i / COLUMNS;
      const x = -860 + 1130 * t;
      const [, z = 0, , high = 0] = between(BODY, x);
      const shares = follow(x, ...ALONG_SPINE);
      for (const up of [0, 1]) {
        positions.push(x * SIZE, 0, (z + high - 6 + up * (12 + 60 * Math.sin(Math.PI * Math.sqrt(t)))) * SIZE);
        normals.push(0, 1, 0);
        uvs.push(t, up);
        follows(shares);
      }
      const v = start + i * 2;
      if (i > 0) indices.push(v - 2, v - 1, v, v, v - 1, v + 1);
    }
  });
  const POSES = 16;
  const move = (name: string, seconds: number, travelMm: number, turning: Turning): Rig["moves"][number] => ({
    name, seconds, travelMm, center: 0, shift: new Array<number>(POSES * 3).fill(0),
    turns: bones.map((b, i) => ({ bone: i, by: Array.from({ length: POSES }, (_, p) => { const { x = 0, z } = turning(b.name, p / POSES); return [x, 0, z].map((v) => Math.round(v * 10) / 10 + 0); }).flat() })),
  });
  return {
    moves: [move("Rest", 5, 0, resting), move("Walk", 1.1, 620, walking)],
    bones, positions: Float32Array.from(positions), normals: Float32Array.from(normals), uvs: Float32Array.from(uvs), boneIndex: Uint16Array.from(boneIndex), boneWeight: Float32Array.from(boneWeight), indices: Uint32Array.from(indices), pieces,
    materials: [
      { name: "Hide", color: "#2f4d3c", metalness: 0, roughness: 1, bothSides: false, picture: 0, normal: 1, normalScale: 1, shine: 2 },
      { name: "Legs", color: "#35543f", metalness: 0, roughness: 0.5, bothSides: false },
      { name: "Eyes", color: "#0d0b08", metalness: 0, roughness: 0.08, bothSides: false },
      { name: "Crest", color: "#5a4a2c", metalness: 0, roughness: 0.6, bothSides: true, picture: 3, cutout: 0.5 },
    ],
    pictures: [PICTURES.colors, PICTURES.bumps, PICTURES.wet, PICTURES.crest].map((draw) => ({ type: "image/png" as const, bytes: draw() })), notes: [],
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
