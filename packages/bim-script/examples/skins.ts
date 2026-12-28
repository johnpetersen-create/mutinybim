/**
 * Two things that bend: a machine arm with a hydraulic hose along it, and a
 * fox to wear while walking with others. Each has a `skin`: one smooth surface
 * through rings of points that follows several bodies at once, so it bends
 * where solids would come apart.
 *
 * A skin knows nothing of hoses or foxes. Draw rings along a wing, a sleeve, a
 * tarpaulin or a strap, and it follows whatever bodies the part has.
 *
 * Run it: `npm run example -- skins`. Then press W in 3D, use the arm, or
 * choose the fox under Avatar.
 */
import { building, defineScript, equipment, parts, units, type PartBuilder, type PartSkinPatch, type PartSkinRing } from "@permitzip/bim-script";

const mm = units.mm;
type Point = readonly [x: number, y: number, z: number];

/** Bodies hung from joints, one line each. */
function skeleton(b: PartBuilder) {
  const bodies: { id: string; name: string; features: string[] }[] = [];
  const joints: { kind: "revolute" | "prismatic"; id: string; name: string; parent: string; child: string; axis: { at: { x: number; y: number; z: number }; along: "x" | "y" | "z" }; value: { formula: string } }[] = [];
  return {
    hang(id: string, parent: string, along: "x" | "y" | "z", [x, y, z]: Point, formula: string, features: string[] = [], kind: "revolute" | "prismatic" = "revolute") {
      bodies.push({ id, name: id, features });
      joints.push({ kind, id: `${id}_joint`, name: `${id} joint`, parent, child: id, axis: { at: { x, y, z }, along }, value: { formula } });
    },
    done: () => b.mechanism({ bodies, joints, closures: [] }),
  };
}

const STEEL = "#e0a11b";
const DARK = "#26292c";

/** A lifting arm on a post. The hose is tied to the post at one end and the arm at the other; between them it bends. */
function liftingArm() {
  const b = parts.part("Lifting arm", { type: "1.6 m", category: "generic", description: "Swings up on its post, with a hydraulic hose that bends at the pivot." });
  b.instanceParam("lift", { label: "Lift", kind: "angle", default: 0, min: 0, max: 65 });
  b.box({ length: mm(420), width: mm(420), height: mm(40) }, { id: "foot", material: DARK });
  b.box({ length: mm(180), width: mm(160), height: mm(1120) }, { base: mm(40), id: "post", material: STEEL });
  b.cylinder({ diameter: mm(90), length: mm(260), axis: "y" }, { z: mm(1100), id: "pin", material: DARK });
  b.extrude(parts.polygon([[mm(-90), mm(1030)], [mm(1500), mm(1060)], [mm(1560), mm(1100)], [mm(1500), mm(1140)], [mm(-90), mm(1180)]], { fillet: mm(15) }), { on: "side", from: mm(-45), to: mm(45), id: "beam", material: STEEL });
  b.cylinder({ diameter: mm(60), length: mm(150), axis: "y" }, { x: mm(1500), z: mm(1100), id: "eye", material: DARK });
  const { hang, done } = skeleton(b);
  hang("arm", "ground", "y", [0, 0, 1100], "-lift", ["beam", "eye"]);
  done();
  const hose = (y: number): PartSkinPatch => {
    // `arm`: how much of a ring goes with the arm, a little more at each, so the hose bends evenly and not at one ring.
    const ring = (x: number, z: number, arm: number): PartSkinRing => ({ at: [mm(x), mm(y), mm(z)], radius: mm(13), follow: { ground: Math.round((1 - arm) * 100) / 100, arm } });
    const collar = (x: number, z: number, follow: string, facing: Point): PartSkinRing[] => [-28, -26, 26, 28].map((d, i) => ({ at: [mm(x + facing[0] * d), mm(y), mm(z + facing[2] * d)], radius: mm(i % 3 ? 18 : 14), facing, follow, sharp: true }));
    return {
      around: 10, material: "#17191b",
      rings: [...collar(-118, 380, "ground", [0, 0, 1]), ring(-118, 460, 0), ring(-128, 700, 0), ring(-155, 900, 0.06), ring(-165, 1080, 0.27), ring(-90, 1235, 0.54), ring(70, 1260, 0.78), ring(260, 1215, 0.97), ring(420, 1190, 1), ...collar(640, 1185, "arm", [1, 0, 0])],
      materials: [{ material: "#b8bcc0", rings: [0, 3] }, { material: "#b8bcc0", rings: [12, 16] }],
    };
  };
  b.skin({ id: "hoses", patches: [hose(26), hose(-26)] });
  b.interaction({ id: "arm", name: "Lifting arm", trigger: "use", seconds: 2.5, states: [{ name: "Down", action: "Lower", values: { lift: 0 } }, { name: "Up", action: "Lift", values: { lift: 65 } }] });
  return b.build();
}

const FUR = "#c8622b";
const CREAM = "#efe6d8";
const SOCK = "#2b211d";
/** The other side of the fox, on the bodies there. */
const RIGHT = { across: "y", bodies: Object.fromEntries(["fore", "hind"].flatMap((leg) => ["thigh", "shin", "paw"].map((part) => [`${leg}_${part}_l`, `${leg}_${part}_r`]))) } as const;

