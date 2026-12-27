/**
 * A tracked digger to get on and drive, with a test weight on its hook. Every
 * joint has keys: boom, stick, bucket and slew.
 *
 * Its rams stay on their pins because each one is two bodies. The barrel turns
 * toward the eye it reaches for (atan2) and the rod slides out of it (sqrt).
 * A closure per ram says so if a rod ever comes off. The weight's joint takes
 * the arm's angles back off, so it hangs plumb.
 *
 * Then checks.move drives it at a barrier and says how far it gets. Every size
 * is made up.
 *
 * Run it: `npm run example -- drivable-digger`. Then press W in 3D, walk up to
 * DG-1 and press E.
 */
import { building, checks, defineScript, equipment, parts, units } from "@permitzip/bim-script";

const mm = units.mm;
type Point = readonly [y: number, z: number];

// Pins, seen from the side with the arm drawn straight out ahead: y ahead, z up. Every joint is 0 there.
const FOOT: Point = [500, 1700], ELBOW: Point = [6500, 1700], WRIST: Point = [9500, 1700], HOOK: Point = [10050, 2300];
/** The middle of the arm, right of the cab. */
const ARM = 150;
/** Each ram: the pin its barrel turns on, the eye its rod holds, and how far apart they are drawn. `turn` and `turnsOn` say what moves the eye. */
const RAMS = [
  { id: "boom_ram", name: "Boom ram", on: "house", holds: "boom", turn: "boom", turnsOn: FOOT, base: [1000, 1150], eye: [3125, 2330], drawn: 2600, bore: 120, tube: 150, rod: 85, xs: [20, 280] },
  { id: "stick_ram", name: "Stick ram", on: "boom", holds: "stick", turn: "stick", turnsOn: ELBOW, base: [3200, 3600], eye: [5500, 2100], drawn: 3600, bore: 140, tube: 170, rod: 95, xs: [ARM] },
  { id: "bucket_ram", name: "Bucket ram", on: "stick", holds: "bucket", turn: "bucket", turnsOn: WRIST, base: [7200, 2180], eye: [9150, 2100], drawn: 2400, bore: 120, tube: 145, rod: 85, xs: [ARM] },
] as const;

