// SPDX-License-Identifier: Apache-2.0
import { partDefinition, type PartModel3, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { joined, steeringWheel, wheelGrip, wheels, type Parts, type SteeringWheel } from "./showcase-drivable-parts";
import { pieces, STEEL, type Piece } from "./showcase-playable-parts";

const YELLOW = "part.yellow";
const DARK = "part.dark";
const RIM = "part.rim";
const SIDES = [["left", -1], ["right", 1]] as const;
const WHEEL: SteeringWheel = { y: 140, z: [1286, 1314], radius: 165, grip: 107 };
const TIRE = 400;
const AXLES = [{ id: "front_wheel", name: "Front wheel", y: 900, on: "knuckle" }, { id: "rear_wheel", name: "Rear wheel", y: -1000, on: "ground" }] as const;
/** The skip's hinge, across the front of the frame. */
const HINGE = { y: 1500, z: 860 } as const;
/** The ram's foot on the frame, and its eye under the skip, from the hinge. */
const RAM = { foot: { y: 420, z: 480 }, eye: { y: -420, z: -60 } } as const;
const RAM_SHUT = Math.hypot(HINGE.y + RAM.eye.y - RAM.foot.y, HINGE.z + RAM.eye.z - RAM.foot.z);

/** Sizes the sheet and its tests go by, from the dumper's own middle: ahead, behind and up. */
export const DUMPER_MM = { skipFront: 1650, rollBarBehind: 700, top: 2480 } as const;

type Corner = readonly [y: number, z: number];
/** Four corners seen from the side, extruded across: plates that lean. */
interface Plate { readonly id: string; readonly side: readonly [Corner, Corner, Corner, Corner]; readonly x: readonly [number, number]; readonly material: string }

function plates(all: readonly Plate[]): Parts {
  const corners = ["a", "b", "c", "d"] as const;
  return {
    sketches: all.map(({ id, side }) => ({
      id, name: id, plane: "center_lr", points: side.map(([u, v], i) => ({ id: `${id}_${corners[i]}`, u, v })),
      entities: corners.map((a, i) => ({ kind: "line", id: `${id}_${a}_edge`, a: `${id}_${a}`, b: `${id}_${corners[(i + 1) % 4]}` })),
      constraints: side.map(([u, v], i) => ({ kind: "fix", point: `${id}_${corners[i]}`, u, v })),
    })),
    profiles: all.map(({ id }) => ({ id: `${id}_outline`, name: id, sketch: id, outer: { edges: corners.map((a) => `${id}_${a}_edge`) } })),
    features: all.map(({ id, x: [start, end], material }) => ({ kind: "extrude", id: `${id}_solid`, name: id, operation: "join", profile: `${id}_outline`, start, end, material })),
  };
}

/** Round bars that lie front to back. Their plane faces the back, so what is ahead is drawn below zero. */
function bars(all: readonly { readonly id: string; readonly z: number; readonly radius: number; readonly y: readonly [number, number] }[]): Parts {
  return {
    sketches: all.map(({ id, z, radius }) => ({
      id, name: id, plane: "center_fb", points: [{ id: `${id}_c`, u: 0, v: z }],
      entities: [{ kind: "circle", id: `${id}_edge`, center: `${id}_c`, radius }],
      constraints: [{ kind: "fix", point: `${id}_c`, u: 0, v: z }],
    })),
    profiles: all.map(({ id }) => ({ id: `${id}_outline`, name: id, sketch: id, outer: { edges: [`${id}_edge`] } })),
    features: all.map(({ id, y: [back, front] }) => ({ kind: "extrude", id: `${id}_solid`, name: id, operation: "join", profile: `${id}_outline`, start: -front, end: -back, material: STEEL })),
  };
}

const solids = (ids: readonly string[]) => ids.map((id) => `${id}_solid`);

/**
 * A small site dumper: the skip rides in front of the driver over the front wheels, and tips forward about a hinge.
 * Its front is toward +y. Made up, and drawn flat-sided so Moves can read it. Most real ones steer by bending in the middle.
 */
export function siteDumper(): PartTypeDefinition {
  const boxes: readonly Piece[] = [
    { id: "chassis", plan: [-500, -1500, 500, 250], z: [330, 700], material: DARK },
    { id: "rear_axle", plan: [-640, -1050, 640, -950], z: [350, 450], material: DARK },
    { id: "front_axle", plan: [-560, 850, 560, 950], z: [330, 430], material: DARK },
    { id: "cross_member", plan: [-320, 1380, 320, 1480], z: [430, 640], material: DARK },
    { id: "grille", plan: [-300, -1512, 300, -1500], z: [760, 1080], material: DARK },
    { id: "exhaust", plan: [300, -1240, 360, -1180], z: [1150, 1640], material: STEEL },
    { id: "seat_box", plan: [-280, -690, 280, -190], z: [700, 950], material: YELLOW },
    { id: "seat", plan: [-240, -660, 240, -180], z: [950, 1050], material: DARK },
    { id: "backrest", plan: [-240, -695, 240, -620], z: [1050, 1500], material: DARK },
    { id: "dash", plan: [-410, 230, 410, 320], z: [700, 1200], material: YELLOW },
    { id: "column", plan: [-30, 110, 30, 170], z: [700, 1292], material: STEEL },
    { id: "spoke", plan: [-145, 128, 145, 152], z: [1292, 1306], material: STEEL },
    { id: "roll_bar_top", plan: [-500, -760, 500, -DUMPER_MM.rollBarBehind], z: [2420, DUMPER_MM.top], material: STEEL },
    { id: "skip_floor", plan: [-850, 500, 850, DUMPER_MM.skipFront], z: [860, 880], material: YELLOW },
    { id: "skip_front", plan: [-850, 1625, 850, DUMPER_MM.skipFront], z: [860, 1020], material: YELLOW },
    { id: "skip_lug", plan: [-40, 1040, 40, 1120], z: [760, 860], material: DARK },
    ...SIDES.flatMap(([side, s]): Piece[] => [
      { id: `rail_${side}`, plan: [s * 260 - 60, 250, s * 260 + 60, 1480], z: [430, 640], material: DARK },
      { id: `hinge_${side}`, plan: [s * 260 - 60, 1400, s * 260 + 60, 1500], z: [640, 850], material: DARK },
      { id: `step_${side}`, plan: [s * 560 - 60, -380, s * 560 + 60, 80], z: [380, 420], material: STEEL },
      { id: `rear_guard_${side}`, plan: [s * 700 - 200, -1440, s * 700 + 200, -560], z: [830, 860], material: YELLOW },
      { id: `roll_bar_post_${side}`, plan: [s * 470 - 30, -760, s * 470 + 30, -DUMPER_MM.rollBarBehind], z: [700, 2420], material: STEEL },
      { id: `skip_rim_${side}`, plan: [s * 865 - 15, 390, s * 865 + 15, DUMPER_MM.skipFront], z: [1350, 1400], material: YELLOW },
      ...AXLES.map(({ id, y }): Piece => ({ id: `${id}_hub_${side}`, plan: [s * 780 - 158, y - 35, s * 780 + 158, y + 35], z: [TIRE * 0.45, TIRE * 1.55], material: RIM })),
    ]),
  ];
  const leaning: readonly Plate[] = [
    { id: "engine_cover", side: [[-1500, 700], [-770, 700], [-770, 1230], [-1420, 1150]], x: [-430, 430], material: YELLOW },
    { id: "skip_back", side: [[500, 860], [530, 860], [420, 1400], [390, 1400]], x: [-850, 850], material: YELLOW },
    // Above the barriers it leans out to pour, so this is a piece of its own and the walk's box round the skip stays tight.
    { id: "lip_front", side: [[1635, 1020], [1660, 1020], [1850, 1400], [1825, 1400]], x: [-850, 850], material: YELLOW },
    ...SIDES.flatMap(([side, s]): Plate[] => {
      const x = [s * 837.5 - 12.5, s * 837.5 + 12.5] as const;
      return [
        { id: `skip_side_${side}`, side: [[500, 860], [1650, 860], [1650, 1400], [390, 1400]], x, material: YELLOW },
        { id: `lip_side_${side}`, side: [[1650, 1020], [1660, 1020], [1850, 1400], [1650, 1400]], x, material: YELLOW },
      ];
    }),
  ];
  const flat = pieces(boxes);
  const { sketches, profiles, features } = [
    plates(leaning),
    bars([{ id: "ram_barrel", z: RAM.foot.z, radius: 48, y: [RAM.foot.y - 30, RAM.foot.y + 640] }, { id: "ram_rod", z: RAM.foot.z, radius: 28, y: [RAM.foot.y + 60, RAM.foot.y + RAM_SHUT] }]),
    steeringWheel(WHEEL),
    wheels(SIDES.flatMap(([side, s]) => AXLES.map(({ id, y }) => ({ id: `${id}_${side}`, x: s * 780, y, radius: TIRE, width: 300 })))),
  ].reduce(joined, flat);
  const across = (y: number, z: number, x = 0) => ({ at: { x, y, z }, along: "x" }) as const;
  // How far the ram's eye is ahead of its foot and above it. The skip turns the eye about the hinge.
  const ahead = `(${HINGE.y - RAM.foot.y} + ${RAM.eye.y} * cos(tip) + ${RAM.eye.z} * sin(tip))`;
  const above = `(${HINGE.z - RAM.foot.z} - ${RAM.eye.y} * sin(tip) + ${RAM.eye.z} * cos(tip))`;
  const model: PartModel3 = {
    schema: 3, id: "site_dumper", referencePlanes: [], symbols: [], planDisplay: "model", types: [], closures: [], sketches, profiles, features,
    bodies: [
      { id: "steering", name: "Steering wheel", features: solids(["steering_wheel", "spoke"]) },
      { id: "roll_bar", name: "Roll bar", features: solids(["roll_bar_top", "roll_bar_post_left", "roll_bar_post_right"]) },
      { id: "skip", name: "Skip", features: solids(["skip_floor", "skip_front", "skip_lug", "skip_back", "skip_side_left", "skip_side_right", "skip_rim_left", "skip_rim_right"]) },
      { id: "skip_lip", name: "Skip lip", features: solids(["lip_front", "lip_side_left", "lip_side_right"]) },
      { id: "ram_barrel", name: "Tipping ram", features: solids(["ram_barrel"]) },
      { id: "ram_rod", name: "Tipping ram rod", features: solids(["ram_rod"]) },
      ...SIDES.flatMap(([side]) => [
        { id: `knuckle_${side}`, name: `Steering knuckle, ${side}`, features: [] },
        ...AXLES.map(({ id, name }) => ({ id: `${id}_${side}`, name: `${name}, ${side}`, features: solids([`${id}_${side}`, `${id}_hub_${side}`]) })),
      ]),
    ],
    joints: [
      { kind: "revolute", id: "steering", name: "Steering column", parent: "ground", child: "steering", axis: { at: { x: 0, y: WHEEL.y, z: 0 }, along: "z" }, value: { formula: "2 * steer" } },
      { kind: "fixed", id: "roll_bar", name: "Roll bar feet", parent: "ground", child: "roll_bar" },
      { kind: "revolute", id: "tip", name: "Skip hinge", parent: "ground", child: "skip", axis: across(HINGE.y, HINGE.z), value: { formula: "-tip" } },
      { kind: "fixed", id: "lip", name: "Skip seam", parent: "skip", child: "skip_lip" },
      { kind: "revolute", id: "ram_foot", name: "Ram foot", parent: "ground", child: "ram_barrel", axis: across(RAM.foot.y, RAM.foot.z), value: { formula: `atan2(${above}, ${ahead})` } },
      { kind: "prismatic", id: "ram_stroke", name: "Ram stroke", parent: "ram_barrel", child: "ram_rod", axis: { at: { x: 0, y: RAM.foot.y, z: RAM.foot.z }, along: "y" }, value: { formula: `sqrt(${ahead} ^ 2 + ${above} ^ 2) - ${RAM_SHUT}` } },
      ...SIDES.flatMap(([side, s]) => [
        { kind: "revolute" as const, id: `steer_${side}`, name: `Kingpin, ${side}`, parent: "ground", child: `knuckle_${side}`, axis: { at: { x: s * 780, y: 900, z: TIRE }, along: "z" as const }, value: { formula: "steer" } },
        ...AXLES.map(({ id, name, y, on }) => ({
          kind: "revolute" as const, id: `${id}_axle_${side}`, name: `${name} axle, ${side}`, parent: on === "ground" ? on : `${on}_${side}`, child: `${id}_${side}`,
          axis: across(y, TIRE, s * 780), value: { formula: `-rolled / ${TIRE} * 57.29577951` },
        })),
      ]),
    ],
  };
  return partDefinition("Site yard", {
    typeName: "Site dumper", category: "generic", typeParams: [], typeValues: {}, connectors: [], geometry: [], symbol: [],
    tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "showcase-yard-1" }, model,
    materials: [
      { id: YELLOW, name: "Yellow paint", color: "#f0ae1d", roughness: 0.45 }, { id: DARK, name: "Dark paint", color: "#33383d", roughness: 0.6 },
      { id: RIM, name: "Wheel rim", color: "#d9d6cc", roughness: 0.5 },
    ],
    instanceParams: [
      { name: "tip", label: "Skip tipped", kind: "angle", min: 0, max: 60, default: 0 },
      { name: "rolled", label: "Distance rolled", kind: "length", unit: "mm", min: 0, max: 2 * Math.PI * TIRE * 100, default: 0 },
      { name: "steer", label: "Steered left", kind: "angle", min: -28, max: 28, default: 0 },
    ],
    behaviors: [{
      kind: "drive", name: "Site dumper", seat: { x: 0, y: -430, z: 1050 }, topSpeedMmPerSec: 7000, accelerationMmPerSec2: 3000, turnDegPerSec: 70, rolled: "rolled", steered: "steer",
      controls: [{ name: "Skip", param: "tip", perSecond: 40 }], grips: { left: wheelGrip(-1, WHEEL), right: wheelGrip(1, WHEEL) },
    }],
  });
}
