import { building, defineScript, equipment, parts, units } from "@permitzip/bim-script";

const mm = units.mm;

export default defineScript({
  kind: "layout",
  notes: { publicNote: "Placed a forklift to drive while walking, in a small warehouse." },
  reads: { levels: true, kinds: ["slab"] },
  parameters: {},
  run(ctx) {
    const wheelGrip = (side: -1 | 1) => ({ kind: "bar", body: "steering", at: [mm(side * 107), mm(277), mm(1180)], out: [0, -0.45, 0.89], along: [0.71, side * -0.71, 0], thickness: mm(28) }) as const;
    const steel = "architecture.charcoal_metal";
    const truck = parts.part("Forklift", { type: "3 m lift", category: "generic" });
    truck.instanceParam("lift", { label: "Forks raised", kind: "length", min: 0, max: 3000, default: 0 });
    truck.instanceParam("tilt", { label: "Mast tilted back", kind: "angle", min: -4, max: 8, default: 0 });
    truck.instanceParam("steer", { label: "Steered left", kind: "angle", min: -40, max: 40, default: 0 });
    // The truck. Its front is toward +y.
    truck.box({ length: mm(1080), width: mm(1900), height: mm(480) }, { y: mm(-250), base: mm(150), id: "chassis" });
    truck.box({ length: mm(1040), width: mm(500), height: mm(420) }, { y: mm(-950), base: mm(630), id: "counterweight" });
    truck.box({ length: mm(500), width: mm(480), height: mm(300) }, { y: mm(-420), base: mm(630), id: "seat" });
    truck.box({ length: mm(500), width: mm(90), height: mm(480) }, { y: mm(-650), base: mm(930), id: "backrest" });
    truck.box({ length: mm(700), width: mm(160), height: mm(520) }, { y: mm(520), base: mm(630), id: "dash" });
    // A wheel to steer by, lying flat on its column. Its rim is as thick as fingers close round.
    truck.box({ length: mm(60), width: mm(60), height: mm(542) }, { y: mm(170), base: mm(630), id: "column", material: steel });
    truck.box({ length: mm(290), width: mm(24), height: mm(14) }, { y: mm(170), base: mm(1172), id: "spoke", material: steel });
    truck.extrude(parts.circle(mm(330)).hole(parts.circle(mm(274))).at(mm(0), mm(170)), { on: "plan", from: mm(1166), to: mm(1194), id: "steering_wheel", material: steel });
    for (const x of [-480, 480]) {
      for (const y of [-1050, 560]) truck.box({ length: mm(70), width: mm(70), height: mm(1520) }, { x: mm(x), y: mm(y), base: mm(630), material: steel });
      truck.cylinder({ diameter: mm(620), length: mm(200), axis: "x" }, { x: mm(x), y: mm(420), base: mm(0), material: steel });
      truck.cylinder({ diameter: mm(460), length: mm(180), axis: "x" }, { x: mm(x), y: mm(-880), base: mm(0), id: x < 0 ? "rear_left" : "rear_right", material: steel });
    }
    truck.box({ length: mm(1080), width: mm(1700), height: mm(60) }, { y: mm(-240), base: mm(2150), id: "guard", material: steel });
    // The mast tilts, the inner rails rise half as far as the carriage, and the forks go with the carriage.
    for (const x of [-330, 330]) {
      truck.box({ length: mm(90), width: mm(130), height: mm(2050) }, { x: mm(x), y: mm(800), base: mm(100), id: x < 0 ? "outer_left" : "outer_right", material: steel });
      truck.box({ length: mm(70), width: mm(90), height: mm(2000) }, { x: mm(x * 0.74), y: mm(800), base: mm(110), id: x < 0 ? "inner_left" : "inner_right", material: steel });
    }
    truck.box({ length: mm(960), width: mm(50), height: mm(900) }, { y: mm(905), base: mm(140), id: "carriage", material: steel });
    for (const x of [-250, 250]) truck.box({ length: mm(120), width: mm(1070), height: mm(45) }, { x: mm(x), y: mm(1465), base: mm(50), id: x < 0 ? "fork_left" : "fork_right", material: steel });
    truck.mechanism({
      bodies: [
        { id: "steering", name: "Steering wheel", features: ["steering_wheel", "spoke"] },
        ...["left", "right"].map((side) => ({ id: `rear_${side}`, name: `Rear wheel, ${side}`, features: [`rear_${side}`] })),
        { id: "mast", name: "Mast", features: ["outer_left", "outer_right"] },
        { id: "inner", name: "Inner rails", features: ["inner_left", "inner_right"] },
        { id: "carriage", name: "Carriage", features: ["carriage"] },
        // A body of their own, so they slide under a load the carriage stops at.
        { id: "forks", name: "Forks", features: ["fork_left", "fork_right"] },
      ],
      joints: [
        // It steers from the back: to go left, the rear wheels point right, and the driver's wheel goes round further than they do.
        { kind: "revolute", id: "steering", name: "Steering column", parent: "ground", child: "steering", axis: { at: { x: 0, y: 170, z: 0 }, along: "z" }, value: { formula: "1.5 * steer" } },
        ...[-480, 480].map((x) => ({ kind: "revolute" as const, id: x < 0 ? "steer_left" : "steer_right", name: "Kingpin", parent: "ground", child: x < 0 ? "rear_left" : "rear_right", axis: { at: { x, y: -880, z: 230 }, along: "z" as const }, value: { formula: "-steer" } })),
        { kind: "revolute", id: "tilt", name: "Tilt cylinders", parent: "ground", child: "mast", axis: { at: { x: 0, y: 700, z: 300 }, along: "x" }, value: { param: "tilt" } },
        { kind: "prismatic", id: "inner_lift", name: "Inner lift", parent: "mast", child: "inner", axis: { at: { x: 0, y: 800, z: 0 }, along: "z" }, value: { formula: "lift / 2" } },
        { kind: "prismatic", id: "carriage_lift", name: "Carriage lift", parent: "mast", child: "carriage", axis: { at: { x: 0, y: 800, z: 0 }, along: "z" }, value: { param: "lift" } },
        { kind: "prismatic", id: "fork_lift", name: "Fork lift", parent: "mast", child: "forks", axis: { at: { x: 0, y: 800, z: 0 }, along: "z" }, value: { param: "lift" } },
      ],
      closures: [],
    });
    truck.drive({
      name: "Forklift", seat: { y: mm(-400), z: mm(930) }, topSpeed: mm(6000), acceleration: mm(3000), turnDegPerSec: 95, steered: "steer",
      controls: [{ name: "Forks", param: "lift", perSecond: mm(700) }, { name: "Mast", param: "tilt", perSecond: 8 }],
      // The driver's hands go round with the wheel, because their grips name its body, until they get off.
      grips: { left: wheelGrip(-1), right: wheelGrip(1) },
    });

    const rack = parts.part("Pallet rack bay", { type: "2700 x 1000", category: "generic" });
    for (const x of [-1350, 1350]) for (const y of [-460, 460]) rack.box({ length: mm(90), width: mm(80), height: mm(4200) }, { x: mm(x), y: mm(y), material: steel });
    for (const base of [1500, 2900]) for (const y of [-460, 460]) rack.box({ length: mm(2610), width: mm(50), height: mm(120) }, { y: mm(y), base: mm(base) });
    for (const base of [1620, 3020]) for (const x of [-650, 650]) rack.box({ length: mm(1000), width: mm(900), height: mm(900) }, { x: mm(x), base: mm(base) });

    const pallet = parts.part("Loaded pallet", { type: "1200 x 1000", category: "generic" });
    for (const x of [-450, 0, 450]) pallet.box({ length: mm(100), width: mm(1000), height: mm(110) }, { x: mm(x) });
    pallet.box({ length: mm(1200), width: mm(1000), height: mm(900) }, { base: mm(110) });

    ctx.edit({
      type: "save_part_types",
      types: [
        { typeId: "example.forklift", definition: truck.build() },
        { typeId: "example.rack-bay", definition: rack.build() },
        { typeId: "example.loaded-pallet", definition: pallet.build() },
      ],
    });
    const level = building.level(ctx, { name: "Warehouse", elevation: mm(0) });
    // East of the floors already here, so the warehouse never lands in a building. In an empty model it starts at the origin.
    const beside = ctx.model.ofKind("slab").filter(({ outline }) => outline.some(({ y }) => y > 0) && outline.some(({ y }) => y < 16000));
    const east = Math.max(0, ...beside.flatMap(({ outline }) => outline.map(({ x }) => x + 5000)));
    const at = (x: number, y: number) => ({ x: mm(east + x), y: mm(y) });
    building.floor(ctx, { level, points: [at(0, 0), at(26000, 0), at(26000, 16000), at(0, 16000)], thickness: mm(150) });
    equipment.place(ctx, { level, type: "example.forklift", mark: "FL-1", at: at(3000, 3000), rotationDeg: -90 });
    // Two rows with a 4 m aisle round each, so there is a lap to drive.
    for (const [row, y] of [5600, 10400].entries()) {
      for (let bay = 0; bay < 5; bay++) equipment.place(ctx, { level, type: "example.rack-bay", mark: `R-${row + 1}${bay + 1}`, at: at(6700 + 2800 * bay, y) });
    }
    for (const [n, [x, y]] of ([[3000, 13000], [22500, 8000], [13000, 8000]] as const).entries()) equipment.place(ctx, { level, type: "example.loaded-pallet", mark: `P-${n + 1}`, at: at(x, y) });
    ctx.label("Place a forklift to drive in a small warehouse: press W in 3D, walk up to it and press E");
  },
});