function digger() {
  const b = parts.part("Digger", { type: "Tracked, with a test weight", category: "generic" });
  const yellow = b.material({ id: "body", name: "Machine yellow", color: "#f2ae14", roughness: 0.38, clearcoat: 0.5 });
  const dark = b.material({ id: "dark", name: "Charcoal paint", color: "#2a2d31", roughness: 0.6 });
  const steel = b.material({ id: "steel", name: "Plain steel", color: "#8d949b", metalness: 0.7, roughness: 0.42 });
  const chrome = b.material({ id: "chrome", name: "Hard chrome", color: "#e6ebf0", metalness: 0.95, roughness: 0.12 });
  const red = b.material({ id: "load", name: "Test weight red", color: "#c62f22" });
  for (const [name, label, min, max, start] of [["boom", "Boom", -10, 55, 45], ["stick", "Stick", -135, -40, -110], ["bucket", "Bucket", -95, -20, -60], ["slew", "Slew", -360, 360, 0]] as const) {
    b.instanceParam(name, { label, kind: "angle", min, max, default: start });
  }

  /** What each body is made of, by the id of each piece. */
  const made: Record<string, string[]> = {};
  const piece = (body: string, id: string) => { (made[body] ??= []).push(id); return id; };
  /** An outline seen from the side, pushed across from one x to another. Four straight sides keep it readable for checks.move. */
  const plate = (body: string, id: string, outline: readonly Point[], [from, to]: readonly [number, number], material: string) =>
    b.extrude(parts.polygon(outline.map(([y, z]) => [mm(y), mm(z)] as const)), { on: "front", from: mm(from), to: mm(to), id: piece(body, id), material });
  const box = (body: string, id: string, [y0, z0, y1, z1]: readonly [number, number, number, number], across: readonly [number, number], material: string) =>
    plate(body, id, [[y0, z0], [y1, z0], [y1, z1], [y0, z1]], across, material);
  /** The same on both sides of a middle. */
  const pair = (middle: number, inner: number, outer: number) => [["left", [middle - outer, middle - inner]], ["right", [middle + inner, middle + outer]]] as const;
  const pin = (body: string, id: string, [y, z]: Point, diameter: number, [from, to]: readonly [number, number], material = chrome) =>
    b.cylinder({ diameter: mm(diameter), length: mm(to - from), axis: "x" }, { x: mm((from + to) / 2), y: mm(y), z: mm(z), id: piece(body, id), material });

  // Tracks, their ends sloped, and what the house turns on. "ground" is the part's fixed piece.
  for (const [side, across] of pair(0, 900, 1500)) {
    box("ground", `track_${side}`, [-1650, 0, 1650, 900], across, dark);
    plate("ground", `track_front_${side}`, [[1650, 0], [2100, 300], [2100, 600], [1650, 900]], across, dark);
    plate("ground", `track_rear_${side}`, [[-1650, 900], [-2100, 600], [-2100, 300], [-1650, 0]], across, dark);
  }
  for (const [side, across] of pair(0, 1480, 1510)) for (const y of [-1650, 1650]) pin("ground", `wheel_${side}_${y < 0 ? "rear" : "front"}`, [y, 450], 600, across, steel);
  box("ground", "axle_frame", [-900, 350, 900, 800], [-900, 900], dark);
  b.cylinder({ diameter: mm(1400), height: mm(250) }, { base: mm(800), id: "turntable", material: steel });

  // The house, with a slot for the boom, and an open cab on the left.
  box("house", "deck", [-2600, 1050, 900, 1250], [-1250, 1250], dark);
  box("house", "engine_house", [-2100, 1250, 100, 2000], [-1250, 1250], yellow);
  plate("house", "counterweight", [[-2480, 1250], [-2100, 1250], [-2100, 1900], [-2600, 1800]], [-1250, 1250], dark);
  box("house", "slot_left", [100, 1250, 900, 2000], [-140, -100], dark);
  plate("house", "house_right", [[100, 1250], [900, 1250], [900, 1720], [100, 2000]], [400, 1250], yellow);
  box("house", "seat", [140, 1250, 550, 1650], [-1075, -575], dark);
  for (const [side, across] of pair(-850, 340, 400)) for (const y of [100, 840]) box("house", `cab_post_${side}_${y}`, [y, 1250, y + 60, 2850], across, dark);
  box("house", "cab_front", [865, 1250, 900, 1600], [-1190, -510], yellow);
  box("house", "cab_roof", [100, 2850, 900, 2910], [-1250, -450], yellow);
  pin("house", "foot_pin", FOOT, 120, [-140, 440]);
  box("house", "ram_bracket", [900, 1080, 1060, 1220], [100, 200], dark);

  // The arm: a boom in two straight pieces, a stick, and a bucket with teeth.
  plate("boom", "lower_boom", [[625, 1400], [3500, 2598], [3500, 3302], [375, 2000]], [-75, 375], yellow);
  plate("boom", "upper_boom", [[3500, 2598], [5715, 1675], [5965, 2275], [3500, 3302]], [-75, 375], yellow);
  for (const [side, across] of pair(ARM, 190, 225)) plate("boom", `boom_ear_${side}`, [[5715, 1675], [6460, 1530], [6670, 1740], [5965, 2275]], across, dark);
  pin("boom", "stick_pin", ELBOW, 120, [-75, 375]);
  plate("boom", "lift_lug", [[3035, 2270], [3215, 2270], [3315, 2540], [2885, 2360]], [100, 200], dark);
  for (const [side, across] of pair(ARM, 95, 130)) plate("boom", `stick_ram_lug_${side}`, [[2940, 3050], [3430, 3220], [3270, 3670], [3130, 3670]], across, dark);
  box("stick", "stick_box", [5900, 1450, 9500, 1950], [-25, 325], yellow);
  for (const [side, across] of pair(ARM, 90, 125)) plate("stick", `tail_lug_${side}`, [[5900, 1720], [6150, 1950], [5580, 2200], [5405, 2095]], across, dark);
  for (const [side, across] of pair(ARM, 85, 120)) plate("stick", `bucket_ram_lug_${side}`, [[7050, 1940], [7350, 1940], [7260, 2245], [7140, 2245]], across, dark);
  for (const [side, across] of pair(ARM, 185, 225)) plate("bucket", `bucket_ear_${side}`, [[9390, 1590], [9800, 1590], [9800, 2150], [9390, 1810]], across, dark);
  for (const [side, across] of pair(ARM, 85, 120)) plate("bucket", `bucket_ram_eye_${side}`, [[9090, 2040], [9800, 2000], [9800, 2150], [9110, 2165]], across, dark);
  pin("bucket", "bucket_pin", WRIST, 100, [-75, 375]);
  box("bucket", "bucket_top", [9770, 1680, 9800, 2150], [-250, 550], steel);
  plate("bucket", "bucket_back", [[9800, 2120], [10400, 2000], [10406, 2030], [9800, 2150]], [-250, 550], steel);
  plate("bucket", "bucket_floor", [[10400, 2000], [10650, 1250], [10680, 1260], [10406, 2030]], [-250, 550], steel);
  for (const x of [-240, -58, 105, 268, 450]) plate("bucket", `tooth_${x + 241}`, [[10623, 1305], [10715, 1092], [10726, 1096], [10669, 1320]], [x, x + 90], chrome);
  for (const [side, across] of pair(ARM, 370, 400)) {
    plate("bucket", `bucket_side_${side}`, [[9800, 1350], [10650, 1250], [10400, 2000], [9800, 2120]], across, steel);
    plate("bucket", `hook_lug_${side}`, [[9900, 2095], [10240, 2030], [10110, 2350], [9990, 2350]], across, dark);
  }
  pin("bucket", "hook_pin", HOOK, 80, [-340, 640]);

  // Half a cubic metre of steel, 1,000 x 1,000 x 510: about 4 tonnes.
  for (const [side, across] of pair(ARM, 430, 470)) box("weight", `hanger_${side}`, [10010, 800, 10090, 2360], across, dark);
  box("weight", "test_weight", [9550, 290, 10550, 800], [-350, 650], red);

  // Rams, drawn level from the base pin.
  for (const { id, base: [y, z], drawn, bore, tube, rod, xs } of RAMS) for (const [i, x] of xs.entries()) {
    const at = { x: mm(x), z: mm(z) }, end = drawn > 3000 ? 2500 : drawn > 2500 ? 1500 : 1700;
    pin(`${id}_barrel`, `${id}_base_${i}`, [y, z], 140, [x - 55, x + 55], dark);
    b.extrude(parts.circle(mm(tube)).hole(parts.circle(mm(bore))).at(mm(x), mm(z)), { on: "side", from: mm(y + 60), to: mm(y + end), id: piece(`${id}_barrel`, `${id}_tube_${i}`), material: dark });
    b.cylinder({ diameter: mm(rod), length: mm(drawn - 800), axis: "y" }, { ...at, y: mm(y + 800 + (drawn - 800) / 2), id: piece(`${id}_rod`, `${id}_shaft_${i}`), material: chrome });
    pin(`${id}_rod`, `${id}_eye_${i}`, [y + drawn, z], 130, [x - 55, x + 55], dark);
  }

  const along = ([y, z]: Point) => ({ at: { x: ARM, y, z }, along: "x" as const });
  b.mechanism({
    bodies: [
      ...([["house", "House"], ["boom", "Boom"], ["stick", "Stick"], ["bucket", "Bucket"], ["weight", "Test weight"]] as const).map(([id, name]) => ({ id, name, features: made[id] ?? [] })),
      ...RAMS.flatMap(({ id, name }) => [{ id: `${id}_barrel`, name: `${name} barrel`, features: made[`${id}_barrel`] ?? [] }, { id: `${id}_rod`, name: `${name} rod`, features: made[`${id}_rod`] ?? [] }]),
    ],
    joints: [
      { kind: "revolute", id: "slew", name: "Slew ring", parent: "ground", child: "house", axis: { at: { x: 0, y: 0, z: 0 }, along: "z" }, value: { param: "slew" } },
      { kind: "revolute", id: "boom", name: "Boom foot", parent: "house", child: "boom", axis: along(FOOT), value: { param: "boom" } },
      { kind: "revolute", id: "stick", name: "Stick pin", parent: "boom", child: "stick", axis: along(ELBOW), value: { param: "stick" } },
      { kind: "revolute", id: "bucket", name: "Bucket pin", parent: "stick", child: "bucket", axis: along(WRIST), value: { param: "bucket" } },
      // Turned back by as much as the arm has turned, so it hangs plumb.
      { kind: "revolute", id: "weight", name: "Hook", parent: "bucket", child: "weight", axis: along(HOOK), value: { formula: "-(boom + stick + bucket)" } },
      ...RAMS.flatMap(({ id, name, on, turn, turnsOn, base, eye, drawn }) => {
        // From the base pin to where the eye goes, ahead and up, before what the base is on has moved.
        const [ey, ez] = [eye[0] - turnsOn[0], eye[1] - turnsOn[1]], [oy, oz] = [turnsOn[0] - base[0], turnsOn[1] - base[1]];
        const ahead = `(${oy} + ${ey} * cos(${turn}) - ${ez} * sin(${turn}))`, up = `(${oz} + ${ey} * sin(${turn}) + ${ez} * cos(${turn}))`;
        return [
          { kind: "revolute" as const, id: `${id}_barrel`, name: `${name} base pin`, parent: on, child: `${id}_barrel`, axis: along(base), value: { formula: `atan2(${up}, ${ahead})` } },
          { kind: "prismatic" as const, id: `${id}_rod`, name: `${name} stroke`, parent: `${id}_barrel`, child: `${id}_rod`, axis: { at: { x: ARM, y: base[0], z: base[1] }, along: "y" as const }, value: { formula: `sqrt(${ahead} ^ 2 + ${up} ^ 2) - ${drawn}` } },
        ];
      }),
    ],
    closures: RAMS.map(({ id, name, holds, base, eye, drawn }) => ({
      kind: "coincident", id: `${id}_eye`, name: `${name} rod eye`,
      a: { body: `${id}_rod`, at: { x: ARM, y: base[0] + drawn, z: base[1] } }, b: { body: holds, at: { x: ARM, y: eye[0], z: eye[1] } },
    })),
  });
  b.drive({
    name: "Digger", seat: { x: mm(-825), y: mm(300), z: mm(1650), body: "house" }, topSpeed: mm(1500), acceleration: mm(1500), turnDegPerSec: 30, turnsInPlace: true,
    controls: [{ name: "Boom", param: "boom", perSecond: 8 }, { name: "Stick", param: "stick", perSecond: 20 }, { name: "Bucket", param: "bucket", perSecond: 25 }, { name: "Slew", param: "slew", perSecond: 30 }],
  });
  return b.build();
}

