import * as THREE from "three";

/**
 * A person's hand in metres, 190 mm from wrist to fingertip, drawn as a right
 * hand: +Y runs from the wrist along the fingers, +Z out of the back of the
 * hand, and the thumb is on -X. The left hand is its mirror image.
 */

/** One finger: where its knuckle is, its three bones, how thick it is at the knuckle, each joint and the tip, and how far it fans out in the drawn pose. */
export interface Digit {
  readonly at: readonly [number, number, number];
  readonly bones: readonly [number, number, number];
  readonly radii: readonly [number, number, number, number];
  readonly fan: number;
}

/** Index to little finger. Each length ends at the middle of the fingertip's ball. */
export const FINGERS: readonly [Digit, Digit, Digit, Digit] = [
  { at: [-0.0276, 0.091, 0.001], bones: [0.0445, 0.0238, 0.0142], radii: [0.0092, 0.0084, 0.0075, 0.0057], fan: 0.2 },
  { at: [-0.0092, 0.094, 0.003], bones: [0.048, 0.0272, 0.0145], radii: [0.0094, 0.0086, 0.0076, 0.0058], fan: 0.045 },
  { at: [0.0092, 0.091, 0.002], bones: [0.0445, 0.0262, 0.0142], radii: [0.0091, 0.0083, 0.0074, 0.0056], fan: -0.11 },
  { at: [0.0264, 0.083, -0.001], bones: [0.036, 0.0195, 0.013], radii: [0.0082, 0.0074, 0.0065, 0.005], fan: -0.29 },
];
export const THUMB = { at: [-0.021, 0.022, -0.008], bones: [0.044, 0.032, 0.0205], radii: [0.0138, 0.0106, 0.0095, 0.0072], fan: 0.82, forward: 0.4 } as const;
/** Half the palm's thickness where a bar crosses it, below the knuckles. */
export const PALM_HALF_M = 0.0135;
/** Wrist to elbow, and elbow to shoulder. */
export const FOREARM_M = 0.27;
export const UPPER_ARM_M = 0.3;

/** Bones of one hand, in this order: palm, forearm, upper arm, then three for the thumb and for each finger. */
export const BONES = 18;
export const PALM = 0;
export const FOREARM = 1;
export const UPPER_ARM = 2;
export const THUMB_BONE = 3;
/** The first bone of finger `i`. */
export const fingerBone = (i: number) => 6 + 3 * i;

/** The thumb's first bone in the drawn pose. Its joints bend toward the palm and fingers. */
export function thumbFrame(out: THREE.Matrix4, fan: number, forward: number): THREE.Matrix4 {
  const cos = Math.cos(forward);
  const y = Y.set(-Math.sin(fan) * cos, Math.cos(fan) * cos, -Math.sin(forward));
  const x = X.set(0.62, 0.1, -0.78).cross(y).normalize();
  // -Z is where bending takes it, so X = Y × Z points out of that plane.
  return out.makeBasis(x, y, Z.crossVectors(x, y)).setPosition(THUMB.at[0], THUMB.at[1], THUMB.at[2]);
}
const X = new THREE.Vector3(), Y = new THREE.Vector3(), Z = new THREE.Vector3();

const { smoothstep, clamp, lerp } = THREE.MathUtils;

interface Tube {
  readonly a: THREE.Vector3;
  readonly b: THREE.Vector3;
  readonly from: number;
  readonly to: number;
}
const tube = (a: readonly [number, number, number], b: readonly [number, number, number], from: number, to = from): Tube =>
  ({ a: new THREE.Vector3(...a), b: new THREE.Vector3(...b), from, to });

/** Distance from a point to a tapering tube with round ends. */
function toTube({ a, b, from, to }: Tube, x: number, y: number, z: number): number {
  const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
  const px = x - a.x, py = y - a.y, pz = z - a.z;
  const t = Math.min(1, Math.max(0, (px * dx + py * dy + pz * dz) / (dx * dx + dy * dy + dz * dz)));
  const ex = px - dx * t, ey = py - dy * t, ez = pz - dz * t;
  // Called hundreds of thousands of times, and Math.hypot is many times slower.
  return Math.sqrt(ex * ex + ey * ey + ez * ez) - from - (to - from) * t;
}

/** The smaller of two distances, rounded over `k` where they meet, the way skin runs from one into the other. */
function blend(a: number, b: number, k: number): number {
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - h * h * k * 0.25;
}

/** One digit as drawn, straight out from its knuckle. `out` is the way its nail faces. */
interface Chain {
  readonly at: THREE.Vector3;
  readonly across: THREE.Vector3;
  readonly along: THREE.Vector3;
  readonly out: THREE.Vector3;
  readonly bones: readonly [number, number, number];
  readonly radii: readonly [number, number, number, number];
  readonly bone: number;
}

