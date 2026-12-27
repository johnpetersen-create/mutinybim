// SPDX-License-Identifier: Apache-2.0
/**
 * A forklift that carries loads, and pallets of cartons for it, on any level.
 *
 * Give it a level's name, where the truck stands and which way it faces. The
 * pallets stand in rows of three ahead of it. Then press W in 3D, walk up to
 * the forklift and press E. W A S D drives, Space brakes, R and F work the
 * forks, T and G tilt the mast. Drive the forks in under a pallet until the
 * carriage meets it, hold R, and it comes along. F sets it down, on the floor
 * or on another pallet. Others in the walk see it move, and leaving the walk
 * puts everything back: none of it edits the model.
 *
 * Two lines do the lifting. `drive({ forks })` names the body that goes in
 * under a load and the most it lifts, and `load({ massKg })` says a part can be
 * lifted. Draw a load of your own with straight sides and room under it for the
 * forks, 190 to 310 mm each side of its middle and up to 95 mm high.
 *
 * It needs about 6 x 9 m of clear floor, and says so when there is no floor
 * there: the truck stops where a floor ends. In an empty model it makes one.
 * Sizes are nominal, no maker's. Run it: `npm run example -- forklift-and-pallets`.
 */
import { building, defineScript, equipment, parts, units } from "@permitzip/bim-script";

const mm = units.mm;
type Point = readonly [number, number, number];
const YELLOW = "#f2b01e", DARK = "#30353c", STEEL = "#9aa3ab", RUBBER = "#212327", WOOD = "#c79f68", CARTON = ["#c69563", "#bb8954"] as const;
const SIDES = [["left", -1], ["right", 1]] as const;
/** How far ahead of the truck's middle the first row stands, and the space from pallet to pallet. */
const FIRST = 4500, ASIDE = 2100, BEHIND = 2600, ACROSS = 3;