export default defineScript({
  kind: "layout",
  notes: { publicNote: "Placed a digger to drive while walking, with a low wall in front of it." },
  reads: { all: true },
  parameters: {},
  async run(ctx) {
    ctx.edit({ type: "save_part_types", types: [{ typeId: "example.digger", definition: digger() }] });
    const level = building.level(ctx, { name: "Yard", elevation: mm(0) });
    // East of the floors already here, so the yard never lands in a building. In an empty model it starts at the origin.
    const beside = ctx.model.ofKind("slab").filter(({ outline }) => outline.some(({ y }) => y > 0) && outline.some(({ y }) => y < 26000));
    const east = Math.max(0, ...beside.flatMap(({ outline }) => outline.map(({ x }) => x + 5000)));
    const at = (x: number, y: number) => ({ x: mm(east + x), y: mm(y) });
    const yard = building.floor(ctx, { level, points: [at(0, 0), at(23000, 0), at(23000, 26000), at(0, 26000)], thickness: mm(150) });
    const machine = equipment.place(ctx, { level, type: "example.digger", mark: "DG-1", at: at(11500, 11500) });
    // A low wall, its near face 11,000 ahead of the slew ring.
    const barrier = building.wall(ctx, { level, from: at(8500, 22650), to: at(14500, 22650), thickness: mm(300), height: mm(1100) });

    const move = await checks.move(ctx, { kind: "slide", partId: machine.id, localAxis: [0, 1, 0], from: mm(0), to: mm(8000), restsOn: [yard] });
    const [first] = move.contacts;
    ctx.report("DG-1 drives ahead at the barrier", { state: move.state, meets: first?.obstacleId === barrier ? "the barrier" : null, afterMm: first?.enterMm ?? null });
    ctx.label("Place a digger to drive, with a test weight on its hook: press W in 3D, walk up to it and press E");
  },
});
