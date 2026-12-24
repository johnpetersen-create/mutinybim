/**
 * A gym trampoline modelled as closely as its own shop drawing: a bent tube
 * frame on four legs, 72 coil springs, a stitched mat, a vinyl pad and a
 * rating plate. Everything on its surfaces is painted here, as data: the
 * weave, the stitching, the badge, the seams and the plate's words.
 *
 * Copy it and change the numbers, the colours and the marks to make your own
 * thing. The finishes are part of the part, so it looks the same in any model
 * it is placed in, and saved to a library.
 *
 * Run it: `npm run example -- painted-trampoline`. Then press W in 3D and
 * step onto the mat.
 */
import { building, defineScript, equipment, parts, units } from "@permitzip/bim-script";

const mm = units.mm;
type Point = readonly [x: number, y: number];

/** Round the middle of a square sheet, 0 degrees to the right and on clockwise. */
const round = (sheet: number, radius: number, deg: number): Point => [sheet / 2 + radius * Math.cos((deg * Math.PI) / 180), sheet / 2 + radius * Math.sin((deg * Math.PI) / 180)];
const each = <T>(count: number, make: (i: number) => T): T[] => Array.from({ length: count }, (_, i) => make(i));
/** Coordinates for a path mark, to a tenth of a pixel. */
const path = (points: readonly Point[]) => points.flat().map((v) => Math.round(v * 10) / 10);

const SPRINGS = 72;
const BED = 760;

/** The mat's top, 2.5 m across: weave, two rows of stitches, and a badge drawn in the middle. */
function mat() {
  const size = 2048;
  const star = each(10, (i) => round(size, i % 2 ? 120 : 290, i * 36 - 90));
  const stitches = (radius: number, count: number) => ({
    kind: "ring" as const, x: size / 2, y: size / 2, count,
    marks: [{ kind: "rect" as const, x: size / 2 - 9, y: size / 2 - radius - 2, width: 18, height: 4, radius: 2, fill: "#d9dde2" }],
  });
  return {
    width: size, height: size,
    marks: [
      { kind: "repeat" as const, dx: 16, dy: 0, columns: size / 16, rows: 1, marks: [{ kind: "rect" as const, x: 0, y: 0, width: 7, height: size, fill: "#262a30" }] },
      { kind: "repeat" as const, dx: 0, dy: 16, columns: 1, rows: size / 16, marks: [{ kind: "rect" as const, x: 0, y: 0, width: size, height: 5, fill: "#30353d", opacity: 0.7 }] },
      stitches(975, 260),
      stitches(950, 252),
      { kind: "ellipse" as const, x: size / 2, y: size / 2, rx: 420, ry: 420, stroke: "#f4b400", strokeWidth: 22 },
      { kind: "path" as const, points: path(star), closed: true, fill: { from: "#ffd54a", to: "#f08c00", angleDeg: 90 }, stroke: "#ffffff", strokeWidth: 10 },
      { kind: "text" as const, text: "JUMP HIGH", x: size / 2, y: size / 2 + 520, height: 130, bold: true, fill: "#ffffff" },
      // Scuffs where feet land.
      { kind: "speckle" as const, x: 560, y: 560, width: 928, height: 928, count: 900, seed: 7, minSize: 2, maxSize: 7, colors: ["#5a616b", "#4a5059"], opacity: 0.35 },
    ],
  };
}

/** The pad's vinyl from above: eight panels in two colours, with a welded seam and a line of thread at each joint. */
function pad(kind: "color" | "relief", panels: readonly [string, string] = ["#0b5cab", "#f4b400"]) {
  const size = kind === "color" ? 2048 : 1024;
  const out = size / 2 / Math.cos(Math.PI / 8);
  const middle = { x: size / 2, y: size / 2 };
  const eightTimes = (deg: number, width: number, stroke: string) => ({
    kind: "ring" as const, ...middle, count: 8,
    marks: [{ kind: "path" as const, points: path([round(size, size * 0.38, deg), round(size, out, deg)]), stroke, strokeWidth: width * size }],
  });
  if (kind === "relief") return { width: size, height: size, marks: [{ kind: "rect" as const, x: 0, y: 0, width: size, height: size, fill: "#808080" }, eightTimes(22.5, 0.006, "#303030")] };
  return {
    width: size, height: size,
    marks: [
      ...panels.map((fill, i) => ({
        kind: "ring" as const, ...middle, count: 4,
        marks: [{ kind: "path" as const, points: path([[size / 2, size / 2], round(size, out, i * 45 - 22.5), round(size, out, i * 45 + 22.5)]), closed: true, fill }],
      })),
      eightTimes(22.5, 0.004, "#12233a"),
      eightTimes(23.3, 0.001, "#e8edf2"),
    ],
  };
}