function chains(): readonly Chain[] {
  const make = (at: readonly [number, number, number], frame: THREE.Matrix4, { bones, radii }: Pick<Digit, "bones" | "radii">, bone: number): Chain => {
    const across = new THREE.Vector3(), along = new THREE.Vector3(), out = new THREE.Vector3();
    frame.extractBasis(across, along, out);
    return { at: new THREE.Vector3(...at), across, along, out, bones, radii, bone };
  };
  return [
    make(THUMB.at, thumbFrame(new THREE.Matrix4(), THUMB.fan, THUMB.forward), THUMB, THUMB_BONE),
    ...FINGERS.map((f, i) => make(f.at, new THREE.Matrix4().makeRotationZ(f.fan), f, fingerBone(i))),
  ];
}

/** How far along a digit a point is, counted in bones: 0 at the knuckle, 1 and 2 at its joints, 3 at the end. */
function jointsAlong({ at, along, bones: [a, b, c] }: Chain, x: number, y: number, z: number): number {
  const s = (x - at.x) * along.x + (y - at.y) * along.y + (z - at.z) * along.z;
  return s < a ? s / a : s < a + b ? 1 + (s - a) / b : 2 + (s - a - b) / c;
}

/** Distance to one digit. Each bone is a little slimmer than its joints and fuller on the palm side, and the end is flatter than it is wide. */
function toDigit({ at, across, along, out, bones, radii }: Chain, x: number, y: number, z: number): number {
  const px = x - at.x, py = y - at.y, pz = z - at.z;
  const s = px * along.x + py * along.y + pz * along.z;
  const a = px * across.x + py * across.y + pz * across.z;
  const b = px * out.x + py * out.y + pz * out.z;
  const [first, second, third] = bones, length = first + second + third;
  const t = Math.min(length, Math.max(0, s));
  const i = t < first ? 0 : t < first + second ? 1 : 2;
  const u = i === 0 ? t / first : i === 1 ? (t - first) / second : (t - first - second) / third;
  const belly = 4 * u * (1 - u), flat = b * (1 + (0.17 * t) / length);
  const round = Math.sqrt(a * a + flat * flat);
  const radius = (radii[i] ?? 0) * (1 - u) + (radii[i + 1] ?? 0) * u + belly * (flat < 0 ? (0.0011 * -flat) / Math.max(round, 1e-6) : 0) - belly * 0.0006;
  const past = s - t;
  // Called hundreds of thousands of times, and Math.hypot is many times slower.
  return (past === 0 ? round : Math.sqrt(round * round + past * past)) - radius;
}

/** Everything of the hand but its digits. */
const PALM_TUBES: readonly Tube[] = [
  tube([-0.011, 0.012, 0], [-0.027, 0.086, 0], 0.0145, 0.0112),
  tube([-0.004, 0.012, 0.001], [-0.0095, 0.088, 0.002], 0.0145, 0.0126),
  tube([0.004, 0.012, 0], [0.0095, 0.086, 0.001], 0.0145, 0.0122),
  tube([0.011, 0.012, -0.002], [0.0268, 0.08, -0.002], 0.0145, 0.0104),
  // The heel of the hand, below the little finger and below the thumb.
  tube([0.0165, 0.018, -0.005], [0.0272, 0.06, -0.0045], 0.0125, 0.0103),
  tube([-0.014, 0.018, -0.006], [-0.024, 0.045, -0.009], 0.013, 0.0125),
];
const WRIST_TUBES: readonly Tube[] = [tube([-0.0125, -0.055, 0], [-0.0105, 0.012, 0], 0.0158, 0.0155), tube([0.0125, -0.055, 0], [0.0105, 0.012, 0], 0.0158, 0.0155)];

function handDistance(digits: readonly Chain[], x: number, y: number, z: number): number {
  let palm = Infinity;
  for (const t of WRIST_TUBES) palm = Math.min(palm, palm === Infinity ? toTube(t, x, y, z) : blend(palm, toTube(t, x, y, z), 0.012));
  for (const t of PALM_TUBES) palm = blend(palm, toTube(t, x, y, z), 0.01);
  let fingers = Infinity, thumb = Infinity;
  digits.forEach((digit, i) => {
    const away = toDigit(digit, x, y, z);
    if (i === 0) thumb = away;
    else fingers = Math.min(fingers, away);
  });
  return blend(blend(palm, fingers, 0.009), thumb, 0.013);
}

/** Work that can stop for a while at each `yield`, about a millisecond apart, and ends with what it made. */
type Steps<T> = Generator<void, T, void>;

