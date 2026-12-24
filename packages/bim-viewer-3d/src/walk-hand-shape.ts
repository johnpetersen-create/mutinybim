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
  { at: [-0.0285, 0.091, 0.001], bones: [0.043, 0.025, 0.015], radii: [0.0098, 0.0092, 0.0085, 0.0074], fan: 0.2 },
  { at: [-0.0095, 0.094, 0.003], bones: [0.046, 0.029, 0.014], radii: [0.01, 0.0095, 0.0087, 0.0076], fan: 0.045 },
  { at: [0.0095, 0.091, 0.002], bones: [0.043, 0.028, 0.0145], radii: [0.0097, 0.0091, 0.0083, 0.0073], fan: -0.11 },
  { at: [0.0275, 0.083, -0.001], bones: [0.035, 0.02, 0.013], radii: [0.0088, 0.0081, 0.0074, 0.0065], fan: -0.29 },
];
export const THUMB = { at: [-0.021, 0.022, -0.008], bones: [0.044, 0.032, 0.02], radii: [0.0145, 0.0118, 0.0106, 0.0088], fan: 0.82, forward: 0.4 } as const;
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

interface Chain {
  readonly tubes: readonly Tube[];
  readonly at: THREE.Vector3;
  readonly along: THREE.Vector3;
  readonly bones: readonly [number, number, number];
  readonly bone: number;
}

function chains(): readonly Chain[] {
  const make = (at: THREE.Vector3, along: THREE.Vector3, { bones, radii }: Pick<Digit, "bones" | "radii">, bone: number): Chain => {
    let s = 0;
    const tubes = bones.map((length, i) => {
      const a = at.clone().addScaledVector(along, s);
      s += length;
      return { a, b: at.clone().addScaledVector(along, s), from: radii[i] ?? 0, to: radii[i + 1] ?? 0 };
    });
    return { tubes, at, along, bones, bone };
  };
  const thumb = thumbFrame(new THREE.Matrix4(), THUMB.fan, THUMB.forward);
  return [
    make(new THREE.Vector3(...THUMB.at), new THREE.Vector3().setFromMatrixColumn(thumb, 1), THUMB, THUMB_BONE),
    ...FINGERS.map((f, i) => make(new THREE.Vector3(...f.at), new THREE.Vector3(-Math.sin(f.fan), Math.cos(f.fan), 0), f, fingerBone(i))),
  ];
}

/** Everything of the hand but its digits. */
const PALM_TUBES: readonly Tube[] = [
  tube([-0.011, 0.012, 0], [-0.027, 0.086, 0], 0.0145, 0.0122),
  tube([-0.004, 0.012, 0.001], [-0.0095, 0.088, 0.002], 0.0145, 0.0126),
  tube([0.004, 0.012, 0], [0.0095, 0.086, 0.001], 0.0145, 0.0122),
  tube([0.011, 0.012, -0.002], [0.0265, 0.077, -0.002], 0.0145, 0.0112),
  // The heel of the hand, below the little finger and below the thumb.
  tube([0.017, 0.018, -0.006], [0.026, 0.05, -0.006], 0.0125, 0.0105),
  tube([-0.014, 0.018, -0.006], [-0.024, 0.045, -0.009], 0.013, 0.0125),
];
const WRIST_TUBES: readonly Tube[] = [tube([-0.012, -0.055, 0], [-0.0105, 0.012, 0], 0.0185, 0.0165), tube([0.012, -0.055, 0], [0.0105, 0.012, 0], 0.0185, 0.0165)];

function handDistance(digits: readonly Chain[], x: number, y: number, z: number): number {
  let palm = Infinity;
  for (const t of WRIST_TUBES) palm = Math.min(palm, palm === Infinity ? toTube(t, x, y, z) : blend(palm, toTube(t, x, y, z), 0.012));
  for (const t of PALM_TUBES) palm = blend(palm, toTube(t, x, y, z), 0.01);
  let fingers = Infinity;
  digits.forEach(({ tubes }, i) => {
    if (i === 0) return;
    let finger = Infinity;
    for (const t of tubes) finger = Math.min(finger, toTube(t, x, y, z));
    fingers = Math.min(fingers, finger);
  });
  let thumb = Infinity;
  for (const t of digits[0]?.tubes ?? []) thumb = Math.min(thumb, toTube(t, x, y, z));
  return blend(blend(palm, fingers, 0.007), thumb, 0.011);
}