/** The rating plate riveted to a leg. */
const plate = {
  width: 512, height: 288,
  marks: [
    { kind: "rect" as const, x: 6, y: 6, width: 500, height: 276, radius: 18, fill: "#ffffff", stroke: "#1b1f24", strokeWidth: 6 },
    { kind: "rect" as const, x: 6, y: 6, width: 500, height: 70, radius: 18, fill: "#c62828" },
    { kind: "text" as const, text: "ONE AT A TIME", x: 256, y: 42, height: 44, bold: true, fill: "#ffffff" },
    { kind: "text" as const, text: "MAX 150 kg", x: 256, y: 140, height: 76, bold: true, fill: "#1b1f24" },
    { kind: "text" as const, text: "Land in the middle", x: 256, y: 225, height: 40, fill: "#1b1f24" },
    { kind: "repeat" as const, dx: 456, dy: 232, columns: 2, rows: 2, marks: [{ kind: "ellipse" as const, x: 28, y: 28, rx: 9, ry: 9, fill: "#9aa3ad", stroke: "#4a5059", strokeWidth: 2 }] },
  ],
};

export default defineScript({
  kind: "layout",
  notes: { publicNote: "Placed a detailed gym trampoline with a painted mat, pad and rating plate, and one in other colours." },
  reads: { levels: true },
  parameters: {},
  run(ctx) {
    const b = parts.part("Gym trampoline", { type: "3000 round", category: "generic", planDisplay: "symbol", description: "Round trampoline: tube frame, 72 springs, stitched mat and vinyl pad" });
    b.instanceParam("sag", { label: "Mat sag", kind: "length", min: 0, max: 250, default: 0 });
    b.instanceParam("lift", { label: "Pad lifted", kind: "length", min: 0, max: 500, default: 0 });

    // Finishes first: each answers the name solids use for it.
    const steel = b.material({
      id: "steel", name: "Galvanised steel", color: "#b4bac1", metalness: 0.85, roughness: 0.42, tile: mm(180),
      paint: { color: { width: 256, height: 256, marks: [{ kind: "speckle", x: 0, y: 0, width: 256, height: 256, count: 700, seed: 3, minSize: 5, maxSize: 20, colors: ["#c5cbd1", "#a5acb4", "#bcc2c9"], opacity: 0.35 }] } },
    });
    const spring = b.material({ id: "spring", name: "Zinc spring wire", color: "#d8dce0", metalness: 0.95, roughness: 0.28 });
    const rubber = b.material({ id: "rubber", name: "Black rubber", color: "#17191c", roughness: 0.95 });
    const webbing = b.material({ id: "webbing", name: "Edge webbing", color: "#1d2126", roughness: 0.9 });
    const bed = b.material({ id: "mat", name: "Woven mat", color: "#1b1e23", roughness: 0.85, paint: { color: mat() }, fit: "once", faces: ["top"] });
    const vinyl = b.material({ id: "pad", name: "Pad vinyl", color: "#0b5cab", roughness: 0.45, clearcoat: 0.4, clearcoatRoughness: 0.35, paint: { color: pad("color"), relief: pad("relief") }, fit: "once", faces: ["top"] });
    const label = b.material({ id: "plate", name: "Rating plate", color: "#c9ced4", metalness: 0.6, roughness: 0.4, paint: { color: plate }, fit: "once", faces: ["front"] });

    // Frame: a 48 mm ring, and four bent legs with sleeves, bolts and rubber feet.
    const zAxis = [[mm(0), mm(0)], [mm(0), mm(1)]] as const;
    b.revolve(parts.circle(mm(48)).at(mm(1500), mm(BED)), { axis: zAxis, id: "ring", material: steel });
    b.sweep(parts.circle(mm(42)).hole(parts.circle(mm(37))), {
      on: "front", at: mm(1500), start: [mm(-520), mm(BED - 60)], heading: "down",
      segments: [{ straight: mm(560) }, { bend: { radius: mm(100), angle: 90, turn: "left" } }, { straight: mm(840) }, { bend: { radius: mm(100), angle: 90, turn: "left" } }, { straight: mm(560) }],
    }, { id: "leg", material: steel });
    b.cylinder({ diameter: mm(50), height: mm(190) }, { x: mm(1500), y: mm(-520), base: mm(BED - 250), id: "sleeve", material: steel });
    b.mirror(["sleeve"], { across: "y" }, { id: "sleeve2" });
    b.cylinder({ diameter: mm(13), length: mm(76), axis: "x" }, { x: mm(1500), y: mm(-520), z: mm(BED - 210), id: "bolt", material: spring });
    b.cylinder({ diameter: mm(24), length: mm(62), axis: "x" }, { x: mm(1500), y: mm(-520), z: mm(BED - 210), id: "washer", material: spring });
    b.mirror(["bolt", "washer"], { across: "y" }, { id: "bolts2" });
    b.cylinder({ diameter: mm(80), length: mm(110), axis: "y" }, { x: mm(1500), y: mm(-330), z: mm(40), id: "foot", material: rubber });
    b.mirror(["foot"], { across: "y" }, { id: "foot2" });
    b.pattern(["leg", "sleeve", "sleeve2", "bolt", "washer", "bolts2", "foot", "foot2"], { around: "z", count: 4 }, { id: "legs" });
    b.box({ length: mm(4), width: mm(160), height: mm(90) }, { x: mm(1524), y: mm(-520), base: mm(330), id: "plate", material: label });

    // One coil spring, its wire standing proud turn by turn, with a hook at each end; then all of them round the frame.
    // An export at coarse or medium detail gets a plain rod.
    const coil = each(15, (i): Point => [1340 + i * 8, i % 2 ? 11 : 7.5]);
    b.revolve(parts.polygon([[mm(1340), mm(0)], ...coil.map(([x, r]) => [mm(x), mm(r)] as const), [mm(1452), mm(0)]]).at(mm(0), mm(BED)), { on: "side", axis: [[mm(1340), mm(BED)], [mm(1452), mm(BED)]], id: "coil", material: spring, show: ["fine"] });
    b.cylinder({ diameter: mm(20), length: mm(112), axis: "x" }, { x: mm(1396), z: mm(BED), id: "rod", material: spring, show: ["coarse", "medium"] });
    b.cylinder({ diameter: mm(5), length: mm(44), axis: "x" }, { x: mm(1320), z: mm(BED), id: "hook_in", material: spring });
    b.cylinder({ diameter: mm(5), length: mm(44), axis: "x" }, { x: mm(1470), z: mm(BED), id: "hook_out", material: spring });
    b.pattern(["coil", "rod", "hook_in", "hook_out"], { around: "z", count: SPRINGS }, { id: "springs" });

    // The mat, its folded edge and the rings the springs hook into. These sink when someone lands.
    b.cylinder({ diameter: mm(2500), height: mm(6) }, { base: mm(BED - 3), id: "mat", material: bed });
    b.revolve(parts.rect(mm(70), mm(12), { center: [mm(1255), mm(BED)], fillet: mm(4) }), { axis: zAxis, id: "edge", material: webbing });
    b.box({ length: mm(34), width: mm(46), height: mm(5) }, { x: mm(1291), base: mm(BED - 2.5), id: "link", material: spring });
    b.pattern(["link"], { around: "z", count: SPRINGS }, { id: "links" });

    // The pad over the springs, on straps.
    b.revolve(parts.rect(mm(310), mm(32), { center: [mm(1400), mm(BED + 46)], fillet: mm(12) }), { axis: zAxis, id: "pad", material: vinyl });

    b.mechanism({
      bodies: [{ id: "bed", name: "Mat", features: ["mat", "edge", "link", "links"] }, { id: "cover", name: "Pad", features: ["pad"] }],
      joints: [
        { kind: "prismatic", id: "bounce", name: "Springs", parent: "ground", child: "bed", axis: { at: { x: 0, y: 0, z: 0 }, along: "z" }, value: { formula: "-sag" } },
        { kind: "prismatic", id: "straps", name: "Pad straps", parent: "ground", child: "cover", axis: { at: { x: 0, y: 0, z: 0 }, along: "z" }, value: { param: "lift" } },
      ],
      closures: [],
    });
    b.interaction({ id: "bounce", name: "Trampoline", trigger: "stand", body: "bed", bounce: mm(2400), seconds: 0.12, returnAfterSeconds: 0, states: [{ name: "Flat", values: { sag: 0 } }, { name: "Pressed", values: { sag: 250 } }] });
    b.interaction({ id: "pad", name: "Pad", trigger: "use", body: "cover", seconds: 0.8, states: [{ name: "Down", action: "Lower", values: { lift: 0 } }, { name: "Up", action: "Lift to see the springs", values: { lift: 500 } }] });
    b.planSymbol([{ kind: "circle", center: [0, 0], radius: 1524, pen: "medium" }, { kind: "circle", center: [0, 0], radius: 1245, pen: "thin" }]);

    // The second starts as the same part. parts.paint changes one finish of a type already in the model, whoever made it.
    const definition = b.build();
    ctx.edit({ type: "save_part_types", types: [{ typeId: "example.gym-trampoline", definition }, { typeId: "example.gym-trampoline-red", definition: { ...definition, typeName: "3000 round, red" } }] });
    parts.paint(ctx, "example.gym-trampoline-red", {
      id: "pad", name: "Pad vinyl", color: "#b71c1c", roughness: 0.45, clearcoat: 0.4, clearcoatRoughness: 0.35,
      paint: { color: pad("color", ["#b71c1c", "#eceff1"]), relief: pad("relief") }, fit: "once", faces: ["top"],
    }, { replaces: "part.pad" });

    const level = building.level(ctx, { name: "Gym", elevation: mm(0) });
    const at = (x: number, y: number) => ({ x: mm(x), y: mm(y) });
    building.floor(ctx, { level, points: [at(-3000, -3000), at(7000, -3000), at(7000, 3000), at(-3000, 3000)], thickness: mm(150) });
    equipment.place(ctx, { level, type: "example.gym-trampoline", mark: "TR-1", at: at(0, 0) });
    equipment.place(ctx, { level, type: "example.gym-trampoline-red", mark: "TR-2", at: at(4000, 0), values: { lift: 500 } });
    ctx.label("Place two painted gym trampolines");
  },
});