/** One closed surface around everything `distance` says is inside: a point in each cell the surface crosses, joined to its neighbours (surface nets). */
function* surface(min: THREE.Vector3, max: THREE.Vector3, cell: number, distance: (x: number, y: number, z: number) => number): Steps<{ readonly points: number[]; readonly faces: number[] }> {
  const nx = Math.ceil((max.x - min.x) / cell) + 1, ny = Math.ceil((max.y - min.y) / cell) + 1, nz = Math.ceil((max.z - min.z) / cell) + 1;
  const field = new Float32Array(nx * ny * nz);
  // A block whose middle is further from the surface than its corners are from that middle has none of it.
  const BLOCK = 4, clear = (BLOCK / 2) * cell * Math.sqrt(3) + 0.003;
  const measure = (j0: number, k0: number, l0: number) => {
    const half = (BLOCK - 1) / 2;
    const middle = distance(min.x + (l0 + half) * cell, min.y + (j0 + half) * cell, min.z + (k0 + half) * cell);
    const all = Math.abs(middle) > clear;
    for (let k = k0; k < Math.min(k0 + BLOCK, nz); k++) for (let j = j0; j < Math.min(j0 + BLOCK, ny); j++) for (let l = l0; l < Math.min(l0 + BLOCK, nx); l++) {
      field[l + nx * (j + ny * k)] = all ? middle : distance(min.x + l * cell, min.y + j * cell, min.z + k * cell);
    }
  };
  for (let k0 = 0; k0 < nz; k0 += BLOCK) for (let j0 = 0; j0 < ny; j0 += BLOCK) {
    for (let l0 = 0; l0 < nx; l0 += BLOCK) measure(j0, k0, l0);
    yield;
  }
  const steps = [1, nx, nx * ny] as const;
  const corners = [0, 1, 2, 3, 4, 5, 6, 7].map((c) => (c & 1) * steps[0] + ((c >> 1) & 1) * steps[1] + (c >> 2) * steps[2]);
  const edges = [0, 1, 2, 3, 4, 5, 6, 7].flatMap((c) => [1, 2, 4].filter((d) => !(c & d)).map((d) => [c, c | d] as const));
  const vertex = new Int32Array(field.length).fill(-1);
  const points: number[] = [];
  const faces: number[] = [];
  const join = (j: number, k: number, l: number) => {
    const at = l * steps[0] + j * steps[1] + k * steps[2];
    let x = 0, y = 0, z = 0, count = 0;
    for (const [c, d] of edges) {
      const a = field[at + (corners[c] ?? 0)] ?? 0, b = field[at + (corners[d] ?? 0)] ?? 0;
      if (a < 0 === b < 0) continue;
      const t = a / (a - b);
      x += lerp(c & 1, d & 1, t);
      y += lerp((c >> 1) & 1, (d >> 1) & 1, t);
      z += lerp(c >> 2, d >> 2, t);
      count++;
    }
    if (count === 0) return;
    vertex[at] = points.length / 3;
    points.push(min.x + (l + x / count) * cell, min.y + (j + y / count) * cell, min.z + (k + z / count) * cell);
    if (l === 0 || j === 0 || k === 0) return;
    for (let axis = 0; axis < 3; axis++) {
      const inside = (field[at] ?? 0) < 0;
      if (inside === (field[at + (steps[axis] ?? 0)] ?? 0) < 0) continue;
      const u = steps[(axis + 1) % 3] ?? 0, v = steps[(axis + 2) % 3] ?? 0;
      const quad = [vertex[at] ?? 0, vertex[at - u] ?? 0, vertex[at - u - v] ?? 0, vertex[at - v] ?? 0];
      if (!inside) quad.reverse();
      const [a = 0, b = 0, c = 0, d = 0] = quad;
      faces.push(a, b, c, a, c, d);
    }
  };
  for (let k = 0; k < nz - 1; k++) {
    for (let j = 0; j < ny - 1; j++) for (let l = 0; l < nx - 1; l++) join(j, k, l);
    yield;
  }
  return { points, faces };
}

/** What a corner is made of, on the glove and then on the arm. `silver` is the hard plates, `panel` the walker's colour on them, and `light` the lamp at the wrist. The hand itself is `fabric` with a glove on and without one; `nail` and `arm` show only without. */
export const HAND_ZONES = { fabric: 0, panel: 1, ink: 2, seam: 3, rubber: 4, silver: 5, trim: 6, sleeve: 7, stripe: 8, light: 9, nail: 10, arm: 11 } as const;
export type HandZone = (typeof HAND_ZONES)[keyof typeof HAND_ZONES];

/** What is over the hand, or bare of it: the glove with its plates and sleeve, the nails, a cloth sleeve with a shirt's cuff, and an arm. */
export type HandPart = "hand" | "glove" | "nails" | "cloth" | "arm";