/** One closed surface around everything `distance` says is inside: a point in each cell the surface crosses, joined to its neighbours (surface nets). */
function surface(min: THREE.Vector3, max: THREE.Vector3, cell: number, distance: (x: number, y: number, z: number) => number): { readonly points: number[]; readonly faces: number[] } {
  const nx = Math.ceil((max.x - min.x) / cell) + 1, ny = Math.ceil((max.y - min.y) / cell) + 1, nz = Math.ceil((max.z - min.z) / cell) + 1;
  const field = new Float32Array(nx * ny * nz);
  // A block whose middle is further from the surface than its corners are from that middle has none of it.
  const BLOCK = 4, clear = (BLOCK / 2) * cell * Math.sqrt(3) + 0.003;
  for (let k0 = 0; k0 < nz; k0 += BLOCK) for (let j0 = 0; j0 < ny; j0 += BLOCK) for (let l0 = 0; l0 < nx; l0 += BLOCK) {
    const half = (BLOCK - 1) / 2;
    const middle = distance(min.x + (l0 + half) * cell, min.y + (j0 + half) * cell, min.z + (k0 + half) * cell);
    const all = Math.abs(middle) > clear;
    for (let k = k0; k < Math.min(k0 + BLOCK, nz); k++) for (let j = j0; j < Math.min(j0 + BLOCK, ny); j++) for (let l = l0; l < Math.min(l0 + BLOCK, nx); l++) {
      field[l + nx * (j + ny * k)] = all ? middle : distance(min.x + l * cell, min.y + j * cell, min.z + k * cell);
    }
  }
  const steps = [1, nx, nx * ny] as const;
  const corners = [0, 1, 2, 3, 4, 5, 6, 7].map((c) => (c & 1) * steps[0] + ((c >> 1) & 1) * steps[1] + (c >> 2) * steps[2]);
  const edges = [0, 1, 2, 3, 4, 5, 6, 7].flatMap((c) => [1, 2, 4].filter((d) => !(c & d)).map((d) => [c, c | d] as const));
  const vertex = new Int32Array(field.length).fill(-1);
  const points: number[] = [];
  const faces: number[] = [];
  for (let k = 0; k < nz - 1; k++) for (let j = 0; j < ny - 1; j++) for (let l = 0; l < nx - 1; l++) {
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
    if (count === 0) continue;
    vertex[at] = points.length / 3;
    points.push(min.x + (l + x / count) * cell, min.y + (j + y / count) * cell, min.z + (k + z / count) * cell);
    if (l === 0 || j === 0 || k === 0) continue;
    for (let axis = 0; axis < 3; axis++) {
      const inside = (field[at] ?? 0) < 0;
      if (inside === (field[at + (steps[axis] ?? 0)] ?? 0) < 0) continue;
      const u = steps[(axis + 1) % 3] ?? 0, v = steps[(axis + 2) % 3] ?? 0;
      const quad = [vertex[at] ?? 0, vertex[at - u] ?? 0, vertex[at - u - v] ?? 0, vertex[at - v] ?? 0];
      if (!inside) quad.reverse();
      const [a = 0, b = 0, c = 0, d = 0] = quad;
      faces.push(a, b, c, a, c, d);
    }
  }
  return { points, faces };
}

/** What a corner is made of, on the glove and then on the arm. */
export const HAND_ZONES = { fabric: 0, panel: 1, ink: 2, seam: 3, rubber: 4, silver: 5, trim: 6, sleeve: 7, stripe: 8 } as const;
export type HandZone = (typeof HAND_ZONES)[keyof typeof HAND_ZONES];

export interface HandShape {
  readonly position: Float32Array;
  readonly normal: Float32Array;
  readonly skinIndex: Uint16Array;
  readonly skinWeight: Float32Array;
  readonly zone: Uint8Array;
  /** 0 on the back of the hand, 1 on the palm side. */
  readonly palm: Float32Array;
  /** How light each corner is beside its colour. */
  readonly shade: Float32Array;
  readonly index: Uint32Array;
}

const CELL_M = 0.0027;
/** Each finger bone is a piece of its own, from the knuckle out. The thumb is fabric as far as its first joint. */
const FINGER_ZONES = [HAND_ZONES.rubber, HAND_ZONES.ink, HAND_ZONES.seam] as const;
/** How far up each digit its first piece starts. */
const FINGER_FROM = 0.006, THUMB_FROM = 0.014;
const THUMB_ZONES = [HAND_ZONES.fabric, HAND_ZONES.rubber, HAND_ZONES.seam] as const;

/** Corners being gathered, with the bones each follows. */
class Corners {
  readonly position: number[] = [];
  readonly normal: number[] = [];
  readonly skinIndex: number[] = [];
  readonly skinWeight: number[] = [];
  readonly zone: number[] = [];
  readonly palm: number[] = [];
  readonly shade: number[] = [];
  readonly index: number[] = [];
  private readonly weights = new Float32Array(BONES);

