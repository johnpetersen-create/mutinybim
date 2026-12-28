/**
 * Three avatars to wear while walking with others: a site worker, a robot and
 * a dragon. Each is an ordinary part: solids grouped into bodies, joints that
 * turn them, and an `avatar` that says which joint values each motion takes.
 *
 * Copy one and change its rings, colours and poses to make your own person,
 * animal or legend. Every part faces +x and stands on z = 0 at its origin.
 *
 * Run it: `npm run example -- avatars`. Then press W in 3D and choose one
 * under Avatar.
 */
import { building, defineScript, equipment, parts, units, type PartBuilder } from "@permitzip/bim-script";

const mm = units.mm;
type View = "plan" | "front" | "side";
/** One outline of a skin: where it is along the skin, its half sizes across it, and its centre. */
type Ring = readonly [at: number, halfU: number, halfV: number, u?: number, v?: number];
type Axis = "x" | "y" | "z";

const sides = [{ s: 1, k: "l" }, { s: -1, k: "r" }] as const;

/** A few words for modelling: skins stretched over rings, flat pieces, and bodies hung from joints. */
function sculpt(b: PartBuilder) {
  const bodies: { id: string; name: string; features: string[] }[] = [];
  const joints: { kind: "revolute" | "prismatic"; id: string; name: string; parent: string; child: string; axis: { at: { x: number; y: number; z: number }; along: Axis }; value: { formula: string } }[] = [];
  let n = 0;
  const kit = {
    /** A skin over rings: `plan` rings stack up z, `front` ones run along x, `side` ones along y. `square` 2 is round, 6 nearly a box. */
    skin(on: View, material: string, rings: readonly Ring[], square = 2, corners = 16): string {
      const id = `s${++n}`;
      const outline = (halfU: number, halfV: number) => parts.polygon(Array.from({ length: corners }, (_, i) => {
        const a = ((i + 0.5) / corners) * 2 * Math.PI;
        const out = (v: number, half: number) => Math.round(Math.sign(v) * Math.abs(v) ** (2 / square) * half * 10) / 10;
        return [mm(out(Math.cos(a), halfU)), mm(out(Math.sin(a), halfV))] as const;
      }));
      b.loft(rings.map(([at, halfU, halfV, u = 0, v = 0]) => ({ on, at: mm(at), profile: outline(halfU, halfV).at(mm(u), mm(v)) })), { id, material });
      return id;
    },
    ball(material: string, x: number, y: number, z: number, r: number): string {
      const id = `s${++n}`;
      const half = Array.from({ length: 9 }, (_, i) => (i / 8) * Math.PI);
      b.revolve(parts.polygon(half.map((a) => [mm(y + Math.sin(a) * r), mm(z - Math.cos(a) * r)] as const)), { on: "front", at: mm(x), axis: [[mm(y), mm(z - r)], [mm(y), mm(z + r)]], id, material });
      return id;
    },
    /** A flat piece: an outline in a view, from one depth to another. */
    slab(on: View, material: string, outline: readonly (readonly [number, number])[], from: number, to: number): string {
      const id = `s${++n}`;
      b.extrude(parts.polygon(outline.map(([u, v]) => [mm(u), mm(v)] as const)), { on, from: mm(from), to: mm(to), id, material });
      return id;
    },
    block(material: string, [x, y, z]: readonly [number, number, number], [length, width, height]: readonly [number, number, number]): string {
      const id = `s${++n}`;
      b.box({ length: mm(length), width: mm(width), height: mm(height) }, { x: mm(x), y: mm(y), base: mm(z), id, material });
      return id;
    },
    rod(material: string, axis: Axis, [x, y, z]: readonly [number, number, number], diameter: number, length: number): string {
      const id = `s${++n}`;
      b.cylinder({ diameter: mm(diameter), length: mm(length), axis }, { x: mm(x), y: mm(y), z: mm(z), id, material });
      return id;
    },
    /** The same pieces on the right as on the left. */
    other(ids: readonly string[]): string[] {
      const id = `s${++n}`;
      b.mirror(ids, { across: "y" }, { id });
      return [id];
    },
    /** A body that turns (or slides) by a formula of the part's parameters. */
    hang(id: string, parent: string, features: string[], along: Axis, [x, y, z]: readonly [number, number, number], formula: string, kind: "revolute" | "prismatic" = "revolute"): void {
      bodies.push({ id, name: id, features });
      joints.push({ kind, id: `${id}_joint`, name: `${id} joint`, parent, child: id, axis: { at: { x, y, z }, along }, value: { formula } });
    },
    angles(names: Readonly<Record<string, readonly [min: number, max: number, rest?: number]>>): void {
      for (const [name, [min, max, rest = 0]] of Object.entries(names)) b.instanceParam(name, { label: name.replaceAll("_", " "), kind: "angle", min, max, default: rest });
    },
    slide(name: string, min: number, max: number): void {
      b.instanceParam(name, { label: name, kind: "length", min, max, default: 0 });
    },
    done(): void {
      b.mechanism({ bodies, joints, closures: [] });
    },
  };
  return kit;
}