export interface HandShape {
  readonly position: Float32Array;
  readonly normal: Float32Array;
  readonly skinIndex: Uint16Array;
  readonly skinWeight: Float32Array;
  readonly zone: Uint8Array;
  /** More than 0 where the palm and fingertips have their grip, and less where they don't. */
  readonly grip: Float32Array;
  /** How far along its digit a corner is, counted in bones (`jointsAlong`). Less than 0 off the digits. */
  readonly joint: Float32Array;
  /** How light each corner is beside its colour. */
  readonly shade: Float32Array;
  /** The triangles of each part. Only some of them are drawn at a time. */
  readonly parts: Readonly<Record<HandPart, Uint32Array>>;
}

const CELL_M = 0.0023;

/** Corners being gathered, with the bones each follows. */
class Corners {
  readonly position: number[] = [];
  readonly normal: number[] = [];
  readonly skinIndex: number[] = [];
  readonly skinWeight: number[] = [];
  readonly zone: number[] = [];
  readonly grip: number[] = [];
  readonly joint: number[] = [];
  readonly shade: number[] = [];
  readonly index: number[] = [];
  private readonly weights = new Float32Array(BONES);

  add(p: THREE.Vector3, n: THREE.Vector3, zone: HandZone, shade: number, follow: (weights: Float32Array) => void): number {
    this.position.push(p.x, p.y, p.z);
    this.normal.push(n.x, n.y, n.z);
    this.zone.push(zone);
    this.grip.push(-1);
    this.joint.push(-1);
    this.shade.push(shade);
    this.weights.fill(0);
    follow(this.weights);
    let total = 0;
    const top: [number, number][] = [];
    for (let i = 0; i < 4; i++) {
      let best = 0;
      this.weights.forEach((w, b) => { if (w > (this.weights[best] ?? 0)) best = b; });
      const w = this.weights[best] ?? 0;
      this.weights[best] = 0;
      total += w;
      top.push([best, w]);
    }
    for (const [bone, w] of top) {
      this.skinIndex.push(bone);
      this.skinWeight.push(w / total);
    }
    return this.zone.length - 1;
  }
}

/** Which way is straight out from something at a point near it. */
function slopeAt(result: THREE.Vector3, distance: Distance, { x, y, z }: THREE.Vector3): THREE.Vector3 {
  const e = 0.0006, d = distance(x, y, z);
  return result.set(distance(x + e, y, z) - d, distance(x, y + e, z) - d, distance(x, y, z + e) - d).normalize();
}

/** The glove itself. Fingers fan out here, so each has a surface of its own before the bones bring them together. */
function* addHand(out: Corners, digits: readonly Chain[], distance: Distance): Steps<void> {
  const { points, faces } = yield* surface(new THREE.Vector3(-0.108, -0.052, -0.066), new THREE.Vector3(0.068, 0.202, 0.026), CELL_M, distance);
  const p = new THREE.Vector3(), n = new THREE.Vector3();
  const slope = () => slopeAt(n, distance, p);
  const near = digits.map(() => 0);
  const first = out.zone.length;
  const cover = (i: number) => {
    p.set(points[i] ?? 0, points[i + 1] ?? 0, points[i + 2] ?? 0);
    p.addScaledVector(slope(), -distance(p.x, p.y, p.z));
    slope();
    // Skin that something else is close in front of is darker: between the fingers, in the crook of the thumb.
    const open = clamp(distance(p.x + n.x * 0.009, p.y + n.y * 0.009, p.z + n.z * 0.009) / 0.009, 0, 1);
    let shade = lerp(0.55, 1, open);
    let total = 0;
    let joint = -1;
    // The palm side has the grip, down to the wrist.
    let grip = Math.min(-n.z - 0.3, (p.y - 0.004) * 60);
    digits.forEach((digit, d) => {
      const away = toDigit(digit, p.x, p.y, p.z);
      total += near[d] = Math.exp(-Math.max(away, 0) / 0.004);
    });
    const add = out.add(p, n, HAND_ZONES.fabric, 1, (weights) => {
      const wrist = smoothstep(p.y, -0.022, 0.01);
      weights[FOREARM] = 1 - wrist;
      digits.forEach((digit, d) => {
        const { at, along, out: nail, bones, bone } = digit;
        const share = ((near[d] ?? 0) / Math.max(total, 1e-6)) * wrist;
        const s = (p.x - at.x) * along.x + (p.y - at.y) * along.y + (p.z - at.z) * along.z;
        const soft = d === 0 ? 0.011 : 0.0075;
        // The thumb's root turns under the palm's skin, so it takes hold further out.
        const root = d === 0 ? 0.014 : 0.001;
        const joins = [smoothstep(s, root - soft, root + soft), smoothstep(s, bones[0] - 0.007, bones[0] + 0.007), smoothstep(s, bones[0] + bones[1] - 0.006, bones[0] + bones[1] + 0.006)] as const;
        // A digit only takes skin that is its own: near the palm's middle nothing is.
        const own = joins[0] * smoothstep(near[d] ?? 0, 0.01, 0.2);
        weights[PALM] = (weights[PALM] ?? 0) + share * (1 - own);
        weights[bone] = (weights[bone] ?? 0) + share * own * (1 - joins[1]);
        weights[bone + 1] = (weights[bone + 1] ?? 0) + share * own * joins[1] * (1 - joins[2]);
        weights[bone + 2] = (weights[bone + 2] ?? 0) + share * own * joins[2];
        if (total < 1e-3 || share < 0.5 * wrist) return;
        joint = jointsAlong(digit, p.x, p.y, p.z);
        // Along a finger the grip keeps to the palm side, and at its end it wraps right over.
        grip = lerp(grip, Math.max(-n.dot(nail) - 0.12, (joint - 2.42) * 2), own);
      });
      if (total < 1e-6) weights[PALM] = wrist;
    });
    out.grip[add] = grip;
    out.joint[add] = joint;
    out.shade[add] = shade;
  };
  for (let i = 0; i < points.length; i += 3) {
    cover(i);
    if (i % 96 === 0) yield;
  }
  for (const f of faces) out.index.push(first + f);
  yield* soften(out.grip, faces);
}