  add(p: THREE.Vector3, n: THREE.Vector3, zone: HandZone, shade: number, follow: (weights: Float32Array) => void): number {
    this.position.push(p.x, p.y, p.z);
    this.normal.push(n.x, n.y, n.z);
    this.zone.push(zone);
    this.palm.push(0);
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

/** A corner within half a cell of where a digit's colour changes moves along the digit onto that line, so the edge runs straight. */
function alignToJoints(digits: readonly Chain[], p: THREE.Vector3): void {
  digits.forEach(({ tubes, at, along, bones }, d) => {
    if (Math.min(...tubes.map((t) => toTube(t, p.x, p.y, p.z))) > 0.0005) return;
    const s = (p.x - at.x) * along.x + (p.y - at.y) * along.y + (p.z - at.z) * along.z;
    for (const edge of [d === 0 ? THUMB_FROM : FINGER_FROM, bones[0], bones[0] + bones[1]]) {
      if (Math.abs(s - edge) < CELL_M / 2) p.addScaledVector(along, edge - s);
    }
  });
}

/** The glove itself. Fingers fan out here, so each has a surface of its own before the bones bring them together. */
function addHand(out: Corners, digits: readonly Chain[], distance: Distance): void {
  const { points, faces } = surface(new THREE.Vector3(-0.108, -0.052, -0.066), new THREE.Vector3(0.068, 0.2, 0.026), CELL_M, distance);
  const p = new THREE.Vector3(), n = new THREE.Vector3();
  const slope = () => {
    const e = 0.0006, d = distance(p.x, p.y, p.z);
    return n.set(distance(p.x + e, p.y, p.z) - d, distance(p.x, p.y + e, p.z) - d, distance(p.x, p.y, p.z + e) - d).normalize();
  };
  const near = digits.map(() => 0);
  const first = out.zone.length;
  for (let i = 0; i < points.length; i += 3) {
    p.set(points[i] ?? 0, points[i + 1] ?? 0, points[i + 2] ?? 0);
    p.addScaledVector(slope(), -distance(p.x, p.y, p.z));
    alignToJoints(digits, p);
    slope();
    // Skin that something else is close in front of is darker: between the fingers, in the crook of the thumb.
    const open = clamp(distance(p.x + n.x * 0.009, p.y + n.y * 0.009, p.z + n.z * 0.009) / 0.009, 0, 1);
    let shade = lerp(0.55, 1, open);
    let total = 0;
    let zone: HandZone = HAND_ZONES.fabric;
    digits.forEach(({ tubes }, d) => {
      const away = Math.min(...tubes.map((t) => toTube(t, p.x, p.y, p.z)));
      total += near[d] = Math.exp(-Math.max(away, 0) / 0.004);
    });
    const add = out.add(p, n, HAND_ZONES.fabric, 1, (weights) => {
      const wrist = smoothstep(p.y, -0.022, 0.01);
      weights[FOREARM] = 1 - wrist;
      digits.forEach(({ at, along, bones, bone }, d) => {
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
        // Corners on a line between two pieces belong to the outer one.
        const on = s + CELL_M / 4;
        if (on > (d === 0 ? THUMB_FROM : FINGER_FROM)) zone = (d === 0 ? THUMB_ZONES : FINGER_ZONES)[on < bones[0] ? 0 : on < bones[0] + bones[1] ? 1 : 2];
        // Creases where the digit bends.
        for (const joint of [bones[0], bones[0] + bones[1]]) shade *= 1 - 0.09 * Math.exp(-(((s - joint) / 0.0022) ** 2));
      });
      if (total < 1e-6) weights[PALM] = wrist;
    });
    out.zone[add] = zone;
    out.palm[add] = smoothstep(-n.z, -0.05, 0.45);
    out.shade[add] = shade;
  }
  for (const f of faces) out.index.push(first + f);
}

type Distance = (x: number, y: number, z: number) => number;
const { fabric, panel, ink, seam, rubber, silver, trim, sleeve, stripe } = HAND_ZONES;

/** A pad lying on a surface: its middle, which way its width and height run, its size, and how far it stands up. */
interface Plate {
  readonly at: readonly [number, number, number];
  readonly x: THREE.Vector3;
  readonly y: THREE.Vector3;
  readonly size: readonly [number, number];
  readonly rise: number;
  readonly zone: HandZone;
  readonly bone: number;
}

/** Rings of a plate from the rim in: how many bevels in, what share of its rise, and how much of what is left of its size. The last ones close it. */
const PLATE_RINGS = [[0, -0.6, 1], [0, 0.45, 1], [0.35, 0.85, 1], [1, 1, 1], [1.3, 1, 1], [1.3, 1, 0.6], [1.3, 1, 0.2]] as const;
const PLATE_SIDES = 20;

/** One plate, bent to what is under it, with a rounded outline and a soft bevel. It follows one bone, so it never stretches. */
function addPlate(out: Corners, distance: Distance, { at, x, y, size, rise, zone, bone }: Plate): void {
  const z = new THREE.Vector3().crossVectors(x, y).normalize();
  const bevel = Math.min(size[0], size[1]) * 0.16;
  const p = new THREE.Vector3(), n = new THREE.Vector3();
  const position: number[] = [], index: number[] = [];
  for (const [inset, up, share] of PLATE_RINGS) {
    const w = (size[0] / 2 - inset * bevel) * share, h = (size[1] / 2 - inset * bevel) * share;
    for (let i = 0; i < PLATE_SIDES; i++) {
      // A square with well rounded corners.
      const a = ((i + 0.5) / PLATE_SIDES) * Math.PI * 2, c = Math.cos(a), s = Math.sin(a);
      p.set(...at).addScaledVector(x, Math.sign(c) * Math.sqrt(Math.abs(c)) * w).addScaledVector(y, Math.sign(s) * Math.sqrt(Math.abs(s)) * h).addScaledVector(z, 0.03);
      // Down onto the surface, and no further than its middle where a plate hangs over an edge.
      for (let step = 0, left = 0.03; step < 24 && left > 0; step++) {
        const d = Math.min(distance(p.x, p.y, p.z), left);
        if (d < 1e-5) break;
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
  for (let i = 0; i < normal.count; i++) {
    const ring = Math.floor(i / PLATE_SIDES);
    out.add(p.fromArray(position, i * 3), n.fromBufferAttribute(normal, i), zone, ring === 0 ? 0.5 : ring === 1 ? 0.8 : 1, (weights) => { weights[bone] = 1; });
  }
  for (const i of index) out.index.push(first + i);
  shape.dispose();
}

const ACROSS = new THREE.Vector3(1, 0, 0), ALONG = new THREE.Vector3(0, 1, 0);

/** What is moulded onto the back of the glove: a panel, a guard over each knuckle and a pad along each finger. */
function handPlates(digits: readonly Chain[]): readonly Plate[] {
  const out: Plate[] = [{ at: [0.0005, 0.044, 0], x: ACROSS, y: ALONG, size: [0.057, 0.043], rise: 0.0032, zone: panel, bone: PALM }];
  for (const [i, { at, along, bones, bone }] of digits.slice(1).entries()) {
    const x = new THREE.Vector3(along.y, -along.x, 0), width = 2 * (FINGERS[i]?.radii[0] ?? 0);
    const on = (s: number) => [at.x + along.x * s, at.y + along.y * s, 0] as const;
    out.push({ at: on(-0.0095), x, y: along, size: [width * 0.98, 0.0165], rise: 0.0034, zone: silver, bone: PALM });
    out.push({ at: on(bones[0] * 0.52), x, y: along, size: [width * 0.74, bones[0] * 0.52], rise: 0.0018, zone: fabric, bone });
  }
  return out;
}

/** Half the width and half the depth of the cuff. */
const CUFF = [0.0385, 0.0318] as const;
const cuffDistance: Distance = (x, _y, z) => (Math.hypot(x / CUFF[0], z / CUFF[1]) - 1) * CUFF[1];
/** A tab on the back of the cuff with three slanted bars on it. */
const CUFF_PLATES: readonly Plate[] = [
  { at: [-0.004, -0.027, 0], x: ACROSS, y: ALONG, size: [0.03, 0.022], rise: 0.0026, zone: rubber, bone: FOREARM },
  ...[-1, 0, 1].map((i): Plate => ({
    at: [-0.004 + i * 0.0068, -0.027, 0], x: new THREE.Vector3(Math.cos(0.36), -Math.sin(0.36), 0), y: new THREE.Vector3(Math.sin(0.36), Math.cos(0.36), 0),
    size: [0.0032, 0.0125], rise: 0.0042, zone: silver, bone: FOREARM,
  })),
];

/** One ring round the arm: how far back from the wrist, half its width and depth, how light it is, and what it is made of. */
interface Ring {
  readonly back: number;
  readonly width: number;
  readonly depth: number;
  readonly light: number;
  readonly zone: HandZone;
}

/** The cuff and the sleeve: a tapering tube round each arm bone, a neon band round the cuff and a stripe down the arm. */
function addSleeve(out: Corners): void {
  const cuff = (back: number, proud: number, light: number, zone: HandZone): Ring => ({ back, width: CUFF[0] + proud, depth: CUFF[1] + proud, light, zone });
  // Two rings at one place where the material changes, so the edge between them is sharp.
  const rings: Ring[] = [
    // Its mouth closes on the wrist inside it.
    { back: 0.014, width: 0.027, depth: 0.016, light: 0.3, zone: ink }, cuff(0.008, -0.007, 0.45, ink), cuff(0.0065, -0.003, 0.8, ink), cuff(0.0085, 0, 1.05, ink), cuff(0.041, 0, 1, ink),
    cuff(0.041, 0, 1, trim), cuff(0.042, 0.0012, 1, trim), cuff(0.0465, 0.0012, 1, trim), cuff(0.0475, 0, 0.9, trim),
    cuff(0.0475, 0.0004, 0.8, seam), cuff(0.049, 0.002, 1, seam), cuff(0.056, 0.002, 1, seam), cuff(0.0575, 0, 0.7, seam), cuff(0.0585, -0.0022, 0.5, seam),
  ];
  const STEPS = 26, FROM = 0.0585;
  for (let i = 0; i <= STEPS; i++) {
    const t = i / STEPS;
    const fold = (Math.sin(t * 37 + 2 * Math.sin(t * 9)) * 0.0006 + Math.sin(t * 13 + 1) * 0.0009) * Math.min(1, t * 8);
    const swell = Math.sin(Math.PI * Math.min(1, t * 1.25)) * 0.006 + fold;
    rings.push({ back: FROM + t * (FOREARM_M - FROM + 0.045), width: 0.0363 + 0.0097 * t + swell, depth: 0.0296 + 0.0136 * t + swell, light: i === 0 ? 0.55 : 0.94 + fold * 60, zone: sleeve });
  }
  // The upper arm carries on past the elbow to the shoulder.
  rings.push({ back: FOREARM_M + UPPER_ARM_M, width: 0.052, depth: 0.048, light: 0.9, zone: sleeve });
  // Round the arm from the little finger's side over the back. The stripe's edges are doubled to keep them sharp.
  const STRIPE = [0.55, 1.05] as const, REST = 26;
  const round: { readonly a: number; readonly striped: boolean }[] = [];
  for (let i = 0; i <= 3; i++) round.push({ a: lerp(...STRIPE, i / 3), striped: true });
  for (let i = 0; i <= REST; i++) round.push({ a: lerp(STRIPE[1], Math.PI * 2 + STRIPE[0], i / REST), striped: false });
  const p = new THREE.Vector3(), n = new THREE.Vector3();
  const first = out.zone.length;
  rings.forEach((ring, r) => {
    const { back, width, depth, light, zone } = ring;
    // The slope of the ring's own material, not of the one it meets.
    const before = rings[r - 1]?.zone === zone ? rings[r - 1] ?? ring : ring, after = rings[r + 1]?.zone === zone ? rings[r + 1] ?? ring : ring;
    const flare = (after.width - before.width) / Math.max(1e-4, Math.abs(after.back - before.back));
    for (const { a, striped } of round) {
      const cos = Math.cos(a), sin = Math.sin(a);
      p.set(cos * width, -back, sin * depth);
      n.set(cos / width, 0, sin / depth).normalize();
      n.y = r === 0 ? 1 : clamp(flare, -1.5, 1.5);
      const twist = zone === sleeve ? 1 + 0.05 * Math.sin(a * 3 + back * 60) : 1;
      out.add(p, n.normalize(), striped && zone === sleeve ? stripe : zone, light * twist, (weights) => {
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

let built: HandShape | null = null;

/** The right glove and sleeve in the drawn pose: fingers fanned, the arm straight back along -Y. Worked out once. */
export function handShape(): HandShape {
  if (built) return built;
  const out = new Corners();
  const digits = chains();
  const skin: Distance = (x, y, z) => handDistance(digits, x, y, z);
  addHand(out, digits, skin);
  for (const plate of handPlates(digits)) addPlate(out, skin, plate);
  for (const plate of CUFF_PLATES) addPlate(out, cuffDistance, plate);
  addSleeve(out);
  return (built = {
    position: Float32Array.from(out.position), normal: Float32Array.from(out.normal),
    skinIndex: Uint16Array.from(out.skinIndex), skinWeight: Float32Array.from(out.skinWeight),
    zone: Uint8Array.from(out.zone), palm: Float32Array.from(out.palm), shade: Float32Array.from(out.shade), index: Uint32Array.from(out.index),
  });
}