/** The poses of two legs and two arms, half a stride apart. */
function steps(hip: readonly number[], knee: readonly number[], arm: number, elbow: number, bob: number) {
  const names = ["Reach", "Pass", "Push off", "Swing"];
  return names.map((name, i) => {
    const across = (i + 2) % 4;
    return { name, values: { hip_l: hip[i] ?? 0, hip_r: hip[across] ?? 0, knee_l: knee[i] ?? 0, knee_r: knee[across] ?? 0, shoulder_l: i % 2 ? 0 : (i ? arm : -arm), shoulder_r: i % 2 ? 0 : (i ? -arm : arm), elbow_l: elbow, elbow_r: elbow, drop: i % 2 ? 0 : bob } };
  });
}

/** Hand over hand: one arm up while the other draws down past the chest, each with the leg across from it. */
function climbing(more: Readonly<Record<string, number>> = {}) {
  const pose = (name: string, up: "l" | "r", low: "l" | "r") => ({ name, values: { [`shoulder_${up}`]: 142, [`elbow_${up}`]: 26, [`shoulder_${low}`]: 62, [`elbow_${low}`]: 96, [`hip_${low}`]: 74, [`knee_${low}`]: 104, [`hip_${up}`]: 22, [`knee_${up}`]: 28, drop: 0, ...more } });
  return [pose("Left hand up", "l", "r"), pose("Right hand up", "r", "l")];
}