/** Level each value a little with its neighbours', so the edge drawn where the grip starts runs smooth. */
function* soften(values: number[], faces: readonly number[]): Steps<void> {
  const sum = new Float32Array(values.length), count = new Uint8Array(values.length);
  for (let round = 0; round < 9; round++) {
    sum.fill(0);
    count.fill(0);
    faces.forEach((a, i) => {
      const b = faces[i % 3 === 2 ? i - 2 : i + 1] ?? a;
      sum[a] = (sum[a] ?? 0) + (values[b] ?? 0);
      count[a] = (count[a] ?? 0) + 1;
    });
    count.forEach((n, i) => { if (n > 0) values[i] = ((values[i] ?? 0) + (sum[i] ?? 0) / n) / 2; });
    yield;
  }
}

type Distance = (x: number, y: number, z: number) => number;
const { panel, ink, seam, rubber, silver, trim, sleeve, stripe, light: lamp, nail, arm } = HAND_ZONES;

/** A pad lying on a surface: its middle, which way its width and height run, its size, and how far it stands up. */
interface Plate {
  readonly at: readonly [number, number, number];
  readonly x: THREE.Vector3;
  readonly y: THREE.Vector3;
  readonly size: readonly [number, number];
  readonly rise: number;
  readonly zone: HandZone;
  readonly bone: number;
  /** How much narrower it is at its near end than at its far end, from 0 to 1. */
  readonly taper?: number;
}

/** Rings of a plate from the rim in: how many bevels in, what share of its rise, and how much of what is left of its size. The last ones close it. */
const PLATE_RINGS = [[0, -0.8, 1], [0, 0.35, 1], [0.25, 0.75, 1], [1, 1, 1], [1.25, 1, 1], [1.25, 1, 0.6], [1.25, 1, 0.2]] as const;
const PLATE_SIDES = 36;
/** Light on each ring of a hard plate: dark where it meets the glove, bright along the bevel. */
const PLATE_LIGHT = [0.4, 0.9, 2.1, 1.7, 1] as const;