/** One patch from tail to nose; legs, ears and eyes grow from it. */
function fox() {
  const b = parts.part("Fox avatar", { type: "Fox", category: "generic", description: "A fox to wear while walking with others." });
  for (const [name, min, max] of [["fore_l", -45, 45], ["fore_r", -45, 45], ["hind_l", -45, 45], ["hind_r", -45, 45], ["wrist_l", -5, 80], ["wrist_r", -5, 80], ["hock_l", -60, 30], ["hock_r", -60, 30], ["tail", -40, 60], ["wag", -30, 30], ["gaze", -35, 40]] as const) {
    b.instanceParam(name, { label: name.replace("_", " "), kind: "angle", default: 0, min, max });
  }
  b.instanceParam("drop", { label: "Drop", kind: "length", default: 0, min: -20, max: 160 });
  const { hang, done } = skeleton(b);
  hang("trunk", "ground", "z", [-200, 0, 560], "-drop", [], "prismatic");
  hang("chest", "trunk", "y", [60, 0, 580], "gaze * 0.1");
  hang("neck", "chest", "y", [300, 0, 620], "-gaze * 0.4");
  hang("head", "neck", "y", [430, 0, 790], "-gaze * 0.6");
  hang("tail_a", "trunk", "y", [-330, 0, 590], "tail");
  hang("tail_b", "tail_a", "z", [-480, 0, 560], "wag");
  hang("tail_c", "tail_b", "z", [-660, 0, 520], "wag");
  for (const [k, s] of [["l", 1], ["r", -1]] as const) {
    hang(`fore_thigh_${k}`, "chest", "y", [240, s * 80, 500], `-fore_${k}`);
    hang(`fore_shin_${k}`, `fore_thigh_${k}`, "y", [225, s * 85, 310], `wrist_${k}`);
    hang(`fore_paw_${k}`, `fore_shin_${k}`, "y", [235, s * 85, 60], `fore_${k} - wrist_${k} * 0.6`);
    hang(`hind_thigh_${k}`, "trunk", "y", [-240, s * 75, 520], `-hind_${k}`);
    hang(`hind_shin_${k}`, `hind_thigh_${k}`, "y", [-200, s * 85, 320], `-hock_${k}`);
    hang(`hind_paw_${k}`, `hind_shin_${k}`, "y", [-275, s * 85, 60], `hind_${k} + hock_${k} * 0.6`);
  }
  done();
  // The first point of each ring is below, so cream runs along under the fox.
  const ring = (x: number, z: number, across: number, up: number, facing: Point, follow?: string): PartSkinRing => ({ at: [mm(x), 0, mm(z)], radius: mm(up), across: mm(across), facing, toward: [0, 0, -1], ...(follow ? { follow } : {}) });
  const along: PartSkinRing[] = [
    ring(-908, 470, 0, 0, [1, 0, 0]), ring(-900, 471, 14, 14, [1, 0, 0]), ring(-870, 474, 34, 36, [1, 0, 0]), ring(-790, 485, 62, 64, [1, 0, 0]), ring(-690, 505, 74, 76, [1, 0, 0.1]), ring(-570, 535, 66, 68, [1, 0, 0.2]), ring(-460, 565, 44, 46, [1, 0, 0.2]), ring(-375, 588, 34, 36, [1, 0, 0]),
    ring(-325, 575, 72, 78, [1, 0, 0]), ring(-240, 560, 98, 112, [1, 0, 0]), ring(-120, 565, 96, 104, [1, 0, 0]), ring(20, 560, 100, 116, [1, 0, 0]), ring(160, 560, 106, 134, [1, 0, 0]), ring(265, 580, 96, 132, [1, 0, 0.35]), ring(335, 645, 78, 104, [1, 0, 0.8]), ring(385, 725, 72, 86, [1, 0, 1.1]),
    ring(425, 785, 84, 84, [1, 0, 0.45], "head"), ring(480, 800, 92, 76, [1, 0, 0], "head"), ring(530, 790, 78, 62, [1, 0, -0.2], "head"), ring(575, 772, 44, 42, [1, 0, -0.25], "head"), ring(640, 756, 27, 27, [1, 0, -0.2], "head"), ring(690, 748, 20, 20, [1, 0, -0.1], "head"), ring(708, 750, 13, 13, [1, 0, 0], "head"), ring(718, 752, 8, 8, [1, 0, 0], "head"), ring(721, 752, 0, 0, [1, 0, 0], "head"),
  ];
  const leg = (rows: readonly (readonly [x: number, y: number, z: number, r: number, across?: number, facing?: Point])[]): PartSkinPatch => ({
    around: 10,
    rings: rows.map(([x, y, z, r, across = r, facing = [0, 0, -1]]) => ({ at: [mm(x), mm(y), mm(z)], radius: mm(r), across: mm(across), facing, toward: [1, 0, 0] })),
    materials: [{ material: SOCK, rings: [5, 20] }],
  });
  const foreleg = leg([[215, 50, 590, 50, 24], [222, 72, 520, 66, 34], [230, 82, 430, 48, 32], [226, 85, 350, 34, 26], [224, 85, 290, 28, 24], [228, 85, 220, 24, 21], [234, 85, 130, 21, 19], [240, 85, 70, 24, 22], [262, 85, 36, 40, 27], [268, 85, 12, 42, 28], [266, 85, 0, 36, 24]]);
  const hindleg = leg([[-250, 45, 610, 60, 24], [-240, 70, 540, 88, 36], [-215, 82, 440, 72, 36], [-195, 86, 350, 46, 30], [-215, 86, 280, 32, 24], [-255, 86, 205, 25, 20], [-272, 86, 130, 22, 18], [-268, 85, 70, 24, 21], [-248, 85, 36, 40, 27], [-242, 85, 12, 42, 28], [-244, 85, 0, 36, 24]]);
  const ear: PartSkinPatch = {
    around: 8, material: SOCK,
    rings: ([[455, 50, 850, 14, 36], [450, 58, 885, 13, 32], [444, 66, 925, 9, 21], [440, 72, 960, 0, 0]] as const).map(([x, y, z, radius, across]) => ({ at: [mm(x), mm(y), mm(z)], radius: mm(radius), across: mm(across), facing: [-0.1, 0.22, 1], toward: [1, 0.25, 0], follow: "head" })),
    materials: [{ material: CREAM, rings: [0, 2], points: [6, 8] }, { material: CREAM, rings: [0, 2], points: [0, 2] }],
  };
  const eye: PartSkinPatch = {
    around: 8, material: "#120c08",
    rings: ([[-11, 0], [-7, 9], [0, 12], [6, 8.5], [9, 0]] as const).map(([out, radius]) => ({ at: [mm(530 + out * 0.5), mm(70 + out * 0.8), mm(821 + out * 0.3)], radius: mm(radius), facing: [0.5, 0.8, 0.3], follow: "head" })),
  };
  b.skin({
    id: "coat", material: FUR,
    patches: [
      { around: 16, rings: along, materials: [{ material: CREAM, points: [0, 3], rings: [10, 22] }, { material: CREAM, points: [13, 16], rings: [10, 22] }, { material: CREAM, rings: [0, 3] }, { material: SOCK, rings: [22, 25] }] },
      ...[foreleg, hindleg, ear, eye].flatMap((patch) => [patch, parts.mirrorSkin(patch, RIGHT)]),
    ],
  });
  const trot = (i: number) => {
    const swing = [26, 4, -26, -4];
    const lift = [4, 0, 14, 62];
    const [a, c] = [i % 4, (i + 2) % 4];
    return { fore_l: swing[a]!, fore_r: swing[c]!, hind_l: swing[c]!, hind_r: swing[a]!, wrist_l: lift[a]!, wrist_r: lift[c]!, hock_l: -lift[c]! * 0.7, hock_r: -lift[a]! * 0.7, drop: i % 2 ? 0 : 14, tail: i % 2 ? 6 : 0 };
  };
  b.avatar({
    eyeHeight: mm(1000), look: "gaze", hands: { hand: SOCK, sleeve: FUR },
    motions: [
      { when: "still", seconds: 3, poses: [{ values: { wag: 12, tail: -8 } }, { values: { wag: -12, tail: -2 } }] },
      { when: "walk", stride: mm(900), poses: [0, 1, 2, 3].map((i) => ({ values: trot(i) })) },
      { when: "crouch", poses: [{ values: { drop: 130, fore_l: 38, fore_r: 38, wrist_l: 78, wrist_r: 78, hind_l: 34, hind_r: 34, hock_l: 28, hock_r: 28 } }] },
      { when: "air", poses: [{ values: { fore_l: 45, fore_r: 45, hind_l: -45, hind_r: -45, tail: -30 } }] },
    ],
  });
  return b.build();
}

export default defineScript({
  kind: "layout",
  notes: { publicNote: "Made a lifting arm with hydraulic hoses that bend at its pivot, and a fox to wear in Walk, and stood one of each on a small floor." },
  reads: { levels: true },
  parameters: {},
  run(ctx) {
    ctx.edit({ type: "save_part_types", types: [{ typeId: "example.lifting-arm", definition: liftingArm() }, { typeId: "example.avatar-fox", definition: fox() }] });
    const level = building.level(ctx, { name: "Yard", elevation: mm(0) });
    const at = (x: number, y: number) => ({ x: mm(x), y: mm(y) });
    building.floor(ctx, { level, points: [at(-1500, -3000), at(3000, -3000), at(3000, 3000), at(-1500, 3000)], thickness: mm(150) });
    equipment.place(ctx, { level, type: "example.lifting-arm", mark: "ARM-1", at: at(0, 1000) });
    // Wearing it needs no placed part. This one stands here to be looked at.
    equipment.place(ctx, { level, type: "example.avatar-fox", mark: "AVATAR-1", at: at(900, -900), rotationDeg: -60 });
    ctx.label("Make a hose that bends and a fox: press W in 3D, then use the arm or choose the fox under Avatar");
  },
});