function siteWorker(): PartBuilder {
  const b = parts.part("Site worker", { type: "Hi-vis vest and hard hat", category: "generic" });
  const { skin, ball, slab, block, rod, other, hang, angles, slide, done } = sculpt(b);
  const VEST = "#c9f227", BAND = "#f3f6f4", HAT = "#ffb81c", SKIN = "#c98d66", HAIR = "#3a2618", SHIRT = "#2d5fa8", DENIM = "#2b3a55", BLACK = "#1c2026", LEATHER = "#7a4a26", BOOT = "#a8682f", WHITE = "#fbfcfc";
  angles({ look: [-60, 60], lean: [-20, 60], tilt: [-20, 80], hip_l: [-60, 110], hip_r: [-60, 110], knee_l: [0, 150], knee_r: [0, 150], shoulder_l: [-90, 180], shoulder_r: [-90, 180], elbow_l: [0, 150], elbow_r: [0, 150] });
  slide("drop", -200, 600);

  hang("core", "ground", [block(BAND, [120, 0, 992], [10, 46, 34])], "z", [0, 0, 0], "-drop", "prismatic");
  hang("pelvis", "core", [
    skin("plan", DENIM, [[850, 80, 120], [890, 112, 162], [960, 116, 166], [1010, 108, 158]]),
    skin("plan", LEATHER, [[988, 114, 164], [1028, 113, 162]]),
    // A pouch on each side, a hammer in the right one and a tape on the left.
    skin("plan", LEATHER, [[850, 58, 26, -10, 178], [900, 66, 32, -10, 184], [1000, 62, 26, -10, 176]], 4), skin("plan", LEATHER, [[850, 58, 26, -10, -178], [900, 66, 32, -10, -184], [1000, 62, 26, -10, -176]], 4),
    rod(HAT, "z", [-20, -186, 985], 26, 190), block(BLACK, [-14, -186, 1072], [120, 30, 34]), block(HAT, [18, 186, 985], [52, 30, 44]),
  ], "y", [0, 0, 960], "tilt");

  const brace = (x: number) => skin("plan", BAND, [[1275, 7, 24, x * 1.15, 96], [1360, 7, 24, x * 1.14, 96], [1418, 7, 24, x * 0.98, 92], [1462, 8, 22, x * 0.66, 82]], 6);
  const braces = [brace(108), brace(-108)];
  hang("chest", "pelvis", [
    skin("plan", VEST, [[1012, 114, 166], [1060, 116, 170], [1200, 124, 182], [1330, 128, 196], [1400, 112, 192], [1450, 84, 150], [1488, 58, 80]]),
    skin("plan", BAND, [[1100, 124, 180], [1145, 126, 183]]), skin("plan", BAND, [[1215, 131, 190], [1260, 133, 194]]),
    ...braces, ...other(braces),
    block(BLACK, [123, 0, 1030], [12, 8, 400]),
    // A radio on the left, a badge on the right.
    block(BLACK, [134, 78, 1300], [26, 44, 78]), rod(BLACK, "z", [134, 92, 1420], 9, 100), block(WHITE, [131, -84, 1290], [10, 60, 84]), block(SHIRT, [135, -84, 1338], [6, 40, 28]),
    skin("plan", SHIRT, [[1462, 70, 84], [1505, 58, 62], [1530, 54, 56, 4]]), skin("plan", SKIN, [[1490, 46, 48, 2], [1570, 46, 48, 6]]),
  ], "y", [0, 0, 1010], "lean");

  const eye = [ball(WHITE, 81, 31, 1652, 15), ball("#2a1d14", 88, 30, 1652, 10), skin("plan", SKIN, [[1661, 13, 19, 85, 32], [1668, 14, 20, 85, 32], [1690, 6, 16, 86, 32]]), block(HAIR, [94, 33, 1681], [12, 36, 7]), skin("plan", SKIN, [[1614, 10, 5, 2, 74], [1640, 20, 11, 0, 78], [1664, 16, 8, -2, 76]])];
  const ridge = (y: number, up: number) => slab("side", HAT, [[-120, 1745], [-106, 1790 + up], [-62, 1820 + up], [0, 1832 + up], [58, 1822 + up], [100, 1792 + up], [116, 1745]], y - 7, y + 7);
  hang("head", "chest", [
    skin("plan", SKIN, [[1530, 34, 30, 22], [1545, 66, 50, 16], [1580, 86, 64, 8], [1630, 95, 74, 2], [1690, 97, 77, 0], [1750, 92, 74, -4], [1790, 60, 50, -6]], 2.3, 20),
    skin("plan", SKIN, [[1598, 10, 15, 98], [1614, 18, 16, 98], [1640, 12, 11, 96], [1664, 5, 7, 93]]),
    slab("front", "#8f4538", [[-29, 1583], [-16, 1573], [0, 1570], [16, 1573], [29, 1583], [15, 1579], [0, 1577], [-15, 1579]], 70, 95),
    skin("plan", HAIR, [[1588, 46, 60, -46], [1650, 62, 80, -38], [1730, 70, 82, -34]]),
    ...eye, ...other(eye),
    skin("plan", HAT, [[1722, 124, 100, -2], [1750, 122, 99, -2], [1788, 108, 88, -2], [1814, 80, 66, -2], [1828, 40, 34, -2]], 2.2, 24),
    skin("plan", HAT, [[1712, 134, 110, -2], [1726, 130, 106, -2]], 2.2, 24), skin("plan", HAT, [[1706, 62, 86, 96], [1714, 68, 90, 92], [1728, 50, 84, 88]]),
    ridge(0, 6), ridge(-38, -3), ridge(38, -3),
  ], "y", [0, 0, 1548], "-look");

  const upperArm = [skin("plan", SHIRT, [[1105, 38, 36, 0, 232], [1230, 45, 41, 0, 228], [1340, 54, 48, 0, 218], [1405, 54, 46, 0, 206], [1436, 28, 24, 0, 196]]), skin("plan", VEST, [[1378, 60, 52, 0, 212], [1412, 57, 49, 0, 206], [1444, 28, 24, 0, 194]])];
  const foreArm = [
    skin("plan", SHIRT, [[935, 30, 28, 0, 232], [1060, 41, 37, 0, 233], [1120, 40, 37, 0, 232], [1148, 24, 22, 0, 232]]),
    skin("plan", LEATHER, [[898, 34, 30, 0, 231], [948, 37, 33, 0, 231]]),
    skin("plan", LEATHER, [[752, 20, 12, 12, 226], [785, 36, 17, 8, 226], [840, 42, 19, 4, 228], [905, 32, 24, 0, 231]], 3), skin("plan", LEATHER, [[800, 9, 9, 58, 222], [838, 13, 12, 50, 222], [880, 14, 13, 32, 226]]),
  ];
  const thigh = [skin("plan", DENIM, [[480, 50, 48, 6, 92], [540, 63, 58, 5, 92], [700, 77, 70, 3, 90], [860, 92, 82, 0, 88], [935, 88, 78, 0, 84], [975, 50, 46, 0, 80]])];
  const shin = [
    skin("plan", DENIM, [[135, 57, 54, 0, 93], [200, 53, 50, -3, 93], [360, 61, 56, -8, 93], [470, 60, 56, 0, 92], [530, 44, 42, 4, 92]]),
    skin("plan", BAND, [[252, 60, 56, -5, 93], [292, 61, 57, -6, 93]]), skin("front", BLACK, [[40, 48, 70, 92, 468], [66, 42, 62, 92, 468], [78, 24, 40, 92, 468]], 3),
  ];
  const foot = [skin("plan", BOOT, [[20, 144, 50, 44, 94], [48, 142, 51, 44, 94], [82, 112, 48, 26, 94], [112, 72, 48, 6, 94], [165, 58, 53, 0, 94]], 2.6), skin("plan", BLACK, [[0, 150, 55, 45, 94], [22, 148, 54, 45, 94]], 3), skin("plan", LEATHER, [[24, 40, 47, 150, 94], [62, 36, 44, 144, 94], [80, 20, 32, 132, 94]], 2.6)];
  for (const { s, k } of sides) {
    const of = (ids: string[]) => (s > 0 ? ids : other(ids));
    hang(`upper_arm_${k}`, "chest", of(upperArm), "y", [0, s * 206, 1400], `-shoulder_${k}`);
    hang(`fore_arm_${k}`, `upper_arm_${k}`, of(foreArm), "y", [0, s * 232, 1125], `-elbow_${k}`);
    hang(`thigh_${k}`, "pelvis", of(thigh), "y", [0, s * 90, 930], `-hip_${k}`);
    hang(`shin_${k}`, `thigh_${k}`, of(shin), "y", [4, s * 92, 500], `knee_${k}`);
    hang(`foot_${k}`, `shin_${k}`, of(foot), "y", [0, s * 94, 88], `(hip_${k} - knee_${k}) * 0.85`);
  }
  done();
  return b.avatar({
    eyeHeight: mm(1650), look: "look", hands: { hand: LEATHER, sleeve: SHIRT },
    motions: [
      { when: "still", seconds: 4, poses: [{ name: "Breathe in", values: { lean: 0, shoulder_l: 4, shoulder_r: 4, elbow_l: 14, elbow_r: 14 } }, { name: "Breathe out", values: { lean: 2, shoulder_l: 0, shoulder_r: 0, elbow_l: 18, elbow_r: 18 } }] },
      { when: "walk", stride: mm(1450), poses: steps([25, 2, -21, 18], [4, 8, 18, 60], 26, 32, 50).map((p) => ({ ...p, values: { ...p.values, lean: 5 } })) },
      { when: "crouch", stride: mm(1200), poses: [{ name: "Low left", values: { hip_l: 88, hip_r: 62, knee_l: 128, knee_r: 122, lean: 24, shoulder_l: 30, shoulder_r: 50, elbow_l: 60, elbow_r: 60, drop: 440 } }, { name: "Low right", values: { hip_l: 62, hip_r: 88, knee_l: 122, knee_r: 128, lean: 24, shoulder_l: 50, shoulder_r: 30, elbow_l: 60, elbow_r: 60, drop: 440 } }] },
      { when: "air", seconds: 2.4, poses: [{ name: "Fly", values: { tilt: 52, lean: 0, shoulder_l: -10, shoulder_r: 168, elbow_l: 24, elbow_r: 4, hip_l: -8, hip_r: 14, knee_l: 18, knee_r: 40, drop: 0 } }, { name: "Drift", values: { tilt: 58, lean: 0, shoulder_l: -18, shoulder_r: 160, elbow_l: 30, elbow_r: 8, hip_l: -14, hip_r: 20, knee_l: 24, knee_r: 48, drop: -30 } }] },
      { when: "climb", stride: mm(900), poses: climbing({ lean: 4 }) },
      { when: "use", poses: [{ name: "Reach", values: { shoulder_r: 86, elbow_r: 6 } }] },
    ],
  });
}