/** One plate, bent to what is under it, with a rounded outline and a soft bevel. It follows one bone, so it never stretches. */
function addPlate(out: Corners, distance: Distance, { at, x, y, size, rise, zone, bone, taper = 0 }: Plate): void {
  const z = new THREE.Vector3().crossVectors(x, y).normalize();
  const hard = zone === silver || zone === rubber;
  const bevel = Math.min(Math.min(size[0], size[1]) * 0.2, 0.0014);
  const p = new THREE.Vector3(), n = new THREE.Vector3();
  const position: number[] = [], index: number[] = [];
  for (const [inset, up, share] of PLATE_RINGS) {
    const w = (size[0] / 2 - inset * bevel) * share, h = (size[1] / 2 - inset * bevel) * share;
    for (let i = 0; i < PLATE_SIDES; i++) {
      // A square with round corners, and more points where it turns.
      const a = ((i + 0.5) / PLATE_SIDES) * Math.PI * 2, c = Math.cos(a), s = Math.sin(a);
      const u = Math.sign(c) * Math.sqrt(Math.abs(c)), v = Math.sign(s) * Math.sqrt(Math.abs(s));
      p.set(...at).addScaledVector(x, u * w * (1 - taper * (0.5 - v / 2))).addScaledVector(y, v * h).addScaledVector(z, 0.03);
      // Down onto the surface, and no further than its middle where a plate hangs over an edge.
      for (let step = 0, left = 0.03; step < 24 && left > 0; step++) {
        // A flattened digit says it is up to a sixth further than it is.
        const d = Math.min(distance(p.x, p.y, p.z) * 0.85, left);
        if (Math.abs(d) < 1e-5) break;
        p.addScaledVector(z, -d);
        left -= d;
      }
      p.addScaledVector(z, up * rise);
      position.push(p.x, p.y, p.z);
    }
  }
  for (let r = 0; r + 1 < PLATE_RINGS.length; r++) for (let i = 0; i < PLATE_SIDES; i++) {
    const a = r * PLATE_SIDES + i, b = r * PLATE_SIDES + (i + 1) % PLATE_SIDES;
    index.push(a, b, a + PLATE_SIDES, b, b + PLATE_SIDES, a + PLATE_SIDES);
  }
  const top = (PLATE_RINGS.length - 1) * PLATE_SIDES;
  for (let i = 1; i + 1 < PLATE_SIDES; i++) index.push(top, top + i, top + i + 1);
  const shape = new THREE.BufferGeometry();
  shape.setAttribute("position", new THREE.Float32BufferAttribute(position, 3));
  shape.setIndex(index);
  shape.computeVertexNormals();
  const normal = shape.getAttribute("normal");
  const first = out.zone.length;
  // Inside its bevel a plate is a smooth low dome to the light, whatever small waves the glove under it has.
  const face = new THREE.Vector3(), middle = new THREE.Vector3();
  for (let i = top; i < normal.count; i++) {
    face.add(n.fromBufferAttribute(normal, i));
    middle.add(p.fromArray(position, i * 3));
  }
  face.normalize();
  middle.divideScalar(PLATE_SIDES);
  for (let i = 4 * PLATE_SIDES; i < normal.count; i++) {
    p.fromArray(position, i * 3).sub(middle);
    n.copy(face).addScaledVector(p.addScaledVector(face, -p.dot(face)), 0.7 / Math.max(size[0], size[1])).normalize();
    normal.setXYZ(i, n.x, n.y, n.z);
  }
  for (let i = 0; i < normal.count; i++) {
    const ring = Math.floor(i / PLATE_SIDES);
    out.add(p.fromArray(position, i * 3), n.fromBufferAttribute(normal, i), zone, ring > 0 && !hard ? 1 : PLATE_LIGHT[ring] ?? 1, (weights) => { weights[bone] = 1; });
  }
  for (const i of index) out.index.push(first + i);
  shape.dispose();
}

const ACROSS = new THREE.Vector3(1, 0, 0), ALONG = new THREE.Vector3(0, 1, 0);

/** What is moulded onto the back of the glove: a shield with the walker's colour along it, a guard over each knuckle and a pad along each finger. */
function handPlates(digits: readonly Chain[]): readonly Plate[] {
  const out: Plate[] = [
    { at: [0.001, 0.047, 0], x: ACROSS, y: ALONG, size: [0.042, 0.034], rise: 0.0019, zone: silver, bone: PALM, taper: 0.34 },
    { at: [0.001, 0.047, 0], x: ACROSS, y: ALONG, size: [0.0026, 0.024], rise: 0.0031, zone: panel, bone: PALM },
  ];
  for (const [i, { at, along, across, bones, bone }] of digits.slice(1).entries()) {
    const width = 2 * (FINGERS[i]?.radii[0] ?? 0);
    const on = (s: number) => [at.x + along.x * s, at.y + along.y * s, 0] as const;
    out.push({ at: on(-0.0085), x: across, y: along, size: [width * 0.84, 0.0135], rise: 0.002, zone: silver, bone: PALM, taper: 0.2 });
    out.push({ at: on(bones[0] * 0.55), x: across, y: along, size: [width * 0.56, bones[0] * 0.4], rise: 0.0012, zone: rubber, bone });
  }
  return out;
}

/** A nail on each digit, from halfway along its last bone to the end. */
function nailPlates(digits: readonly Chain[]): readonly Plate[] {
  return digits.map(({ at, along, across, bones: [a, b, c], radii, bone }) => {
    const s = a + b + c * 0.92, width = 1.62 * lerp(radii[2], radii[3], 0.75);
    return { at: [at.x + along.x * s, at.y + along.y * s, at.z + along.z * s], x: across, y: along, size: [width, width * 1.18], rise: 0.0005, zone: nail, bone: bone + 2, taper: 0.06 };
  });
}

