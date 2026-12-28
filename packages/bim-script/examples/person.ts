/**
 * A person in work clothes to wear while walking with others, or to stand in
 * a model: a simple, friendly face with lids that close, gloved hands that
 * grip, and clothes with folds. Everybody here is made up.
 *
 * Nothing in the kit knows what a person is. Every surface is a `skin`:
 * rings of points worked out below, which follow the bodies nearest them.
 * Change `FACE`, `LOOK` or a table of rings to make someone else.
 *
 * Run it: `npm run example -- person`. Then press W in 3D and choose the
 * person under Avatar.
 */
import { building, defineScript, equipment, parts, units, type PartBuilder, type PartSkinPatch, type PartSkinRing } from "@permitzip/bim-script";

const mm = units.mm;
type Point = readonly [x: number, y: number, z: number];

/** What everything is made of. A shirt of another colour is one word here. */
const LOOK = {
  skin: "#c98f6f", mouth: "#8c4f40", hair: "#3a281e", lash: "#2a1d17",
  white: "#e9e3dc", glint: "#ffffff", iris: "#5d4426", irisEdge: "#2a1c10", pupil: "#070606",
  shirt: "#3f5a7a", seam: "#c7b48c", trousers: "#8a7350", trouserSeam: "#5f4c33", belt: "#3a2a1d", brass: "#a98a4c",
  vest: "#e8641b", trim: "#b34a12", band: "#d9dcd6", tape: "#d7e23a", boot: "#6b472b", sole: "#1d1c1b", lace: "#c9b184",
  glove: "#34393d", palm: "#8d9296", knuckle: "#c9591d", hat: "#f0efe9", steel: "#9a9da0", grip: "#1f2c3d",
} as const;

/** The shirt's cloth is painted, not one plain colour: `cloth` says how. */
const SHIRT = "part.shirt";

// ------------------------------------------------------------------ sums