function robot(): PartBuilder {
  const b = parts.part("Survey robot", { type: "Two-legged, jet pack", category: "generic" });
  const { skin, ball, block, rod, other, hang, angles, slide, done } = sculpt(b);
  const SHELL = "#eef2f5", DARK = "#2a313b", STEEL = "#9aa6b2", ACCENT = "#ff7a1a", GLOW = "#4df0ff", FLAME = "#ffc93c", SCREEN = "#0d1620";
  angles({ look: [-50, 50], turn: [-60, 60], tilt: [-20, 60], hip_l: [-60, 100], hip_r: [-60, 100], knee_l: [0, 140], knee_r: [0, 140], shoulder_l: [-90, 170], shoulder_r: [-90, 170], elbow_l: [0, 140], elbow_r: [0, 140], grip: [0, 40, 12] });
  slide("drop", -200, 500);
  slide("thrust", 0, 260);
  const box = (rings: readonly Ring[], material = SHELL, on: View = "plan") => skin(on, material, rings, 5, 20);

  hang("core", "ground", [rod(STEEL, "z", [0, 0, 930], 120, 120)], "z", [0, 0, 0], "-drop", "prismatic");
  hang("hips", "core", [box([[800, 70, 100], [830, 100, 135], [900, 104, 140], [925, 80, 110]], DARK), rod(ACCENT, "x", [104, 0, 865], 56, 14)], "y", [0, 0, 900], "tilt");
  const nozzle = [skin("plan", STEEL, [[1010, 46, 46, -205, 88], [1060, 34, 34, -205, 88], [1080, 40, 40, -205, 88]]), skin("plan", SHELL, [[1075, 48, 48, -205, 88], [1100, 58, 58, -205, 88], [1330, 58, 58, -205, 88], [1380, 34, 34, -205, 88]])];
  const vents = [0, 1, 2, 3].map((i) => block(DARK, [152, 105, 1090 + i * 26], [8, 52, 10]));
  hang("trunk", "hips", [
    box([[960, 80, 110], [990, 125, 165], [1130, 145, 200], [1330, 150, 215], [1390, 130, 195], [1420, 80, 120]]),
    box([[1215, 156, 120], [1335, 156, 120]], SCREEN), rod(GLOW, "x", [156, -62, 1275], 62, 12), block(GLOW, [156, 40, 1300], [10, 92, 10]), block(GLOW, [156, 24, 1272], [10, 60, 10]), block(ACCENT, [156, 32, 1244], [10, 76, 10]),
    ...vents, ...other(vents), ...nozzle, ...other(nozzle), box([[1090, 40, 120, -160], [1360, 40, 120, -160]], DARK), rod(STEEL, "z", [0, 0, 1440], 90, 90),
  ], "z", [0, 0, 960], "turn");
  const flame = [skin("plan", FLAME, [[1066, 4, 4, -205, 88], [1140, 22, 22, -205, 88], [1290, 34, 34, -205, 88]]), skin("plan", ACCENT, [[1100, 4, 4, -205, 88], [1180, 28, 28, -205, 88], [1290, 38, 38, -205, 88]])];
  hang("flames", "trunk", [...flame, ...other(flame)], "z", [0, 0, 0], "-thrust", "prismatic");

  const face = [skin("front", GLOW, [[128, 24, 32, 62, 1650], [138, 22, 30, 62, 1650]], 3), rod(ACCENT, "y", [0, 172, 1640], 120, 30), rod(DARK, "y", [0, 190, 1640], 70, 16)];
  hang("head", "trunk", [
    box([[1490, 90, 120], [1515, 122, 158], [1640, 130, 168], [1745, 122, 158], [1775, 80, 115]]), box([[120, 135, 98, 0, 1640], [134, 128, 90, 0, 1640]], SCREEN, "front"), ...face, ...other(face),
    skin("front", GLOW, [[128, 34, 6, 0, 1582], [138, 32, 5, 0, 1582]]), rod(STEEL, "z", [-40, 70, 1840], 12, 160), ball(ACCENT, -40, 70, 1930, 24), box([[1770, 60, 60], [1792, 45, 45]], ACCENT),
  ], "y", [0, 0, 1500], "-look");

  const upperArm = [ball(ACCENT, 0, 265, 1330, 72), rod(DARK, "z", [0, 285, 1210], 66, 200), rod(STEEL, "z", [34, 285, 1210], 18, 170)];
  const foreArm = [ball(ACCENT, 0, 285, 1090, 46), box([[850, 50, 48, 0, 285], [880, 62, 58, 0, 285], [1010, 58, 54, 0, 285], [1060, 34, 32, 0, 285]]), skin("plan", GLOW, [[930, 64, 60, 0, 285], [946, 64, 60, 0, 285]], 5, 20), rod(DARK, "z", [0, 285, 840], 70, 40)];
  const finger = (x: number, y: number) => skin("plan", STEEL, [[730, 7, 7, x * 0.35, 285 + y * 0.35], [775, 12, 12, x * 1.25, 285 + y * 1.25], [830, 14, 14, x * 0.8, 285 + y * 0.8]], 3, 10);
  const jawA = [finger(38, 0)], jawB = [finger(-38, 22), finger(-38, -22)];
  const thigh = [rod(ACCENT, "y", [0, 118, 850], 130, 70), rod(DARK, "z", [0, 120, 660], 80, 340), box([[560, 54, 46, 8, 120], [590, 66, 54, 8, 120], [740, 72, 58, 6, 120], [780, 48, 40, 4, 120]])];
  const shin = [rod(ACCENT, "y", [0, 120, 480], 104, 104), box([[150, 58, 52, 0, 120], [190, 66, 58, 0, 120], [350, 78, 64, -6, 120], [430, 48, 44, 0, 120]]), skin("plan", GLOW, [[318, 80, 66, -4, 120], [332, 80, 66, -5, 120]], 5, 20)];
  const foot = [rod(DARK, "y", [0, 120, 110], 84, 84), box([[0, 150, 78, 34, 120], [30, 154, 80, 34, 120], [70, 128, 68, 26, 120], [100, 60, 50, 6, 120]]), box([[0, 158, 84, 34, 120], [16, 158, 84, 34, 120]], DARK)];
  for (const { s, k } of sides) {
    const of = (ids: string[]) => (s > 0 ? ids : other(ids));
    hang(`upper_arm_${k}`, "trunk", of(upperArm), "y", [0, s * 265, 1330], `-shoulder_${k}`);
    hang(`fore_arm_${k}`, `upper_arm_${k}`, of(foreArm), "y", [0, s * 285, 1090], `-elbow_${k}`);
    hang(`claw_front_${k}`, `fore_arm_${k}`, of(jawA), "y", [30, s * 285, 830], "-grip");
    hang(`claw_back_${k}`, `fore_arm_${k}`, of(jawB), "y", [-30, s * 285, 830], "grip");
    hang(`thigh_${k}`, "hips", of(thigh), "y", [0, s * 120, 850], `-hip_${k}`);
    hang(`shin_${k}`, `thigh_${k}`, of(shin), "y", [0, s * 120, 480], `knee_${k}`);
    hang(`foot_${k}`, `shin_${k}`, of(foot), "y", [0, s * 120, 110], `(hip_${k} - knee_${k}) * 0.9`);
  }
  done();
  const walk = steps([26, 2, -20, 18], [8, 12, 22, 54], 18, 46, 46);
  return b.avatar({
    eyeHeight: mm(1650), look: "look", hands: { hand: STEEL, sleeve: SHELL },
    motions: [
      { when: "still", seconds: 5, poses: [{ name: "Ready", values: { turn: -6, elbow_l: 38, elbow_r: 38, grip: 8, thrust: 0 } }, { name: "Scan", values: { turn: 6, elbow_l: 44, elbow_r: 44, grip: 24, thrust: 0 } }] },
      { when: "walk", stride: mm(1300), poses: walk.map((p, i) => ({ ...p, values: { ...p.values, turn: i % 2 ? 0 : (i ? 7 : -7) } })) },
      { when: "crouch", poses: [{ name: "Crouch", values: { hip_l: 74, hip_r: 74, knee_l: 122, knee_r: 122, drop: 380, elbow_l: 80, elbow_r: 80 } }] },
      { when: "air", seconds: 0.5, poses: [{ name: "Thrust", values: { thrust: 250, tilt: 24, hip_l: 6, hip_r: -6, knee_l: 24, knee_r: 34, shoulder_l: -28, shoulder_r: -28, elbow_l: 20, elbow_r: 20, turn: 0, drop: 0 } }, { name: "Flicker", values: { thrust: 200, tilt: 24, hip_l: 4, hip_r: -8, knee_l: 26, knee_r: 32, shoulder_l: -30, shoulder_r: -30, elbow_l: 20, elbow_r: 20, turn: 0, drop: -14 } }] },
      { when: "climb", stride: mm(900), poses: climbing({ turn: 0, thrust: 0, grip: 4 }) },
      { when: "use", poses: [{ name: "Reach", values: { shoulder_r: 84, elbow_r: 4, grip: 24 } }] },
    ],
  });
}