/** Half the width and half the depth of the cuff. */
const CUFF = [0.0322, 0.0232] as const;
const cuffDistance: Distance = (x, _y, z) => (Math.hypot(x / CUFF[0], z / CUFF[1]) - 1) * CUFF[1];
/** A small housing on the back of the cuff with a thin lamp across it. */
const CUFF_PLATES: readonly Plate[] = [
  { at: [0, -0.022, 0], x: ACROSS, y: ALONG, size: [0.028, 0.015], rise: 0.0022, zone: silver, bone: FOREARM },
  { at: [0, -0.0245, 0], x: ACROSS, y: ALONG, size: [0.017, 0.0016], rise: 0.0026, zone: lamp, bone: FOREARM },
];

/** One ring round the arm: how far back from the wrist, half its width and depth, how light it is, and what it is made of. */
interface Ring {
  readonly back: number;
  readonly width: number;
  readonly depth: number;
  /** How flat its broad sides are, as a wrist's: 0 for an oval, and 1 for straight between two half rounds. */
  readonly flat?: number;
  /** It lies this far off the hand's own skin, whatever its width and depth, and is lit as that is (m). */
  readonly on?: number;
  readonly light: number;
  readonly zone: HandZone;
}

/** Up the forearm, swelling below the elbow, past it and on to the shoulder. */
function armRings(from: number, zone: HandZone, first: number, light: number, slimmer = 0): Ring[] {
  const STEPS = 28, rings: Ring[] = [];
  for (let i = 0; i <= STEPS; i++) {
    const t = i / STEPS;
    const swell = Math.sin(Math.PI * Math.min(1, t * 1.25)) * 0.0025;
    rings.push({ back: from + t * (FOREARM_M - from + 0.045), width: 0.0295 + 0.005 * t + swell - slimmer, depth: 0.0215 + 0.011 * t + swell - slimmer, light: i === 0 ? first : light, zone });
  }
  rings.push({ back: FOREARM_M + UPPER_ARM_M, width: 0.038 - slimmer, depth: 0.036 - slimmer, light: light === 1 ? 1 : 0.9, zone });
  return rings;
}

/** The glove's cuff, with a neon band round it, and its sleeve. */
function gloveRings(): Ring[] {
  const cuff = (back: number, proud: number, light: number, zone: HandZone): Ring => ({ back, width: CUFF[0] + proud, depth: CUFF[1] + proud, light, zone });
  // Two rings at one place where the material changes, so the edge between them is sharp.
  return [
    // Its mouth closes on the wrist inside it.
    { back: 0.012, width: 0.026, depth: 0.0145, light: 0.3, zone: ink }, cuff(0.0065, -0.0045, 0.45, ink), cuff(0.0055, -0.002, 0.8, ink), cuff(0.007, 0, 1.05, ink), cuff(0.034, 0.0006, 1, ink),
    cuff(0.034, 0.0006, 1, trim), cuff(0.0346, 0.0013, 1, trim), cuff(0.0364, 0.0013, 1, trim), cuff(0.037, 0.0006, 0.9, trim),
    cuff(0.037, 0.0008, 0.8, seam), cuff(0.0382, 0.0024, 1, seam), cuff(0.0455, 0.0026, 1, seam), cuff(0.047, 0.001, 0.7, seam), cuff(0.048, -0.0012, 0.5, seam),
    ...armRings(0.048, sleeve, 0.55, 0.94),
  ];
}

/** A shirt's sleeve over a bare wrist: a band 40 mm deep with a hem at each edge, and the cloth gathered into it. */
function clothRings(): Ring[] {
  const band = (back: number, proud: number, light: number): Ring => ({ back, width: 0.0312 + proud, depth: 0.0212 + proud, light: 0.9 * light, zone: sleeve });
  return [
    // Its mouth closes on the wrist inside it.
    { back: 0.041, width: 0.026, depth: 0.0145, light: 0.2, zone: sleeve }, band(0.0345, -0.0012, 0.4), band(0.0338, -0.0002, 0.85), band(0.0345, 0.0008, 1.04), band(0.0375, 0.001, 1.02), band(0.0385, 0.0004, 0.72), band(0.0395, 0.0009, 1),
    band(0.069, 0.0011, 1), band(0.0702, 0.0005, 0.72), band(0.0712, 0.001, 1.02), band(0.0738, 0.0008, 1.02), band(0.0745, -0.0004, 0.6),
    ...armRings(0.075, sleeve, 0.65, 0.94),
  ];
}

/** A bare arm. It comes out of the wrist at a slant so slight that the two read as one. */
function bareRings(): Ring[] {
  const wrist = (back: number, on?: number): Ring => ({ back, width: 0.0288, depth: 0.0163 + 0.03 * Math.max(0, back - 0.05), flat: clamp((0.095 - back) / 0.04, 0, 1), light: 1, zone: arm, ...(on === undefined ? {} : { on }) });
  return [wrist(0.02, -0.0006), wrist(0.028, -0.0002), wrist(0.034, 0), wrist(0.04, 0.0001), wrist(0.046, 0.0002), wrist(0.051, 0.0002), wrist(0.06), wrist(0.07), wrist(0.08), ...armRings(0.095, arm, 1, 1, 0.0008)];
}