/** Its front is toward +y. The mast tilts, the inner rails rise half as far as the carriage, and the forks go with the carriage. */
function forklift() {
  const b = parts.part("Forklift", { type: "2 t, 3 m lift", category: "generic" });
  /** A box by two of its corners. */
  const box = (id: string, material: string, [x0, y0, z0]: Point, [x1, y1, z1]: Point) => {
    b.box({ length: mm(x1 - x0), width: mm(y1 - y0), height: mm(z1 - z0) }, { x: mm((x0 + x1) / 2), y: mm((y0 + y1) / 2), base: mm(z0), id, material });
    return id;
  };
  /** The same box on the left and on the right, `x0` to `x1` from the middle. */
  const pair = (id: string, material: string, [x0, y0, z0]: Point, [x1, y1, z1]: Point) =>
    SIDES.map(([side, s]) => box(`${id}_${side}`, material, [Math.min(s * x0, s * x1), y0, z0], [Math.max(s * x0, s * x1), y1, z1]));
  b.instanceParam("lift", { label: "Forks raised", kind: "length", min: 0, max: 3000, default: 0 });
  b.instanceParam("tilt", { label: "Mast tilted back", kind: "angle", min: -4, max: 8, default: 0 });
  b.instanceParam("steer", { label: "Steered left", kind: "angle", min: -40, max: 40, default: 0 });
  // Radii 31 to 23: after this far both sizes of wheel have gone round a whole number of times.
  b.instanceParam("rolled", { label: "Distance rolled", kind: "length", min: 0, max: 2 * Math.PI * 10 * 31 * 23, default: 0 });

  box("chassis", YELLOW, [-360, -1200, 150], [360, 700, 630]);
  box("counterweight", DARK, [-520, -1200, 630], [520, -700, 1050]);
  box("bumper", DARK, [-400, -1240, 260], [400, -1200, 560]);
  box("seat", DARK, [-250, -660, 630], [250, -180, 930]);
  box("backrest", DARK, [-250, -695, 930], [250, -605, 1410]);
  box("dash", YELLOW, [-350, 440, 630], [350, 600, 1150]);
  box("floor_plate", STEEL, [-340, -170, 630], [340, 430, 642]);
  // The sides stop short of the wheels, so the rear ones have room to steer.
  pair("skirt", YELLOW, [360, -570, 250], [540, 90, 630]);
  pair("fender", YELLOW, [360, -1200, 490], [540, -570, 630]);
  pair("tail_light", "#d3261f", [380, -1208, 800], [500, -1200, 900]);
  pair("rear_post", DARK, [445, -1085, 630], [515, -1015, 2150]);
  pair("front_post", DARK, [445, 525, 630], [515, 595, 2150]);
  pair("headlight", "#fdf6da", [445, 595, 1880], [525, 640, 1980]);
  // An open guard: the driver has to see up through it to a pallet on the forks.
  pair("guard_side", DARK, [480, -1090, 2150], [540, 610, 2210]);
  for (const [n, y] of [-1060, -780, -500, -220, 60, 340, 580].entries()) box(`guard_bar_${n}`, DARK, [-480, y - 30, 2150], [480, y + 30, 2200]);
  b.cylinder({ diameter: mm(300), length: mm(760), axis: "x" }, { y: mm(-950), base: mm(1060), id: "gas_bottle", material: "#d9dde1" });
  pair("bottle_strap", DARK, [180, -1106, 1050], [220, -794, 1364]);
  // A wheel to steer by, lying flat on its column. Its rim is as thick as fingers close round.
  box("column", DARK, [-30, 140, 630], [30, 200, 1172]);
  box("spoke", DARK, [-145, 158, 1172], [145, 182, 1186]);
  b.extrude(parts.circle(mm(330)).hole(parts.circle(mm(274))).at(mm(0), mm(170)), { on: "plan", from: mm(1166), to: mm(1194), id: "steering_wheel", material: RUBBER });

  const wheels = SIDES.flatMap(([side, s]) => ([["front", 420, 310, 200, "ground"], ["rear", -880, 230, 180, `knuckle_${side}`]] as const).map(([end, y, radius, width, parent]) => {
    const id = `${end}_wheel_${side}`, x = s * 480;
    b.cylinder({ diameter: mm(2 * radius), length: mm(width), axis: "x" }, { x: mm(x), y: mm(y), base: mm(0), id: `${id}_tire`, material: RUBBER });
    b.cylinder({ diameter: mm(1.1 * radius), length: mm(width + 10), axis: "x" }, { x: mm(x), y: mm(y), base: mm(0.45 * radius), id: `${id}_rim`, material: "#e8e6df" });
    // Bars across the rim, so it shows that it turns.
    box(`${id}_bar`, DARK, [x - width / 2 - 9, y - 30, 0.6 * radius], [x + width / 2 + 9, y + 30, 1.4 * radius]);
    return { id, x, y, radius, parent, side };
  }));

  const mast = pair("outer", DARK, [285, 735, 100], [375, 865, 2150]);
  mast.push(box("mast_tie", DARK, [-285, 735, 2060], [285, 765, 2150]));
  const inner = pair("inner", STEEL, [209, 755, 110], [279, 845, 2110]);
  const carriage = [
    box("carriage_low", DARK, [-480, 880, 140], [480, 930, 260]), box("carriage_high", DARK, [-480, 880, 480], [480, 930, 600]),
    box("load_guard", DARK, [-480, 890, 1180], [480, 930, 1240]),
    ...[-450, -270, -90, 90, 270, 450].map((x, n) => box(`load_guard_bar_${n}`, DARK, [x - 15, 890, 260], [x + 15, 930, 1180])),
  ];
  const forks = pair("fork", STEEL, [190, 930, 50], [310, 2000, 95]);

  const up = { at: { x: 0, y: 800, z: 0 }, along: "z" } as const;
  b.mechanism({
    bodies: [
      { id: "steering", name: "Steering wheel", features: ["steering_wheel", "spoke"] },
      ...SIDES.map(([side]) => ({ id: `knuckle_${side}`, name: `Steering knuckle, ${side}`, features: [] })),
      ...wheels.map(({ id }) => ({ id, name: id.replaceAll("_", " "), features: [`${id}_tire`, `${id}_rim`, `${id}_bar`] })),
      { id: "mast", name: "Mast", features: mast },
      { id: "inner", name: "Inner rails", features: inner },
      { id: "carriage", name: "Carriage", features: carriage },
      // A body of their own, so they slide under a load that the carriage stops at.
      { id: "forks", name: "Forks", features: forks },
    ],
    joints: [
      // It steers from the back: to go left, the rear wheels point right, and the driver's wheel goes round further than they do.
      { kind: "revolute", id: "steering", name: "Steering column", parent: "ground", child: "steering", axis: { at: { x: 0, y: 170, z: 0 }, along: "z" }, value: { formula: "1.5 * steer" } },
      ...SIDES.map(([side, s]) => ({ kind: "revolute" as const, id: `steer_${side}`, name: `Kingpin, ${side}`, parent: "ground", child: `knuckle_${side}`, axis: { at: { x: s * 480, y: -880, z: 230 }, along: "z" as const }, value: { formula: "-steer" } })),
      ...wheels.map(({ id, x, y, radius, parent }) => ({ kind: "revolute" as const, id: `${id}_axle`, name: "Axle", parent, child: id, axis: { at: { x, y, z: radius }, along: "x" as const }, value: { formula: `-rolled / ${radius} * 57.29577951` } })),
      { kind: "revolute", id: "tilt", name: "Tilt cylinders", parent: "ground", child: "mast", axis: { at: { x: 0, y: 700, z: 300 }, along: "x" }, value: { param: "tilt" } },
      { kind: "prismatic", id: "inner_lift", name: "Inner lift", parent: "mast", child: "inner", axis: up, value: { formula: "lift / 2" } },
      { kind: "prismatic", id: "carriage_lift", name: "Carriage lift", parent: "mast", child: "carriage", axis: up, value: { param: "lift" } },
      { kind: "prismatic", id: "fork_lift", name: "Fork lift", parent: "mast", child: "forks", axis: up, value: { param: "lift" } },
    ],
    closures: [],
  });
  const grip = (side: -1 | 1) => ({ kind: "bar", body: "steering", at: [mm(side * 107), mm(277), mm(1180)], out: [0, -0.45, 0.89], along: [0.71, side * -0.71, 0], thickness: mm(28) }) as const;
  b.drive({
    name: "Forklift", seat: { y: mm(-400), z: mm(930) }, topSpeed: mm(5000), acceleration: mm(2500), turnDegPerSec: 95, steered: "steer", rolled: "rolled",
    controls: [{ name: "Forks", param: "lift", perSecond: mm(700) }, { name: "Mast", param: "tilt", perSecond: 8 }],
    grips: { left: grip(-1), right: grip(1) },
    forks: { body: "forks", capacityKg: 2000 },
  });
  return b.build();
}