function dragon(): PartBuilder {
  const b = parts.part("Dragon", { type: "Green, 4 m wings", category: "generic" });
  const { skin, ball, slab, other, hang, angles, slide, done } = sculpt(b);
  const SCALE = "#2f9157", BACK = "#1d6a41", BELLY = "#ecd58c", WING = "#c4453a", HORN = "#f1e7cf", EYE = "#ffd21f", BLACK = "#15181c";
  angles({ look: [-40, 40], jaw: [0, 35, 4], neck: [-30, 40], tail: [-35, 35], tail_lift: [-30, 30], flap: [-50, 85, 60], bend: [-40, 150, 125], leg_fl: [-70, 70], leg_fr: [-70, 70], leg_bl: [-70, 70], leg_br: [-70, 70], shin_fl: [-100, 60], shin_fr: [-100, 60], shin_bl: [-60, 100], shin_br: [-60, 100] });
  slide("drop", -200, 400);
  const spike = (x: number, z: number, h: number) => slab("side", BACK, [[x - h * 0.75, z - 30], [x - h * 0.55, z + h], [x + h * 0.45, z - 30]], -9, 9);

  hang("trunk", "ground", [
    skin("front", SCALE, [[-900, 60, 70, 0, 800], [-760, 130, 150, 0, 790], [-520, 190, 212, 0, 780], [-250, 205, 230, 0, 790], [40, 195, 222, 0, 815], [250, 150, 178, 0, 870], [380, 100, 118, 0, 940]], 2.1, 20),
    skin("front", BELLY, [[-820, 60, 60, 0, 735], [-560, 128, 150, 0, 700], [-250, 142, 172, 0, 705], [40, 135, 166, 0, 730], [250, 106, 138, 0, 798], [380, 74, 96, 0, 892]], 2.2),
    spike(-720, 940, 62), spike(-560, 985, 78), spike(-390, 1005, 88), spike(-220, 1015, 90), spike(-50, 1020, 84), spike(110, 1025, 74),
  ], "z", [0, 0, 0], "-drop", "prismatic");
  hang("neck_low", "trunk", [
    skin("front", SCALE, [[270, 108, 122, 0, 890], [380, 96, 110, 0, 975], [470, 82, 96, 0, 1090], [530, 62, 74, 0, 1190]]), skin("front", BELLY, [[300, 74, 92, 0, 865], [410, 64, 84, 0, 960], [515, 52, 66, 0, 1080]]), spike(262, 1050, 64), spike(350, 1130, 58),
  ], "z", [330, 0, 940], "neck * 0.5");
  hang("neck_high", "neck_low", [
    skin("plan", SCALE, [[1080, 84, 76, 488], [1200, 80, 70, 522], [1330, 74, 66, 566], [1440, 72, 66, 606]]), skin("plan", BELLY, [[1090, 60, 50, 528], [1220, 56, 46, 562], [1360, 50, 44, 608]]), spike(430, 1250, 54), spike(486, 1370, 50),
  ], "z", [500, 0, 1130], "neck");
  const cheek = [
    ball(EYE, 742, 66, 1532, 27), ball(BLACK, 756, 80, 1534, 14), skin("front", BACK, [[660, 12, 10, 74, 1580], [740, 20, 16, 74, 1576], [800, 8, 8, 62, 1552]]),
    skin("front", HORN, [[330, 2, 2, 118, 1790], [430, 12, 12, 104, 1718], [540, 21, 21, 82, 1642], [640, 27, 27, 58, 1580]]),
    skin("front", HORN, [[520, 2, 2, 150, 1470], [580, 9, 9, 126, 1482], [660, 15, 15, 92, 1490]]), ball(BLACK, 1000, 30, 1512, 9),
    ...[830, 880, 930, 980].map((x) => skin("plan", HORN, [[1418, 1.5, 1.5, x, 50 - (x - 830) * 0.09], [1456, 9, 8, x, 53 - (x - 830) * 0.09]], 2, 8)),
  ];
  hang("head", "neck_high", [
    skin("front", SCALE, [[540, 46, 50, 0, 1470], [600, 82, 80, 0, 1488], [690, 92, 86, 0, 1498], [780, 76, 66, 0, 1492], [890, 57, 47, 0, 1478], [980, 51, 40, 0, 1474], [1030, 34, 26, 0, 1472]], 2.4, 20), ...cheek, ...other(cheek), spike(610, 1580, 44),
  ], "y", [590, 0, 1450], "-look");
  const fang = [skin("plan", HORN, [[1412, 8, 7, 985, 32], [1450, 1.5, 1.5, 985, 34]], 2, 8)];
  hang("jaw", "head", [skin("front", SCALE, [[660, 62, 26, 0, 1420], [800, 55, 24, 0, 1412], [940, 43, 19, 0, 1412], [1000, 24, 10, 0, 1414]]), skin("front", "#d8596b", [[720, 34, 8, 0, 1438], [900, 28, 7, 0, 1436], [975, 12, 4, 0, 1432]]), ...fang, ...other(fang)], "y", [680, 0, 1425], "jaw");

  hang("tail_1", "trunk", [skin("front", SCALE, [[-1300, 72, 76, 0, 690], [-1060, 96, 102, 0, 752], [-840, 118, 132, 0, 795]]), skin("front", BELLY, [[-1290, 48, 56, 0, 664], [-1060, 66, 76, 0, 720], [-840, 82, 100, 0, 756]]), spike(-900, 895, 56), spike(-1060, 845, 50), spike(-1210, 795, 44)], "z", [-840, 0, 800], "tail * 0.6");
  hang("tail_2", "tail_1", [skin("front", SCALE, [[-1780, 40, 42, 0, 600], [-1530, 56, 60, 0, 632], [-1280, 75, 79, 0, 694]]), spike(-1370, 740, 38), spike(-1520, 684, 34), spike(-1660, 650, 30)], "z", [-1290, 0, 690], "tail");
  hang("tail_3", "tail_2", [skin("front", SCALE, [[-2180, 12, 12, 0, 640], [-1980, 26, 26, 0, 604], [-1765, 42, 44, 0, 601]]), slab("plan", WING, [[-2130, 0], [-2210, 92], [-2400, 0], [-2210, -92]], 630, 650)], "y", [-1770, 0, 600], "tail_lift");

  const Z = 960;
  const bone = (from: readonly [number, number], to: readonly [number, number], r: number) => skin("side", BACK, [[from[1], r, r, from[0], Z], [to[1], r * 0.45, r * 0.45, to[0], Z]], 2, 10);
  const inner = [ball(SCALE, 90, 150, Z - 20, 78), skin("side", BACK, [[120, 34, 34, 100, Z], [430, 27, 27, 170, Z], [830, 21, 21, 210, Z]]), slab("plan", WING, [[110, 110], [170, 430], [210, 830], [-500, 830], [-330, 640], [-440, 420], [-330, 260], [-420, 110]], Z - 5, Z + 5), bone([205, 822], [-490, 826.9], 14)];
  const outer = [slab("plan", WING, [[210, 830], [150, 1300], [20, 1900], [-130, 1560], [-300, 1470], [-300, 1210], [-470, 1080], [-400, 950], [-500, 830]], Z - 4, Z + 4), ball(BACK, 210, 830, Z, 26), bone([210, 830], [25, 1890], 19), bone([200, 840], [-295, 1465], 14), bone([195, 836], [-465, 1078], 13), skin("side", HORN, [[826, 2, 2, 300, Z + 10], [832, 14, 14, 226, Z]], 2, 8)];
  const foreLeg = [skin("plan", SCALE, [[470, 50, 44, 120, 178], [600, 68, 56, 130, 180], [740, 92, 70, 150, 172], [840, 70, 54, 155, 158]])];
  const claws = (x: number, y: number) => [-34, 0, 34].map((d) => skin("front", HORN, [[x, 14, 15, y + d, 18], [x + 52, 2, 2, y + d * 1.15, 5]], 2, 8));
  const paw = (x: number, y: number) => [skin("plan", SCALE, [[0, 84, 58, x + 26, y], [38, 80, 56, x + 24, y], [88, 48, 42, x + 4, y], [150, 40, 36, x, y]], 2.4), ...claws(x + 92, y)];
  const foreShin = [skin("plan", SCALE, [[90, 42, 38, 160, 182], [230, 37, 34, 152, 182], [400, 46, 40, 128, 180], [500, 48, 42, 120, 178]]), ...paw(160, 182)];
  const hindLeg = [skin("plan", SCALE, [[430, 56, 48, -560, 190], [560, 92, 66, -580, 190], [720, 130, 84, -600, 176], [860, 98, 62, -600, 150]])];
  const hindShin = [skin("plan", SCALE, [[90, 44, 40, -590, 192], [220, 42, 38, -625, 192], [360, 52, 45, -600, 192], [470, 56, 48, -562, 190]]), ...paw(-590, 192)];
  for (const { s, k } of sides) {
    const of = (ids: string[]) => (s > 0 ? ids : other(ids));
    const up = s > 0 ? "" : "-";
    hang(`wing_inner_${k}`, "trunk", of(inner), "x", [0, s * 130, Z], `${up}flap`);
    hang(`wing_outer_${k}`, `wing_inner_${k}`, of(outer), "x", [0, s * 830, Z], s > 0 ? "-bend" : "bend");
    hang(`fore_leg_${k}`, "trunk", of(foreLeg), "y", [150, s * 170, 760], `-leg_f${k}`);
    hang(`fore_shin_${k}`, `fore_leg_${k}`, of(foreShin), "y", [122, s * 178, 485], `-shin_f${k}`);
    hang(`hind_leg_${k}`, "trunk", of(hindLeg), "y", [-600, s * 176, 740], `-leg_b${k}`);
    hang(`hind_shin_${k}`, `hind_leg_${k}`, of(hindShin), "y", [-562, s * 190, 450], `-shin_b${k}`);
  }
  done();
  // Diagonal legs move together.
  const trot = [0, 1, 2, 3].map((i) => {
    const swing = [24, 2, -20, 0], fold = [0, 0, 10, 34], far = (i + 2) % 4;
    const at = (list: readonly number[], n: number) => list[n] ?? 0;
    return { name: ["Reach", "Pass", "Push off", "Swing"][i], values: { leg_fl: at(swing, i), leg_br: at(swing, i), leg_fr: at(swing, far), leg_bl: at(swing, far), shin_fl: -at(fold, i), shin_br: at(fold, i) * 0.8 - 6, shin_fr: -at(fold, far), shin_bl: at(fold, far) * 0.8 - 6, tail: [18, 0, -18, 0][i] ?? 0, neck: [-6, 0, 6, 0][i] ?? 0, flap: i % 2 ? 62 : 56, bend: i % 2 ? 128 : 122, drop: i % 2 ? 0 : 16 } };
  });
  const tucked = { leg_fl: -40, leg_fr: -40, shin_fl: -70, shin_fr: -70, leg_bl: -58, leg_br: -58, shin_bl: 20, shin_br: 20, drop: 0 };
  return b.avatar({
    eyeHeight: mm(1540), look: "look", hands: { hand: SCALE, sleeve: BACK },
    motions: [
      { when: "still", seconds: 6, poses: [{ name: "Rest", values: { tail: -16, tail_lift: 4, neck: -8, jaw: 3, flap: 60, bend: 126 } }, { name: "Watch", values: { tail: 16, tail_lift: 14, neck: 8, jaw: 10, flap: 65, bend: 120 } }] },
      { when: "walk", stride: mm(1500), poses: trot },
      { when: "crouch", poses: [{ name: "Stalk", values: { drop: 210, leg_fl: 44, leg_fr: 44, shin_fl: -92, shin_fr: -92, leg_bl: -46, leg_br: -46, shin_bl: 90, shin_br: 90, flap: 72, bend: 138, neck: 0 } }] },
      {
        when: "air", seconds: 1.1,
        poses: [
          { name: "Wings up", values: { ...tucked, flap: 58, bend: 22, tail: 0, tail_lift: -8, jaw: 4, neck: 0 } },
          { name: "Downstroke", values: { ...tucked, flap: 8, bend: -14, tail: 0, tail_lift: 4, jaw: 4, neck: 0, drop: 30 } },
          { name: "Wings down", values: { ...tucked, flap: -34, bend: 6, tail: 0, tail_lift: 12, jaw: 14, neck: 0, drop: -40 } },
          { name: "Upstroke", values: { ...tucked, flap: 12, bend: 58, tail: 0, tail_lift: 0, jaw: 6, neck: 0, drop: -10 } },
        ],
      },
      // Too heavy to hang on: it flutters up beside what its wearer climbs.
      { when: "climb", stride: mm(700), poses: [{ name: "Flutter up", values: { ...tucked, flap: 46, bend: 30 } }, { name: "Flutter down", values: { ...tucked, flap: 2, bend: 10 } }] },
    ],
  });
}