/** A slim tapering tube round each arm bone. A sleeve of the glove's own has a stripe down it. Its folds are the material's, so its outline stays clean. */
function addTube(out: Corners, rings: readonly Ring[], stripes: boolean, skin?: Distance): void {
  // Round the arm from the little finger's side over the back, where the walker sees the stripe. Its edges are doubled to keep them sharp.
  const STRIPE = [1.2, 1.32] as const, REST = 26;
  const round: { readonly a: number; readonly striped: boolean }[] = [];
  for (let i = 0; i <= 3; i++) round.push({ a: lerp(...STRIPE, i / 3), striped: true });
  for (let i = 0; i <= REST; i++) round.push({ a: lerp(STRIPE[1], Math.PI * 2 + STRIPE[0], i / REST), striped: false });
  const p = new THREE.Vector3(), n = new THREE.Vector3();
  const first = out.zone.length;
  rings.forEach((ring, r) => {
    const { back, width, depth, flat = 0, on, light, zone } = ring, half = flat * (width - depth);
    // The slope of the ring's own material, not of the one it meets.
    const before = rings[r - 1]?.zone === zone ? rings[r - 1] ?? ring : ring, after = rings[r + 1]?.zone === zone ? rings[r + 1] ?? ring : ring;
    const flare = (after.width - before.width) / Math.max(1e-4, Math.abs(after.back - before.back));
    for (const { a, striped } of round) {
      const cos = Math.cos(a), sin = Math.sin(a);
      p.set(cos * (width - half) + Math.sign(cos) * half, -back, sin * depth);
      n.set(cos / (width - half), 0, sin / depth).normalize();
      n.y = r === 0 ? 1 : clamp(flare, -1.5, 1.5);
      if (skin && on !== undefined) {
        for (let i = 0; i < 12; i++) {
          const d = skin(p.x, p.y, p.z) - on;
          p.x -= d * n.x;
          p.z -= d * n.z;
        }
        slopeAt(n, skin, p);
      }
      const twist = zone === sleeve ? 1 + 0.05 * Math.sin(a * 3 + back * 60) : 1;
      out.add(p, n.normalize(), striped && stripes && zone === sleeve ? stripe : zone, light * twist, (weights) => {
        const elbow = smoothstep(back, FOREARM_M - 0.045, FOREARM_M + 0.045);
        weights[FOREARM] = 1 - elbow;
        weights[UPPER_ARM] = elbow;
      });
    }
  });
  const across = round.length;
  for (let r = 0; r + 1 < rings.length; r++) for (let i = 0; i < across; i++) {
    const a = first + r * across + i, b = first + r * across + (i + 1) % across;
    out.index.push(a, b, a + across, b, b + across, a + across);
  }
}

/** The right glove and sleeve in the drawn pose: fingers fanned, the arm straight back along -Y. */
function* makeShape(): Steps<HandShape> {
  const out = new Corners();
  const digits = chains();
  const skin: Distance = (x, y, z) => handDistance(digits, x, y, z);
  /** The triangles made since the last part. */
  const part = () => Uint32Array.from(out.index.splice(0));
  yield* addHand(out, digits, skin);
  const hand = part();
  for (const plate of handPlates(digits)) {
    addPlate(out, skin, plate);
    yield;
  }
  for (const plate of CUFF_PLATES) addPlate(out, cuffDistance, plate);
  yield;
  addTube(out, gloveRings(), true);
  const glove = part();
  yield;
  for (const plate of nailPlates(digits)) addPlate(out, skin, plate);
  const nails = part();
  yield;
  addTube(out, clothRings(), false);
  const cloth = part();
  addTube(out, bareRings(), false, skin);
  yield;
  return {
    position: Float32Array.from(out.position), normal: Float32Array.from(out.normal),
    skinIndex: Uint16Array.from(out.skinIndex), skinWeight: Float32Array.from(out.skinWeight),
    zone: Uint8Array.from(out.zone), grip: Float32Array.from(out.grip), joint: Float32Array.from(out.joint), shade: Float32Array.from(out.shade), parts: { hand, glove, nails, cloth, arm: part() },
  };
}

let built: HandShape | null = null;
let making: Steps<HandShape> | null = null;

/**
 * The shape of every pair of hands on this page, worked out once. Null while
 * it isn't finished: each call goes on with it while `more` gives time.
 */
export function handShapeWithin(more: () => boolean): HandShape | null {
  while (!built && more()) {
    making ??= makeShape();
    const step = making.next();
    if (!step.done) continue;
    built = step.value;
    making = null;
  }
  return built;
}