/** A 1,200 x 1,000 pallet with three layers of cartons strapped to it. Straight sides all round, which the walk's exact check can read. */
function cartons(massKg: number) {
  const b = parts.part("Pallet of cartons", { type: `1200 x 1000, ${massKg} kg`, category: "generic" });
  const box = (material: string, [x, y, base]: Point, [length, width, height]: Point) => b.box({ length: mm(length), width: mm(width), height: mm(height) }, { x: mm(x), y: mm(y), base: mm(base), material });
  for (const y of [-450, 0, 450]) box(WOOD, [0, y, 0], [1200, 100, 22]);
  for (const x of [-575, 0, 575]) box(WOOD, [x, 0, 22], [50, 1000, 100]);
  for (const y of [-450, -270, -90, 90, 270, 450]) box(WOOD, [0, y, 122], [1200, 100, 22]);
  for (const layer of [0, 1, 2]) {
    for (const [i, x] of [-390, 0, 390].entries()) for (const [j, y] of [-242, 242].entries()) {
      box(CARTON[(i + j + layer) % 2 ? 1 : 0], [x, y, 144 + 300 * layer], [386, 480, 297]);
      // A shipping label on the side that faces out.
      box("#f1efe9", [x + 90, y + Math.sign(y) * 240.5, 144 + 300 * layer + 90], [130, 1, 90]);
    }
  }
  for (const x of [-390, 390]) {
    box(DARK, [x, 0, 1041], [16, 970, 3]);
    for (const y of [-483.5, 483.5]) box(DARK, [x, y, 144], [16, 3, 900]);
  }
  b.load({ massKg });
  return b.build();
}

/** Whether a point is inside an outline. */
const inside = (x: number, y: number, outline: readonly { readonly x: number; readonly y: number }[]) =>
  outline.reduce((is, a, i) => {
    const b = outline[(i + 1) % outline.length] ?? a;
    return (a.y > y) !== (b.y > y) && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x ? !is : is;
  }, false);