export default defineScript({
  kind: "layout",
  notes: { publicNote: "Made three avatars to wear in Walk (a site worker, a robot and a dragon) and stood one of each on a small floor." },
  reads: { levels: true },
  parameters: {},
  run(ctx) {
    const avatars = [
      { typeId: "example.avatar-worker", mark: "AVATAR-1", x: 0, part: siteWorker() },
      { typeId: "example.avatar-robot", mark: "AVATAR-2", x: 1600, part: robot() },
      { typeId: "example.avatar-dragon", mark: "AVATAR-3", x: 4400, part: dragon() },
    ];
    ctx.edit({ type: "save_part_types", types: avatars.map(({ typeId, part }) => ({ typeId, definition: part.build() })) });
    const level = building.level(ctx, { name: "Changing room", elevation: mm(0) });
    const at = (x: number, y: number) => ({ x: mm(x), y: mm(y) });
    building.floor(ctx, { level, points: [at(-1500, -3000), at(7500, -3000), at(7500, 4000), at(-1500, 4000)], thickness: mm(150) });
    // Wearing one needs no placed part. These stand here to be looked at, facing the camera.
    for (const { typeId, mark, x } of avatars) equipment.place(ctx, { level, type: typeId, mark, at: at(x, 0), rotationDeg: -90 });
    ctx.label("Make three avatars: press W in 3D, then choose one under Avatar");
  },
});