const clamp = (v: number, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const smooth = (a: number, b: number, v: number) => {
  const t = clamp((v - a) / (b - a));
  return t * t * (3 - 2 * t);
};
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
/** 1 at c, falling away over s either side. */
const bump = (v: number, c: number, s: number) => Math.exp(-(((v - c) / s) ** 2) / 2);
const tenth = (v: number) => Math.round(v * 10) / 10 + 0;
const add = (a: Point, b: Point, k = 1): Point => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
const unit = (a: Point): Point => {
  const l = Math.hypot(...a) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};
const cross = (a: Point, b: Point): Point => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const count = <T>(n: number, make: (i: number) => T): T[] => Array.from({ length: n }, (_, i) => make(i));
/** Rows of numbers read between: `at` runs along the first column. */
function table<const N extends number>(rows: readonly (readonly number[])[], columns: N) {
  return (at: number): number[] => {
    const i = clamp(rows.findIndex((r) => r[0]! >= at) - 1, 0, rows.length - 2);
    const [p0, a, b, p1] = [rows[Math.max(0, i - 1)]!, rows[i]!, rows[i + 1]!, rows[Math.min(rows.length - 1, i + 2)]!];
    const t = clamp((at - a[0]!) / (b[0]! - a[0]!));
    return count(columns, (k) => {
      const c = k + 1;
      const slope = (l: readonly number[], h: readonly number[]) => ((h[c]! - l[c]!) / (h[0]! - l[0]! || 1)) * (b[0]! - a[0]!);
      const [m0, m1] = [slope(p0, b), slope(a, p1)];
      return (2 * t ** 3 - 3 * t ** 2 + 1) * a[c]! + (t ** 3 - 2 * t ** 2 + t) * m0 + (3 * t ** 2 - 2 * t ** 3) * b[c]! + (t ** 3 - t ** 2) * m1;
    });
  };
}
const ring = (points: readonly Point[], more: Pick<PartSkinRing, "follow" | "sharp"> = {}): PartSkinRing => ({ points: points.map((p) => p.map(tenth) as unknown as Point), ...more });

// ------------------------------------------------------------------ face

/** Where the head turns on the neck. */
const HEAD_AT: Point = [-8, 0, 1590];
const EYE = { x: 65.5, y: 32, z: 1669, r: 14 } as const;
/** What makes a face this one's. A simple, friendly face on purpose: few shapes, all of them smooth. Millimetres. */
const FACE = { noseTop: 1674, noseTip: 1627, noseOut: 17, noseWide: 9.5, cheek: 3, socket: 5.5, brow: 2.5, chin: 3, mouth: 21, smile: 4.5 } as const;

/** How far round each column of points is, 0 at the front to 1 at the back: close together at the nose. */
const ACROSS = [0, 0.014, 0.028, 0.044, 0.064, 0.09, 0.12, 0.155, 0.195, 0.24, 0.29, 0.35, 0.42, 0.5, 0.58, 0.66, 0.74, 0.82, 0.9, 0.955, 1] as const;
/** Up the neck and head: height at the side, height and distance out at the front, the same at the back, half the width, where the side is, and how square the front is. */
const HEAD: readonly (readonly number[])[] = [
  [1470, 1452, 20, 1490, -82, 66, -30, 2],
  [1500, 1480, 36, 1520, -84, 60, -26, 2],
  [1528, 1512, 40, 1545, -78, 53, -22, 2],
  [1548, 1536, 43, 1565, -75, 51, -20, 2],
  [1562, 1549, 50, 1580, -75, 50, -16, 2],
  [1571, 1553, 64, 1592, -78, 51, -10, 2],
  [1579, 1557, 74, 1602, -82, 53, -4, 2],
  [1588, 1564, 81, 1611, -87, 56.5, 0, 2.05],
  [1597, 1573, 84, 1621, -92, 59.5, 2, 2.1],
  [1606, 1582, 85, 1630, -96, 62, 4, 2.15],
  [1614, 1591, 86, 1638, -99, 64, 5, 2.2],
  [1621, 1599, 86.5, 1645, -101, 65.5, 5, 2.2],
  [1628, 1606, 86.5, 1651, -103, 67, 5, 2.2],
  [1634, 1612, 86, 1656, -104.5, 68, 5, 2.2],
  [1639, 1617, 86, 1660, -105, 69, 5, 2.2],
  [1644, 1622, 85.5, 1664, -106, 70, 5, 2.2],
  [1650, 1628, 85.5, 1669, -106.5, 71, 4, 2.2],
  [1656, 1635, 85.5, 1674, -107, 72, 3, 2.2],
  [1663, 1643, 85.5, 1680, -107, 72.8, 2, 2.2],
  [1670, 1652, 86, 1686, -107, 73.5, 1, 2.2],
  [1678, 1662, 86.5, 1693, -107, 74.2, 0, 2.2],
  [1687, 1673, 87.5, 1701, -106, 75, -1, 2.2],
  [1696, 1684, 89, 1708, -105, 75.8, -3, 2.2],
  [1706, 1696, 90.5, 1716, -103.5, 76.5, -5, 2.2],
  [1718, 1710, 91, 1726, -100, 76.5, -6, 2.2],
  [1730, 1725, 88.5, 1736, -95, 75.5, -7, 2.15],
  [1745, 1741, 81, 1748, -86, 71, -9, 2.1],
  [1758, 1757, 66, 1760, -72, 61, -10, 2],
  [1770, 1770, 43, 1770, -52, 43, -11, 2],
  [1777, 1777, 17, 1777, -30, 20, -11, 2],
  [1779, 1779, -11, 1779, -11, 0, -11, 2],
];
const headAt = table(HEAD, 7);

/** The left side of the head, at a height by its side and a share of the way round. */
function headPoint(height: number, across: number): Point {
  const [zf, xf, zb, xb, half, xs, square] = headAt(height) as [number, number, number, number, number, number, number];
  const [c, s] = [Math.cos(across * Math.PI), Math.max(0, Math.sin(across * Math.PI))];
  const front = c >= 0;
  const power = 2 / (front ? square : 2);
  const y = half * s ** power;
  const z = height + ((front ? zf : zb) - height) * Math.abs(c) ** 1.6;
  let x = xs + (front ? xf - xs : xs - xb) * Math.sign(c) * Math.abs(c) ** power;
  if (front) {
    // The nose stands out more and more down to its tip, and rounds in under it.
    const down = clamp((FACE.noseTop - z) / (FACE.noseTop - FACE.noseTip));
    const under = smooth(FACE.noseTip - 15, FACE.noseTip - 2, z);
    x += FACE.noseOut * down ** 1.5 * under * Math.exp(-((y / mix(6.5, FACE.noseWide, down)) ** 2));
    x += 3.5 * bump(y, 10, 4) * bump(z, FACE.noseTip - 4, 5);
    x += FACE.cheek * bump(y, 38, 14) * bump(z, 1627, 14) + FACE.brow * bump(y, 24, 20) * bump(z, 1691, 8) + FACE.chin * bump(y, 0, 15) * bump(z, 1567, 9);
    x -= FACE.socket * bump(y, EYE.y - 2, 13) * bump(z, EYE.z + 4, 8.5);
    // Lips are a soft swell on either side of the mouth, and a dip below them.
    x += 2.5 * bump(y, 0, 17) * bump(z, 1599, 8) + 2 * bump(y, 0, 10) * bump(z, 1591.5, 3.5) - 1.5 * bump(y, 0, 14) * bump(z, 1582, 4.5);
  }
  return [x, y, z];
}

/** The same half way along a line until `value` is what is wanted. */
function sought(low: number, high: number, wanted: number, value: (v: number) => number): number {
  let [a, b] = [low, high];
  for (let i = 0; i < 18; i++) {
    const m = (a + b) / 2;
    if (value(m) < wanted) a = m;
    else b = m;
  }
  return (a + b) / 2;
}
/** On the face, so far to the left and so high, standing out by `off`. */
function onFace(y: number, z: number, off: number): Point {
  const round = (h: number) => sought(0, 0.5, Math.abs(y), (t) => headPoint(h, t)[1]);
  const h = sought(1548, 1740, z, (v) => headPoint(v, round(v))[2]);
  return [headPoint(h, round(h))[0] + off, y, z];
}

/** A whole loop from its left half: front, round the left to the back, and home by the right. */
const loop = (half: readonly Point[]): Point[] => [...half, ...half.slice(1, -1).reverse().map(([x, y, z]): Point => [x, -y, z])];

function head(): PartSkinPatch {
  // Below the jaw the neck bends between the chest and the head.
  const neck: readonly Record<string, number>[] = [{ chest: 1 }, { chest: 0.8, neck: 0.2 }, { chest: 0.4, neck: 0.6 }, { chest: 0.15, neck: 0.6, head: 0.25 }, { chest: 0.05, neck: 0.35, head: 0.6 }];
  return {
    material: LOOK.skin, ends: "open",
    rings: HEAD.map(([height = 0], r) => ring(loop(ACROSS.map((a) => headPoint(height, a))), { follow: neck[r] ?? "head" })),
  };
}

const LEFT_TO_RIGHT = { across: "y" } as const;

/** An eye: its white, a coloured ring with a dark edge, a pupil, and a glint. */
function eyeball(): PartSkinPatch[] {
  const rows = [180, 140, 105, 75, 50, 36, 29, 26, 18, 12, 10.5, 5, 0];
  const on = (deg: number, up: number, out: number): Point => {
    const [a, b] = [(deg * Math.PI) / 180, (up * Math.PI) / 180];
    return [EYE.x + Math.cos(a) * Math.cos(b) * (EYE.r + out), EYE.y + Math.sin(a) * (EYE.r + out), EYE.z + Math.cos(a) * Math.sin(b) * (EYE.r + out)];
  };
  return [{
    around: 20, material: LOOK.white,
    rings: rows.map((deg) => {
      const a = (deg * Math.PI) / 180;
      return { at: [mm(tenth(EYE.x + Math.cos(a) * EYE.r)), mm(EYE.y), mm(EYE.z)], radius: mm(deg % 180 === 0 ? 0 : tenth(Math.sin(a) * EYE.r)), facing: [1, 0, 0], follow: "eye_l" } as const;
    }),
    materials: [{ material: LOOK.irisEdge, rings: [6, 7] }, { material: LOOK.iris, rings: [7, 10] }, { material: LOOK.pupil, rings: [10, 12] }],
  }, {
    around: 8, material: LOOK.glint,
    rings: ([[-0.6, 1.5], [0.35, 1.3], [0.5, 0]] as const).map(([out, radius]) => ({ at: on(-5, 10, out).map((v) => mm(tenth(v))) as unknown as Point, radius: mm(radius), facing: [1, 0, 0], follow: "eye_l" } as const)),
  }];
}

/** Lids are two shells on the eye, hinged at its corners. The upper one comes down over the top of the iris, so nobody stares, and closes. */
function lids(): PartSkinPatch[] {
  const n = 15;
  const shell = (edge: number, way: 1 | -1, follow: string, material: string): PartSkinPatch => ({
    sheet: true, material: LOOK.skin,
    rings: ([[0, 0.3], [0, 1.5], [5, 2.2], [16, 2], [34, 1.4], [58, 0.8], [90, 0.2]] as const).map(([on, out]) => ring(count(n, (i): Point => {
      const side = mix(-86, 86, i / (n - 1)) * (Math.PI / 180);
      const up = ((edge + on * way) * Math.PI) / 180;
      const far = EYE.r + out;
      return [EYE.x + Math.cos(side) * Math.cos(up) * far, EYE.y + Math.sin(side) * far, EYE.z + Math.cos(side) * Math.sin(up) * far];
    }), { follow })),
    materials: [{ material, rings: [0, 2] }],
  });
  return [shell(17, 1, "lids", LOOK.lash), shell(-23, -1, "head", LOOK.skin)];
}

/** A soft bar that lies on the face: along `line` from 0 to 1, so tall and so thick. */
function onSkin(material: string, line: (t: number) => readonly [y: number, z: number], tall: (t: number) => number, thick: number): PartSkinPatch {
  const n = 13;
  return {
    material, around: 8,
    rings: count(n, (i) => {
      const t = i / (n - 1);
      const [y, z] = line(t);
      const size = i === 0 || i === n - 1 ? 0 : tall(t);
      return { at: onFace(y, z, 0.2).map((v) => mm(tenth(v))) as unknown as Point, radius: mm(tenth(size ? thick : 0)), across: mm(tenth(size)), facing: [0, 1, 0], follow: "head" } as const;
    }),
  };
}

function brow(): PartSkinPatch {
  return onSkin(LOOK.hair, (t) => [mix(15, 49, t), 1689 + 5.5 * Math.sin(t * 2.4 + 0.2)], (t) => 2.8 * Math.sin(Math.PI * t ** 0.7) ** 0.5, 1.5);
}

/** A closed mouth with its corners up: one line that lies in the face. */
function mouth(): PartSkinPatch {
  return onSkin(LOOK.mouth, (t) => [(2 * t - 1) * FACE.mouth, 1597.5 + FACE.smile * (2 * t - 1) ** 2], (t) => 1.2 * Math.sin(Math.PI * t) ** 0.5, 0.7);
}

/** A plain round ear: a rim that turns over into a shallow dish. */
function ear(): PartSkinPatch {
  const out = unit([0.42, 0.9, 0]);
  const up = unit([-0.16, 0, 1]);
  const fore = cross(out, up);
  const at: Point = [-6, 70, 1658];
  // From the head out to the rim, over it, and in: how big, and how far out.
  const rows = [[0.62, -7], [0.8, 1], [0.96, 7], [1, 10.5], [0.94, 12.6], [0.82, 12], [0.68, 8.6], [0.45, 5.6], [0, 4.6]] as const;
  return {
    material: LOOK.skin, ends: "open",
    rings: rows.map(([size, off]) => ring(count(16, (i) => {
      const a = (i / 16) * 2 * Math.PI;
      const [c, s] = [Math.cos(a), Math.sin(a)];
      // A little narrower at the bottom, and flat to the head in front.
      const wide = 16 * (1 + 0.14 * s);
      return add(add(add(at, fore, c * wide * size), up, s * 26 * size), out, off * (1 - 0.6 * smooth(0, 1, c)));
    }), { follow: "head" })),
  };
}

/** Short hair below a hat: the scalp again, standing off, in broad locks. */
function hair(): PartSkinPatch {
  const n = 44;
  const from = 0.36;
  /** How low it comes, by the way round: a short sideburn, up over the ear, and down to the nape. */
  const edge = table([[0.36, 1697], [0.4, 1688], [0.43, 1672], [0.465, 1665], [0.485, 1672], [0.51, 1686], [0.55, 1693], [0.6, 1688], [0.64, 1670], [0.7, 1646], [0.78, 1630], [0.88, 1622], [1, 1620]], 1);
  const side = (k: number) => count(n + 1, (i): Point => {
    const t = mix(from, 1, i / n);
    const p = headPoint(mix(1724, edge(t)[0]!, k), t);
    const lock = 0.8 * Math.sin(i * 1.9);
    return add([p[0], i === n ? 0 : p[1], p[2]], unit([p[0] + 10, p[1], 0]), mix(6.5, 1.2, k ** 2) * smooth(from - 0.01, from + 0.04, t) + 0.4 + lock * (1 - k * 0.6));
  });
  return {
    sheet: true, material: LOOK.hair,
    rings: [0, 0.2, 0.45, 0.7, 0.9, 1].map((k) => {
      const left = side(k);
      return ring([...left, ...left.slice(0, -1).reverse().map(([x, y, z]): Point => [x, -y, z])], { follow: "head" });
    }),
  };
}

// ------------------------------------------------------------------ hat

function hat(): PartSkinPatch[] {
  const n = 48;
  const outline = (size: number, z: number, more: (a: number) => { out?: number; up?: number } = () => ({})) => ring(count(n, (i) => {
    const a = (i / n) * 2 * Math.PI;
    const { out = 0, up = 0 } = more(a);
    const [c, s] = [Math.cos(a), Math.sin(a)];
    return [-8 + c * (114 * size + out), s * (91 * size + out), z + up];
  }), { follow: "head" });
  const peak = (a: number) => Math.max(0, Math.cos(a)) ** 1.6;
  /** Three ribs over the top, front to back. */
  const ribs = (size: number) => (a: number) => {
    const y = Math.sin(a) * 91 * size;
    return { up: (4.4 * bump(y, 0, 6) + 3 * bump(Math.abs(y), 25, 4.5)) * smooth(0.98, 0.75, size) };
  };
  const brim = (drop: number, wide: number) => (a: number) => ({ out: wide + 36 * peak(a), up: -drop - 9 * peak(a) });
  return [
    {
      material: LOOK.hat, ends: "open",
      rings: [
        outline(0.93, 1716), outline(0.95, 1713), outline(1, 1709, brim(1, 5)), outline(1, 1709.5, brim(1.6, 9.5)), outline(1, 1712, brim(1.2, 10.8)), outline(1, 1714, brim(0, 9.4)), outline(1.005, 1717, brim(0, 4)), outline(1.005, 1721), outline(1, 1728),
        ...[0.985, 0.95, 0.885, 0.79, 0.66, 0.5, 0.33, 0.16].map((size) => outline(size, 1726 + 78 * Math.sqrt(1 - size * size), ribs(size))), outline(0, 1804, () => ({ up: 4.4 })),
      ],
    },
    { material: LOOK.grip, ends: "open", rings: [outline(0.9, 1705), outline(0.94, 1704), outline(0.94, 1722), outline(0.9, 1722)] },
  ];
}

// ------------------------------------------------------------------ hands

/**
 * A gloved hand hanging by a leg: thumb forward, palm in. The palm's lower rim is
 * shared by the four fingers, and the thumb grows from a hole in its side.
 */
function hand(): PartSkinPatch[] {
  const y0 = 262;
  const top = 868;
  /** Across the knuckles from the first finger to the last: the edges between fingers, and the middles. */
  const across = [40, 30, 19, 9, -2, -12, -22, -31, -39] as const;
  const back = (x: number) => 12.5 - ((x - 2) / 40) ** 2 * 5;
  const palmRing = (z: number, wide: number, thick: number, shift = 0, hollow = 0, knuckle = 0): PartSkinRing => {
    const x = across.map((v) => v * wide + shift);
    const outer = x.map((v, i): Point => [v, y0 + back(v) * thick + knuckle * (i % 2 ? 2.6 : -1.6), z + (knuckle ? -[3, 0, -3, 1.5, -1, 0, 4, 4, 9][i]! * -1 * knuckle : 0)]);
    const inner = x.map((v, i): Point => [v, y0 - 12.5 * thick + hollow * bump(i, 3.6, 2.2), z + (knuckle ? [3, 0, -3, 1.5, -1, 0, 4, 4, 9][i]! * knuckle : 0)]);
    const mid = (i: number, by: number): Point => [x[i]! + by, y0, outer[i]![2]];
    return ring([mid(0, 5.5), ...outer, mid(8, -5.5), ...[...inner].reverse()]);
  };
  // Points: 0 first side, 1-9 the back, 10 last side, 11-19 the palm from the last finger home.
  const palm: PartSkinPatch = {
    material: LOOK.glove, ends: "open", materials: [{ material: LOOK.palm, rings: [3, 8], points: [12, 18] }, { material: LOOK.knuckle, rings: [6, 7], points: [1, 9] }],
    rings: [palmRing(top + 42, 0.62, 1.55, 0), palmRing(top + 14, 0.62, 1.45, 0), palmRing(top - 4, 0.7, 1.35, 0), palmRing(top - 22, 0.88, 1.3, 0.5, 1), palmRing(top - 40, 0.99, 1.25, 1.5, 3.5), palmRing(top - 58, 1.02, 1.15, 1.5, 5), palmRing(top - 74, 1.02, 1.05, 1, 4), palmRing(top - 88, 1, 0.95, 0, 2, 0.6), palmRing(top - 97, 1, 0.84, 0, 0.5, 1)],
    holes: [{ rings: [3, 5], points: [0, 1] }, { rings: [3, 5], points: [18, 20] }],
  };
  const read = (r: number, j: number): Point => (palm.rings[r] as { points: readonly Point[] }).points[j]!;
  const last = palm.rings.length - 1;
  const finger = (f: number, length: number, size: number, bodies: readonly [string, string, string], lean: number): PartSkinPatch => {
    const d = [1 + 2 * f, 2 + 2 * f, 3 + 2 * f] as const;
    const p = [19 - 2 * f, 18 - 2 * f, 17 - 2 * f] as const;
    const web = (i: number): Point => (i === 0 ? read(last, 0) : i === 4 ? read(last, 10) : (() => {
      const [a, b] = [read(last, 1 + 2 * i), read(last, 19 - 2 * i)];
      return [(a[0] + b[0]) / 2, y0 - 1, Math.max(a[2], b[2]) - 1] as const;
    })());
    const root = [web(f), read(last, d[0]), read(last, d[1]), read(last, d[2]), web(f + 1), read(last, p[2]), read(last, p[1]), read(last, p[0])];
    const centre = root.reduce((sum, q) => add(sum, q, 1 / 8), [0, 0, 0] as Point);
    // Down the finger: how far, how wide, how thick, and how full the back is. Joints are wide, and the pads between them full.
    const rows = [[0.1, 1, 1, 0], [0.24, 0.95, 0.94, 0], [0.36, 0.95, 0.93, 0.2], [0.42, 0.98, 0.96, 0.6], [0.48, 0.95, 0.92, 0.2], [0.6, 0.89, 0.87, 0], [0.68, 0.9, 0.84, 0.2], [0.73, 0.9, 0.84, 0.3], [0.8, 0.88, 0.8, 0], [0.88, 0.86, 0.8, 0], [0.95, 0.74, 0.68, 0], [0.99, 0.44, 0.42, 0], [1.005, 0, 0, 0]] as const;
    const at = (t: number): Point => [centre[0] + lean * t * length * 0.1, y0 - 1 - 6 * t * t, centre[2] - t * length];
    return {
      material: LOOK.glove, ends: "open",
      rings: [ring(root, { follow: "hand_l" }), ...rows.map(([t, w, h, k], i) => {
        const c = at(t);
        const [a, b] = [size * w, size * h];
        // Each joint bends over a good length, so a closed hand has round knuckles.
        const [knuckle, second, third] = [smooth(0, 0.22, t), smooth(0.29, 0.54, t), smooth(0.58, 0.83, t)].map(tenth) as [number, number, number];
        const shares = { hand_l: 1 - knuckle, [bodies[0]]: knuckle - Math.min(knuckle, second), [bodies[1]]: second - Math.min(second, third), [bodies[2]]: third };
        const follow = Object.fromEntries(Object.entries(shares).filter(([, v]) => v > 0.001).map(([id, v]) => [id, tenth(v)]));
        const flat = i >= 8 && i <= 10 ? 0.86 : 1;
        return ring([[c[0] + a, c[1], c[2]], [c[0] + a * 0.74, c[1] + b * 0.74 * flat, c[2]], [c[0], c[1] + b * flat + k, c[2]], [c[0] - a * 0.74, c[1] + b * 0.74 * flat, c[2]], [c[0] - a, c[1], c[2]], [c[0] - a * 0.72, c[1] - b * 0.78, c[2]], [c[0], c[1] - b * 1.06, c[2]], [c[0] + a * 0.72, c[1] - b * 0.78, c[2]]], { follow });
      })],
      materials: [{ material: LOOK.palm, rings: [2, 13], points: [5, 7] }],
    };
  };
  const thumb = (): PartSkinPatch => {
    // The hole's rim, once round.
    const rim = [read(3, 1), read(4, 1), read(5, 1), read(5, 0), read(5, 19), read(5, 18), read(4, 18), read(3, 18), read(3, 19), read(3, 0)];
    const line = [[52, 254, 828], [66, 249, 811], [77, 245, 795], [84, 242, 779], [87, 240, 768], [89.5, 238, 757], [92, 236, 744], [93, 235, 736], [93.5, 234.5, 731], [93.6, 234.4, 729.5]] as const;
    const size = [[17, 15], [13.6, 12.6], [12, 11.4], [12.4, 11.6], [12, 11], [12, 10.4], [11, 9.2], [8.4, 7], [5, 4.2], [0, 0]] as const;
    return {
      material: LOOK.glove, ends: "open",
      rings: [ring(rim), ...line.map((c, i) => {
        const along = unit(add(line[Math.min(i + 1, line.length - 1)]!, line[Math.max(i - 1, 0)]!, -1));
        const flat = unit(cross(along, [0.55, 0.8, 0]));
        const over = cross(flat, along);
        const [a, b] = size[i]!;
        // Its first point meets the rim's first: the back of the hand, at the top.
        return ring(count(10, (j) => {
          const turn = mix(0.62, 0.62 - 2 * Math.PI, j / 10);
          return add(add(c, over, Math.cos(turn) * b), flat, Math.sin(turn) * a);
        }), { follow: i < 1 ? { hand_l: 0.6, thumb_a_l: 0.4 } : i < 3 ? "thumb_a_l" : i < 4 ? { thumb_a_l: 0.5, thumb_b_l: 0.5 } : "thumb_b_l" });
      })],
    };
  };
  return [
    { ...palm, rings: palm.rings.map((r, i) => ({ ...r, follow: i === 0 ? "fore_arm_l" : i === 1 ? { fore_arm_l: 0.6, hand_l: 0.4 } : "hand_l" })) },
    finger(0, 80, 10.6, ["index_a_l", "index_b_l", "index_c_l"], 0.35), finger(1, 87, 10.8, ["grip_a_l", "grip_b_l", "grip_c_l"], 0.1), finger(2, 81, 10.4, ["grip_a_l", "grip_b_l", "grip_c_l"], -0.15), finger(3, 66, 9.4, ["grip_a_l", "grip_b_l", "grip_c_l"], -0.45),
    thumb(),
  ];
}

// ------------------------------------------------------------------ clothes

/** Where cloth gathers: creases at a slant that come and go, `many` of them within `reach` of `at`, none deeper than `deep`. */
interface Folds { readonly at: number; readonly reach: number; readonly deep: number; readonly many: number; readonly slant?: number }
const chance = (i: number) => {
  const v = Math.sin(i * 127.1 + 311.7) * 43758.5453;
  return v - Math.floor(v);
};
/** How far in or out the cloth is at a height and an angle round a limb `round` millimetres in radius. */
function folded(z: number, a: number, folds: readonly Folds[], round = 60): number {
  return folds.reduce((sum, { at, reach, deep, many, slant = 0.35 }, f) => sum + count(many, (i) => {
    const pick = (k: number) => chance(f * 91 + i * 13 + k);
    const middle = at + (pick(1) + pick(2) - 1) * reach;
    const turn = ((a - pick(3) * 2 * Math.PI) % (2 * Math.PI) + 3 * Math.PI) % (2 * Math.PI) - Math.PI;
    const along = turn * round;
    const lean = slant * (pick(4) * 2 - 1) * 2;
    const long = round * mix(0.7, 1.7, pick(5));
    const across = z - middle - along * lean;
    const wide = mix(8, 15, pick(6));
    // A valley with a soft ridge on either side.
    const d = (across / wide) ** 2;
    return -deep * mix(0.5, 1, pick(7)) * (1 - 0.9 * d) * Math.exp(-d) * Math.exp(-((along / long) ** 2));
  }).reduce((x, y) => x + y, 0), 0);
}

/** A sleeve from inside the vest to the wrist, cuff and all. */
function sleeve(): PartSkinPatch {
  const n = 24;
  const limb = table([
    // z, x, y, half fore and aft, half across
    [866, 0, 262, 33, 30], [874, 0, 262, 35, 32], [905, 0, 261, 36, 33], [935, 0, 260, 38, 35], [1000, -1, 255, 44, 42], [1070, -3, 248, 48, 46], [1130, -5, 240, 49, 48], [1190, -5, 230, 53, 50], [1270, -4, 214, 56, 49], [1340, -4, 196, 62, 51], [1400, -5, 172, 64, 50], [1440, -9, 140, 54, 38], [1456, -12, 106, 38, 22],
  ], 4);
  const zs = [866, 868, 874, 900, 925, 930, 936, ...count(33, (i) => 948 + i * 14.2), 1420, 1440, 1456];
  const folds: Folds[] = [{ at: 1125, reach: 95, deep: 7, many: 17 }, { at: 985, reach: 50, deep: 5, many: 9, slant: 0.2 }, { at: 1340, reach: 80, deep: 5, many: 9, slant: 0.7 }];
  return {
    material: SHIRT, ends: "open",
    rings: zs.map((z, r) => {
      const [x, y, a, b] = limb(z) as [number, number, number, number];
      const cuff = z <= 930;
      return ring(count(n, (i) => {
        const t = (i / n) * 2 * Math.PI;
        const out = cuff ? (r === 0 ? -3 : r === 4 || r === 1 ? 0.5 : 1.4) : folded(z, t, folds, 48) + 3 * smooth(930, 965, z);
        return [x + Math.cos(t) * (a + out), y + Math.sin(t) * (b + out), z];
      }), { ...(r === 1 || r === 4 ? { sharp: true } : {}) });
    }),
  };
}

const HIP = 900;
/** The bodies the other side has. */
const LIMBS = ["eye", "thigh", "shin", "foot", "toes", "upper_arm", "fore_arm", "hand", "index_a", "index_b", "index_c", "grip_a", "grip_b", "grip_c", "thumb_a", "thumb_b"] as const;
const OTHER = { ...LEFT_TO_RIGHT, bodies: Object.fromEntries(LIMBS.map((id) => [`${id}_l`, `${id}_r`])) };

function trousers(): PartSkinPatch[] {
  const half = 14;
  const waist = table([
    // z, x, half fore and aft, half across, square
    [828, -4, 118, 176], [860, -6, 122, 178], [900, -8, 124, 178], [940, -6, 120, 174], [985, -2, 108, 162], [1020, 0, 101, 154], [1052, 0, 98, 150],
  ], 3);
  const body = (z: number): Point[] => {
    const [x, a, b] = waist(z) as [number, number, number];
    return loop(count(half + 1, (i): Point => {
      const t = (i / half) * Math.PI;
      const [c, s] = [Math.cos(t), Math.sin(t)];
      const seat = c < 0 ? 13 * bump(s, 0.5, 0.3) * bump(z, 905, 45) : 0;
      const crease = c > 0 ? -5 * bump(s, 0.62, 0.16) * bump(z, 895, 28) : 0;
      const cleft = -7 * bump(s, 0, 0.16) * bump(z, 880, 55) * (c < 0 ? 1 : 0.35);
      const out = seat + crease + cleft + folded(z, t, [{ at: 900, reach: 60, deep: 5, many: 9, slant: 0.8 }], 130);
      return [x + Math.sign(c) * Math.abs(c) ** 0.86 * (a + out), Math.abs(s) ** 0.86 * (b + out * 0.4), z - (Math.abs(c) ** 3) * (z < 850 ? 14 : 0)];
    }));
  };
  const zs = [828, 850, 872, 894, 918, 944, 970, 996, 1020, 1040, 1052];
  const seat: PartSkinPatch = { material: LOOK.trousers, ends: "open", rings: zs.map((z) => ring(body(z))) };
  const fork = body(828);
  // Under the fork, from the back to the front.
  const under = count(5, (i): Point => {
    const t = (i + 1) / 6;
    const [b, f] = [fork[half]!, fork[0]!];
    return [mix(b[0], f[0], t), 0, mix(b[2], f[2], t) - 16 * Math.sin(t * Math.PI)];
  });
  const top = [...fork.slice(0, half + 1), ...under];
  const n = top.length;
  const leg = table([
    // z, x, y, half fore and aft, half across
    [96, -14, 98, 66, 62], [104, -14, 98, 70, 64], [150, -12, 98, 66, 60], [230, -10, 98, 66, 60], [330, -6, 98, 68, 62], [430, 0, 97, 67, 62], [510, 4, 96, 69, 64], [600, 2, 95, 77, 72], [700, 0, 92, 91, 82], [780, -3, 90, 107, 88], [810, -4, 89, 113, 89],
  ], 4);
  const folds: Folds[] = [{ at: 500, reach: 105, deep: 8, many: 16 }, { at: 170, reach: 75, deep: 10, many: 14, slant: 0.25 }, { at: 740, reach: 70, deep: 6, many: 8, slant: 0.8 }, { at: 330, reach: 90, deep: 4, many: 6, slant: 0.6 }];
  const start = top.map((p) => Math.atan2((p[1] - 89) / 89, (p[0] + 3) / 106));
  const rows = [...count(42, (i) => 806 - i * 16.2), 128, 116, 108, 104, 96];
  const patch: PartSkinPatch = {
    material: LOOK.trousers, ends: "open",
    rings: [ring(top), ...rows.map((z, r) => {
      const [x, y, a, b] = leg(z) as [number, number, number, number];
      const even = smooth(0, 9, r);
      return ring(count(n, (i) => {
        // From the points of the fork to even ones down the leg.
        const from = start[i]! < start[0]! - 0.01 || i > half ? start[i]! + (start[i]! < start[0]! - 0.01 ? 2 * Math.PI : 0) : start[i]!;
        const t = mix(from, start[0]! + (i / n) * 2 * Math.PI, even);
        const knee = 5 * bump(z, 505, 34) * Math.max(0, Math.cos(t));
        const out = (z > 112 && r > 1 ? folded(z, t, folds, 72) : 0) + knee;
        const sag = z < 230 ? -8 * bump(z, 120, 40) * Math.cos(t) : 0;
        return [x + Math.cos(t) * (a + out), y + Math.sin(t) * (b + out), z + sag];
      }), r === rows.length - 2 ? { sharp: true } : {});
    })],
    materials: [{ material: LOOK.trouserSeam, rings: [rows.length - 4, rows.length - 3] }],
  };
  return [seat, patch, parts.mirrorSkin(patch, OTHER)];
}

/** Round the trunk at a height: middle, half fore, half aft, half across. */
const TRUNK = table([
  [1030, 0, 104, 100, 157], [1100, 2, 104, 100, 158], [1180, 2, 108, 104, 164], [1260, 0, 116, 110, 174], [1330, -4, 121, 116, 180], [1390, -10, 114, 114, 174], [1430, -16, 101, 106, 158], [1462, -22, 80, 92, 128], [1484, -24, 64, 76, 96], [1500, -24, 58, 66, 84],
], 4);
function trunkPoint(z: number, t: number, off: number): Point {
  const [x, f, b, w] = TRUNK(z) as [number, number, number, number];
  const [c, s] = [Math.cos(t), Math.sin(t)];
  const power = 0.8;
  const blades = c < 0 ? 5 * bump(Math.abs(s), 0.55, 0.2) * bump(z, 1370, 50) - 5 * bump(s, 0, 0.18) * bump(z, 1330, 90) : 5 * bump(Math.abs(s), 0.5, 0.25) * bump(z, 1345, 40);
  return [x + Math.sign(c) * Math.abs(c) ** power * ((c > 0 ? f : b) + off + blades), Math.sign(s) * Math.abs(s) ** power * (w + off), z];
}

function shirt(): PartSkinPatch[] {
  const n = 40;
  const zs = [1030, 1045, 1062, 1085, 1110, 1140, 1180, 1230, 1290, 1340, 1385, 1420, 1448, 1470, 1486, 1497];
  const body: PartSkinPatch = {
    material: SHIRT, ends: "open",
    rings: zs.map((z) => ring(count(n, (i) => {
      const t = (i / n) * 2 * Math.PI;
      return trunkPoint(z, t, folded(z, t, [{ at: 1075, reach: 45, deep: 5, many: 10 }], 120) + (z < 1050 ? -2 : 2));
    }))),
  };
  // The collar stands round the neck, open at the front, and folds over.
  const m = 21;
  const stand = [[1486, 65, 66, 0], [1502, 62, 63, 0], [1520, 60.5, 61.5, 0], [1527, 62.5, 63.5, 0], [1524, 67, 68, 1], [1510, 71, 73, 1], [1496, 76, 78, 1], [1488, 80, 82, 1], [1487, 78, 80, 1], [1494, 73, 75, 1]] as const;
  const collar: PartSkinPatch = {
    sheet: true, material: SHIRT,
    rings: stand.map(([z, a, b, over], r) => ring(count(m, (i) => {
      const t = mix(0.24, 2 * Math.PI - 0.24, i / (m - 1));
      const front = Math.max(0, Math.cos(t));
      const point = over * smooth(0.6, 1, front);
      return [-26 + Math.cos(t) * a + point * 7, Math.sin(t) * b, z + (1 - front) * 12 - front * 20 - point * 13 * smooth(5, 7, r)];
    }), r === 7 ? { sharp: true } : {})),
  };
  return [body, collar];
}

/** How far the vest hangs off the trunk: loose, more so toward its hem and its edges. */
function vestOff(z: number, t: number): number {
  const away = Math.min(Math.abs(t), Math.abs(Math.PI - Math.abs(t)));
  return 11 - 7 * smooth(1400, 1470, z) + 13 * smooth(1240, 1030, z) + 7 * smooth(0.8, 1.35, away) * smooth(1420, 1300, z) + 4.5 * smooth(1260, 1030, z) * Math.sin(t * 5 + 0.6);
}
/** Half how far round each panel goes, from the middle of the front or the back: open down the sides, cut in for the arms, and joined over the shoulders. */
const PANEL = table([[1000, 1.3], [1270, 1.26], [1330, 1.1], [1385, 1], [1425, 1.12], [1455, 1.4], [1468, Math.PI / 2], [1490, Math.PI / 2]], 1);

/** A loose vest: a front and a back joined over the shoulders, two bands round, and two up each and over. */
function vest(): PartSkinPatch[] {
  const n = 23;
  const zs = [1012, 1030, 1060, 1090, 1110, 1112, 1128, 1144, 1160, 1162, 1200, 1240, 1262, 1264, 1280, 1296, 1312, 1314, 1340, 1370, 1400, 1428, 1450, 1468, 1479];
  const side = (middle: number): PartSkinPatch => ({
    sheet: true, material: LOOK.vest,
    rings: zs.map((z) => ring(count(n, (i) => {
      const t = middle + mix(-1, 1, i / (n - 1)) * PANEL(z)[0]!;
      const [x, y] = trunkPoint(Math.max(z, 1045), t, vestOff(z, t));
      return [x, y, z];
    }))),
    materials: [
      { material: LOOK.tape, rings: [4, 9] }, { material: LOOK.band, rings: [5, 8] }, { material: LOOK.tape, rings: [12, 17] }, { material: LOOK.band, rings: [13, 16] },
      ...[[4, 7], [15, 18]].flatMap(([a, b]) => [{ material: LOOK.tape, rings: [17, 24] as const, points: [a!, b!] as const }, { material: LOOK.band, rings: [17, 24] as const, points: [a! + 1, b! - 1] as const }]),
      { material: LOOK.trim, points: [0, 1] }, { material: LOOK.trim, points: [n - 2, n - 1] },
    ],
  });
  return [
    side(0), side(Math.PI),
    // A zip, two pockets with flaps, and a card.
    panel(1016, 1440, -0.004, 0.004, 1.2, LOOK.steel), panel(1335, 1387, 0.45, 0.75, 1.6, LOOK.hat),
    ...[-1, 1].flatMap((s) => [panel(1036, 1094, 0.32 * s, 0.8 * s, 3, LOOK.vest), panel(1090, 1102, 0.3 * s, 0.82 * s, 5, LOOK.trim)]),
  ];
}

/** A flat piece on the front of the vest, from one height to another and one angle to another, standing out by `thick`. */
function panel(z0: number, z1: number, t0: number, t1: number, thick: number, material: string): PartSkinPatch {
  const [a0, a1] = [Math.min(t0, t1), Math.max(t0, t1)];
  const tall = Math.max(2, Math.round((z1 - z0) / 26) + 1);
  const at = (z: number, t: number, out: number): Point => {
    const [x, y] = trunkPoint(Math.max(z, 1045), t, vestOff(z, t) + out);
    return [x, y, z];
  };
  return {
    material, ends: "closed",
    rings: count(tall, (r) => {
      const z = mix(z0, z1, r / (tall - 1));
      const line = (out: number) => count(5, (i) => at(z, mix(a0, a1, i / 4), out));
      return ring([...line(thick), ...line(-4).reverse()]);
    }),
  };
}

function belt(): PartSkinPatch[] {
  const n = 36;
  const round = (z: number, off: number, sharp = false) => ring(count(n, (i) => {
    const t = (i / n) * 2 * Math.PI;
    const [c, s] = [Math.cos(t), Math.sin(t)];
    return [Math.sign(c) * Math.abs(c) ** 0.86 * (101 + off), Math.sign(s) * Math.abs(s) ** 0.86 * (154 + off), z];
  }), { ...(sharp ? { sharp } : {}), follow: "hips" });
  return [{ material: LOOK.belt, ends: "open", rings: [round(1016, 0), round(1016, 4.4, true), round(1018, 5.6), round(1048, 5.6), round(1050, 4.4, true), round(1050, 0)] }];
}

/** A boot: rings that lie flat up the shaft and swing round the instep to stand up at the toe. */
function boot(): PartSkinPatch[] {
  const y = 98;
  const n = 16;
  // Middle, half across, half the other way, and the way it faces, from the shaft down and out to the toe.
  const rows = [
    [-22, 176, 44, 50, 0], [-22, 168, 46, 53, 0], [-22, 150, 44, 51, 0], [-20, 128, 42, 49, 5], [-17, 108, 41, 50, 14], [-10, 90, 41, 54, 30], [6, 76, 42, 58, 50], [32, 64, 44, 50, 68], [62, 55, 47, 42, 78], [92, 48, 50, 35, 84], [122, 45, 51, 31, 88], [148, 43, 48, 29, 90], [168, 41, 40, 26, 90], [180, 39, 27, 20, 90], [186, 37, 0, 0, 90],
  ] as const;
  const upper: PartSkinPatch = {
    material: LOOK.boot, ends: "open",
    rings: rows.map(([x, z, across, other, lean], r) => {
      const a = (lean * Math.PI) / 180;
      const [dx, dz] = [Math.cos(a), Math.sin(a)];
      return ring(count(n, (i) => {
        const t = (i / n) * 2 * Math.PI;
        const [c, s] = [Math.cos(t), Math.sin(t)];
        const heel = c < 0 ? 1 + 1.05 * smooth(10, 45, lean) * (1 - smooth(60, 80, lean)) : 1;
        const p: Point = [x + c * other * dx * heel, y + s * across * (c < 0 ? 1.03 : 0.95) * (c < 0 ? 1 + 0.1 * smooth(5, 30, lean) * (1 - smooth(60, 80, lean)) : 1), z + c * other * dz];
        return [p[0] + (r >= 3 && r <= 6 && c > 0.5 ? folded(z, t, [{ at: 108, reach: 30, deep: 3.5, many: 6, slant: 0.1 }], 45) : 0), p[1], Math.max(p[2], 14)];
      }), { ...(r === 1 ? { sharp: true } : {}), follow: r < 4 ? { shin_l: [1, 1, 0.85, 0.5][r]!, foot_l: [0, 0, 0.15, 0.5][r]! } : r < 9 ? "foot_l" : r === 9 ? { foot_l: 0.5, toes_l: 0.5 } : "toes_l" });
    }),
  };
  const print = (z: number, off: number, sharp = false) => {
    const half = [[190, 0], [184, 24], [164, 42], [128, 53], [84, 52], [40, 44], [0, 40], [-34, 38], [-54, 32], [-64, 18], [-68, 0]] as const;
    const left = half.map(([x, w]): Point => [x + off * (x > 90 ? 1 : x < -50 ? -1 : 0), w + (w ? off : 0), z]);
    const points = [...left, ...left.slice(1, -1).reverse().map(([x, w, q]): Point => [x, -w, q])].map(([x, w, q]): Point => [x, w + y - 1, q + (x > 120 ? (x - 120) * 0.1 : 0)]);
    const toe = points.map(([x]) => tenth(smooth(70, 110, x)));
    return ring(points, { ...(sharp ? { sharp } : {}), follow: { foot_l: toe.map((v) => tenth(1 - v)), toes_l: toe } });
  };
  const sole: PartSkinPatch = { material: LOOK.sole, rings: [print(0, -2, true), print(3, 1), print(16, 1), print(26, 0, true), print(27, -5)], ends: "closed" };
  const welt: PartSkinPatch = { material: LOOK.seam, rings: [print(26, -1), print(28.4, -1), print(28.4, -3.4), print(26, -3.4)], ends: "joined" };
  const laces = count(5, (i): PartSkinPatch => {
    const t = i / 4;
    const [x, z] = [mix(50, 28, t), mix(103, 164, t)];
    return { material: LOOK.lace, around: 5, rings: count(7, (j) => {
      const s = j / 6 - 0.5;
      const arch = 1 - (2 * s) ** 2;
      return { at: [mm(tenth(x - 11 + 13 * arch)), mm(tenth(y + s * 46)), mm(tenth(z - 3 + 5 * arch + s * (i % 2 ? 10 : -10)))], radius: mm(j % 6 ? 2.3 : 0), follow: { foot_l: tenth(1 - t), shin_l: tenth(t) } } as const;
    }) };
  });
  return [upper, sole, welt, ...laces];
}

// ------------------------------------------------------------------ bones

const ARM = { shoulder: [-6, 172, 1436], elbow: [-6, 239, 1134], wrist: [0, 262, 872] } as const;

function bones(b: PartBuilder): void {
  const angles: Record<string, readonly [min: number, max: number]> = {
    twist: [-15, 15], aside: [-65, 65], lean: [-10, 45], gaze: [-40, 40], nod: [-12, 12], blink: [0, 40], glance: [-20, 20],
    ...Object.fromEntries(["l", "r"].flatMap((k) => ([["hip", -45, 100], ["knee", 0, 130], ["ankle", -40, 40], ["toe", 0, 45], ["shoulder", -60, 160], ["out", -10, 90], ["elbow", 0, 140], ["wrist", -60, 60], ["swing", -60, 80], ["roll", -90, 90], ["curl", 0, 95], ["point", 0, 95], ["thumb", 0, 60]] as const).map(([n, min, max]) => [`${n}_${k}`, [min, max] as const]))),
  };
  for (const [name, [min, max]] of Object.entries(angles)) b.instanceParam(name, { label: name.replace("_l", " left").replace("_r", " right"), kind: "angle", default: 0, min, max });
  b.instanceParam("drop", { label: "Drop", kind: "length", default: 0, min: -30, max: 520 });
  b.instanceParam("breath", { label: "Breath", kind: "length", default: 0, min: 0, max: 10 });
  const bodies: { id: string; name: string; features: string[] }[] = [];
  const joints: { kind: "revolute" | "prismatic"; id: string; name: string; parent: string; child: string; axis: { at: { x: number; y: number; z: number }; along: "x" | "y" | "z" }; value: { formula: string } }[] = [];
  const hang = (id: string, parent: string, along: "x" | "y" | "z", [x, y, z]: Point, formula: string, features: string[] = [], kind: "revolute" | "prismatic" = "revolute") => {
    bodies.push({ id, name: id.replaceAll("_", " "), features });
    joints.push({ kind, id: `${id}_joint`, name: `${id} joint`, parent, child: id, axis: { at: { x, y, z }, along }, value: { formula } });
  };
  hang("hips", "ground", "z", [0, 0, HIP], "-drop", [], "prismatic");
  hang("waist", "hips", "y", [0, 0, 1040], "lean");
  hang("chest", "waist", "z", [0, 0, 1220], "twist");
  hang("ribs", "chest", "x", [60, 0, 1330], "breath", [], "prismatic");
  hang("neck", "chest", "y", [-28, 0, 1490], "-(gaze * 0.4) - lean * 0.4 + nod");
  hang("skull", "neck", "z", HEAD_AT, "aside");
  hang("head", "skull", "y", HEAD_AT, "-(gaze * 0.6) - lean * 0.4");
  hang("lids", "head", "y", [EYE.x, 0, EYE.z], "blink");
  for (const [k, s] of [["l", 1], ["r", -1]] as const) {
    const side = ([x, y, z]: Point): Point => [x, y * s, z];
    hang(`eye_${k}`, "head", "z", side([EYE.x, EYE.y, EYE.z]), "glance");
    hang(`thigh_${k}`, "hips", "y", side([0, 90, HIP]), `-hip_${k}`);
    hang(`shin_${k}`, `thigh_${k}`, "y", side([0, 95, 500]), `knee_${k}`);
    hang(`foot_${k}`, `shin_${k}`, "y", side([-14, 98, 92]), `-ankle_${k}`);
    hang(`toes_${k}`, `foot_${k}`, "y", side([96, 98, 18]), `-toe_${k}`);
    hang(`spread_${k}`, "chest", "x", side(ARM.shoulder), `out_${k} * ${s}`);
    hang(`upper_arm_${k}`, `spread_${k}`, "y", side(ARM.shoulder), `-shoulder_${k}`);
    hang(`swing_${k}`, `upper_arm_${k}`, "z", side(ARM.elbow), `swing_${k} * ${-s}`);
    hang(`fore_arm_${k}`, `swing_${k}`, "y", side(ARM.elbow), `-elbow_${k}`);
    hang(`roll_${k}`, `fore_arm_${k}`, "z", side(ARM.wrist), `roll_${k} * ${s}`);
    hang(`hand_${k}`, `roll_${k}`, "x", side(ARM.wrist), `wrist_${k} * ${-s}`);
    for (const [f, z, turn] of [["index", 772, "point"], ["grip", 770, "curl"]] as const) {
      hang(`${f}_a_${k}`, `hand_${k}`, "x", side([10, 262, z]), `${turn}_${k} * ${-0.95 * s}`);
      hang(`${f}_b_${k}`, `${f}_a_${k}`, "x", side([10, 260, z - 36]), `${turn}_${k} * ${-1.1 * s}`);
      hang(`${f}_c_${k}`, `${f}_b_${k}`, "x", side([10, 258, z - 59]), `${turn}_${k} * ${-0.6 * s}`);
    }
    hang(`thumb_a_${k}`, `hand_${k}`, "z", side([48, 254, 826]), `thumb_${k} * ${-s}`);
    hang(`thumb_b_${k}`, `thumb_a_${k}`, "x", side([84, 242, 780]), `thumb_${k} * ${-0.8 * s}`);
  }
  b.mechanism({ bodies, joints, closures: [] });
}

/** The same pose with left and right changed over. */
const swapped = (values: Readonly<Record<string, number>>) => Object.fromEntries(Object.entries(values).map(([k, v]) => [k.replace(/_[lr]$/, (e) => (e === "_l" ? "_r" : "_l")), k === "twist" ? -v : v]));

/** How it stands, walks and crouches, and what it does without being asked: breathes, blinks and looks about. */
function wear(b: PartBuilder): void {
  const ease = { curl_l: 22, curl_r: 22, point_l: 14, point_r: 14, thumb_l: 14, thumb_r: 14, elbow_l: 12, elbow_r: 12 };
  // Half a stride: left heel down, foot flat, passing, and pushing off. The other half is the same with the legs changed over.
  const half = [
    { name: "Heel down", values: { hip_l: 27, knee_l: 5, ankle_l: 4, toe_l: 0, hip_r: -17, knee_r: 26, ankle_r: -16, toe_r: 26, shoulder_l: -20, shoulder_r: 20, elbow_l: 12, elbow_r: 26, twist: 5, drop: 32 } },
    { name: "Foot flat", values: { hip_l: 20, knee_l: 15, ankle_l: -4, toe_l: 0, hip_r: -4, knee_r: 58, ankle_r: -14, toe_r: 4, shoulder_l: -13, shoulder_r: 13, elbow_l: 13, elbow_r: 22, twist: 3, drop: 30 } },
    { name: "Passing", values: { hip_l: 3, knee_l: 6, ankle_l: 3, toe_l: 0, hip_r: 17, knee_r: 58, ankle_r: 0, toe_r: 0, shoulder_l: 0, shoulder_r: 2, elbow_l: 15, elbow_r: 17, twist: 0, drop: 17 } },
    { name: "Reaching", values: { hip_l: -10, knee_l: 7, ankle_l: 12, toe_l: 4, hip_r: 28, knee_r: 26, ankle_r: 6, toe_r: 0, shoulder_l: 13, shoulder_r: -13, elbow_l: 20, elbow_r: 13, twist: -3, drop: 23 } },
  ];
  const easy = (values: Readonly<Record<string, number>>) => ({ ...ease, ...values });
  const climbing = { lean: 5, drop: 40, shoulder_l: 142, elbow_l: 26, hip_l: 22, knee_l: 28, ankle_l: 4, shoulder_r: 92, elbow_r: 70, hip_r: 74, knee_r: 104, ankle_r: 24 };
  const legs = (k: "l" | "r") => [`hip_${k}`, `knee_${k}`, `ankle_${k}`];
  const y = (k: "l" | "r") => mm(k === "l" ? 98 : -98);
  b.avatar({
    eyeHeight: mm(1670), look: "gaze", turn: "aside", hands: { hand: LOOK.glove, sleeve: LOOK.shirt },
    motions: [
      { when: "still", poses: [{ name: "At ease", values: easy({ lean: 1, hip_l: 2, knee_l: 3, ankle_l: 1, hip_r: -1, knee_r: 1, ankle_r: 2, drop: 1 }) }] },
      {
        when: "walk", stride: mm(1420),
        poses: [...half, ...half.map(({ name, values }) => ({ name: `${name}, right`, values: swapped(values) }))].map(({ name, values }) => ({ name, values: easy({ lean: 3, ...values }) })),
        // The heel lands, the ball follows it, the heel lifts, and the ball leaves last.
        plants: ([["l", 0], ["r", 0.5]] as const).flatMap(([k, at]) => [
          { body: `foot_${k}`, at: [mm(-60), y(k), mm(0)] as const, from: at, to: at + 0.32, with: legs(k) },
          { body: `foot_${k}`, at: [mm(90), y(k), mm(0)] as const, from: at + 0.08, to: at + 0.52, with: legs(k) },
        ]),
      },
      { when: "crouch", poses: [{ name: "Down", values: easy({ hip_l: 88, knee_l: 105, ankle_l: 17, hip_r: 62, knee_r: 96, ankle_r: 34, lean: 24, shoulder_l: 32, shoulder_r: 26, elbow_l: 62, elbow_r: 70, drop: 300 }) }] },
      { when: "air", poses: [{ name: "Up", values: easy({ hip_l: 24, knee_l: 38, ankle_l: -22, hip_r: 6, knee_r: 30, ankle_r: -26, out_l: 18, out_r: 18, shoulder_l: 18, shoulder_r: 18, elbow_l: 34, elbow_r: 34 }) }] },
      // Hand over hand: one arm up while the other draws down, each with the leg across from it.
      { when: "climb", stride: mm(900), poses: [climbing, swapped(climbing)].map((values, i) => ({ name: i ? "Right hand up" : "Left hand up", values: easy(values) })) },
      { when: "sit", poses: [{ name: "At the wheel", values: easy({ hip_l: 84, knee_l: 55, ankle_l: 6, hip_r: 84, knee_r: 50, ankle_r: 4, out_l: 8, out_r: 8, shoulder_l: 34, shoulder_r: 34, elbow_l: 62, elbow_r: 62, lean: 18 }) }] },
      { when: "use", poses: [{ name: "Reach", values: { shoulder_r: 72, elbow_r: 22, wrist_r: 0, curl_r: 30, point_r: 6 } }] },
    ],
    // Palms to the wheel, backs of the hands to the face.
    holds: ([["left", "l", 1], ["right", "r", -1]] as const).map(([side, k, s]) => ({
      side, body: `hand_${k}`, at: [mm(4), mm(238 * s), mm(776)] as const, back: [mm(4), mm(292 * s), mm(792)] as const,
      with: [`shoulder_${k}`, `out_${k}`, `swing_${k}`, `elbow_${k}`, `roll_${k}`, `wrist_${k}`], values: { [`curl_${k}`]: 74, [`point_${k}`]: 70, [`thumb_${k}`]: 34 },
    })),
    layers: [
      { name: "Breath", seconds: 4.2, poses: [{ values: { breath: 0, out_l: 0, out_r: 0 } }, { values: { breath: 5, out_l: 0.8, out_r: 0.8 } }, { values: { breath: 3, out_l: 0.5, out_r: 0.5 } }] },
      { name: "Blink", seconds: 0.22, rest: [1.8, 6], poses: [{ values: { blink: 39 } }, { values: { blink: 22 } }] },
      { name: "Glance", seconds: 1.6, rest: [3, 9], poses: [{ values: { glance: 9 } }, { values: { glance: 9 } }, { values: { glance: -6 } }] },
      { name: "Look about", seconds: 5, rest: [6, 16], poses: [{ values: { nod: 3, twist: 1 } }, { values: { nod: -2, twist: -1.5 } }] },
    ],
  });
}

/** A woven check. Its lines only lighten and darken the shirt's own colour, so it goes with any. */
function cloth(b: PartBuilder): void {
  const line = (at: number, wide: number, fill: string, opacity: number) => [
    { kind: "rect", x: at, y: 0, width: wide, height: 256, fill, opacity },
    { kind: "rect", x: 0, y: at, width: 256, height: wide, fill, opacity },
  ] as const;
  b.material({
    id: "shirt", name: "Checked cotton", color: LOOK.shirt, roughness: 0.92, tile: mm(64),
    paint: {
      color: { width: 256, height: 256, marks: [...line(20, 92, "#ffffff", 0.14), ...line(60, 12, "#0a0f18", 0.4), ...line(180, 8, "#f4e3bd", 0.5)] },
      relief: { width: 256, height: 256, marks: [{ kind: "repeat", dx: 16, dy: 16, columns: 16, rows: 16, marks: [{ kind: "rect", x: 1, y: 1, width: 7, height: 6, radius: 3, fill: "#989898" }, { kind: "rect", x: 9, y: 9, width: 7, height: 6, radius: 3, fill: "#989898" }] }] },
    },
  });
}

function person() {
  const b = parts.part("Site worker avatar", { type: "Shirt, vest and hard hat", category: "generic", description: "A made-up person in work clothes, to wear while walking with others." });
  bones(b);
  cloth(b);
  const both = (patches: readonly PartSkinPatch[]) => patches.flatMap((p) => [p, parts.mirrorSkin(p, OTHER)]);
  const chest = [{ body: "ribs", at: [mm(80), mm(0), mm(1330)], radius: [mm(120), mm(170), mm(150)], strength: 0.9 }] as const;
  b.skin({ id: "face", patches: [head()], smooth: 1 });
  b.skin({ id: "features", patches: [...both([...eyeball(), ...lids(), ear(), brow()]), mouth()], bothSides: true, smooth: 1 });
  b.skin({ id: "hair", patches: [hair()], smooth: 1 });
  b.skin({ id: "hat", patches: hat(), smooth: 1 });
  b.skin({ id: "hands", patches: both(hand()), smooth: 2 });
  b.skin({ id: "sleeves", patches: both([sleeve()]), follow: ["chest", "upper_arm_l", "fore_arm_l", "upper_arm_r", "fore_arm_r"], smooth: 1 });
  b.skin({ id: "trousers", patches: trousers(), follow: ["hips", "thigh_l", "shin_l", "thigh_r", "shin_r"], smooth: 1 });
  b.skin({ id: "shirt", patches: shirt(), follow: ["hips", "waist", "chest"], regions: chest, smooth: 1 });
  b.skin({ id: "vest", patches: vest(), bothSides: true, follow: ["hips", "waist", "chest"], regions: chest, smooth: 1 });
  b.skin({ id: "belt", patches: belt(), smooth: 1 });
  b.skin({ id: "boots", patches: both(boot()), smooth: 1 });
  wear(b);
  return b.build();
}

export default defineScript({
  kind: "layout",
  notes: { publicNote: "Made a person in work clothes to wear in Walk, and stood one on a small floor." },
  reads: { levels: true },
  parameters: {},
  run(ctx) {
    ctx.edit({ type: "save_part_types", types: [{ typeId: "example.avatar-person", definition: person() }] });
    const level = building.level(ctx, { name: "Yard", elevation: mm(0) });
    const at = (x: number, y: number) => ({ x: mm(x), y: mm(y) });
    building.floor(ctx, { level, points: [at(-1500, -1500), at(1500, -1500), at(1500, 1500), at(-1500, 1500)], thickness: mm(150) });
    equipment.place(ctx, { level, type: "example.avatar-person", mark: "AVATAR-1", at: at(0, 0), rotationDeg: -90 });
    ctx.label("Make a person in work clothes: press W in 3D, then choose them under Avatar");
  },
});