export default defineScript({
  kind: "layout",
  notes: { publicNote: "Placed a forklift that carries loads while people walk, and pallets for it." },
  reads: { levels: true, kinds: ["slab", "part"] },
  parameters: {
    level: { type: "text", label: "Level name (empty: the lowest one)", default: "", maxLength: 200 },
    x: { type: "number", label: "Truck, x (mm)", default: 0 },
    y: { type: "number", label: "Truck, y (mm)", default: 0 },
    facing: { type: "number", label: "Way it faces, degrees from +x, counterclockwise", default: 90, min: -360, max: 360 },
    pallets: { type: "number", integer: true, label: "Pallets", default: 3, min: 1, max: 9 },
    kg: { type: "number", label: "What each pallet weighs, kg (the truck lifts 2,000)", default: 450, min: 1, max: 20000 },
  },
  run(ctx, { level: wanted, x, y, facing, pallets, kg }) {
    const levels = [...ctx.model.ofKind("level")].sort((a, b) => a.elevationMm - b.elevationMm);
    const name = wanted.trim().toLowerCase();
    const found = name ? levels.find((l) => l.name.toLowerCase() === name) : levels[0];
    if (!found && levels.length > 0) throw new Error(`There is no level "${wanted}". This model has ${levels.map((l) => l.name).join(", ")}.`);
    const level = found?.id ?? building.level(ctx, { name: wanted.trim() || "Level 1", elevation: mm(0) });

    const turn = (facing * Math.PI) / 180;
    /** A place so far ahead of the truck and to its left. */
    const from = (ahead: number, left: number) => ({ x: Math.round(x + ahead * Math.cos(turn) - left * Math.sin(turn)), y: Math.round(y + ahead * Math.sin(turn) + left * Math.cos(turn)) });
    const spots = Array.from({ length: pallets }, (_, i) => {
      const row = Math.floor(i / ACROSS), inRow = Math.min(ACROSS, pallets - row * ACROSS);
      return from(FIRST + BEHIND * row, ((inRow - 1) / 2 - (i % ACROSS)) * ASIDE);
    });
    const plan = (p: { readonly x: number; readonly y: number }) => ({ x: mm(p.x), y: mm(p.y) });
    if (!found) {
      const far = FIRST + BEHIND * Math.ceil(pallets / ACROSS) + 2000;
      building.floor(ctx, { level, points: [from(-4000, -6000), from(far, -6000), from(far, 6000), from(-4000, 6000)].map(plan), thickness: mm(150) });
    } else {
      const floors = ctx.model.ofKind("slab")
        .filter((slab) => [found.id, found.name].includes(slab.placement?.levelId ?? slab.partition?.level ?? ""))
        .map((slab) => building.planArea(ctx, slab.id));
      const off = [{ x, y }, ...spots].filter((p) => !floors.some(({ outline, holes }) =>
        inside(p.x, p.y, outline) && !holes.some((hole) => inside(p.x, p.y, hole)))).length;
      if (off > 0) ctx.report("No floor there", `${off} of the ${spots.length + 1} places are not on a floor of ${found.name}. The truck stops where a floor ends, so check x and y.`);
    }

    const marks = new Set(ctx.model.ofKind("part").map((part) => part.mark));
    const next = (prefix: string) => {
      let n = 1;
      while (marks.has(`${prefix}-${n}`)) n++;
      marks.add(`${prefix}-${n}`);
      return `${prefix}-${n}`;
    };
    // Both are drawn with their front toward +y.
    const rotationDeg = facing - 90;
    const truck = next("FL");
    equipment.place(ctx, { level, type: "example.carrying-forklift", definition: forklift(), mark: truck, at: plan({ x, y }), rotationDeg });
    // Mass belongs to the type. Reuse a matching type without changing pallets placed earlier.
    const type = `example.pallet-of-cartons-${kg}kg`;
    for (const [i, spot] of spots.entries()) {
      equipment.place(ctx, { level, type, ...(i === 0 ? { definition: cartons(kg) } : {}), mark: next("PAL"), at: plan(spot), rotationDeg });
    }
    ctx.label(`Place ${truck}, a forklift that carries loads, and ${pallets === 1 ? "a pallet" : `${pallets} pallets`} for it: press W in 3D, walk up to it and press E`);
  },
});
