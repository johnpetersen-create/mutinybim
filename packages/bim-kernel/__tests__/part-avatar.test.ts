import { AvatarFooting, AvatarGait, AvatarReach, avatarOf, avatarSteps, exampleFoldingLeaves, finishSteps, materialOf, partBodyPoses, partPoser, partTypeDefinitionSchema, partTypeIssues, partTypeProtocolFeatures, PARTS_BEHAVIORS_FEATURE, type AvatarStep, type PartAvatar, type PartTypeDefinition } from "../src";
import { motionCycle } from "../src/part-model/avatar-cycle";

const leaves = exampleFoldingLeaves();
const LOOK = { name: "gaze", label: "Gaze", kind: "angle" as const, min: -30, max: 40, default: 0 };
const worn = (avatar: PartAvatar, on: PartTypeDefinition = leaves): PartTypeDefinition => ({ ...on, behaviors: [{ kind: "avatar", ...avatar }] });
const flap: PartAvatar = {
  motions: [
    { when: "still", poses: [{ values: { fold_q: 0 } }] },
    { when: "walk", strideMm: 1000, poses: [{ values: { fold_q: 0.2 } }, { values: { fold_q: 0.6 } }] },
    { when: "air", seconds: 1, poses: [{ values: { fold_q: 1 } }] },
  ],
};
const STILL: AvatarStep = { seconds: 1 / 60, movedMm: 0, crouched: false, airborne: false, reach: 0, lookDeg: 0 };

function gaitOf(def: PartTypeDefinition) {
  const avatar = avatarOf(def);
  if (!avatar) throw new Error("not an avatar");
  const gait = new AvatarGait(def, avatar);
  return (step: Partial<AvatarStep>, frames = 1) => {
    let values = gait.step({ ...STILL, ...step });
    for (let i = 1; i < frames; i++) values = gait.step({ ...STILL, ...step });
    return values;
  };
}

describe("a part type people can wear", () => {
  it("stores an avatar, asks a peer to read it, and keeps fields a newer version added", () => {
    const def = worn({ ...flap, eyeHeightMm: 1500, voice: "deep" } as PartAvatar);
    expect(partTypeIssues(def)).toEqual([]);
    expect(partTypeDefinitionSchema.parse(def).behaviors).toEqual(def.behaviors);
    expect(partTypeProtocolFeatures(def)).toContain(PARTS_BEHAVIORS_FEATURE);
    expect(partTypeProtocolFeatures(leaves)).not.toContain(PARTS_BEHAVIORS_FEATURE);
  });

  it("needs no motions: the part glides", () => {
    expect(partTypeIssues(worn({}))).toEqual([]);
    expect(gaitOf(worn({}))({ movedMm: 50 }, 30)).toEqual({});
  });

  it.each([
    ["a value the part can't hold", { motions: [{ when: "walk", poses: [{ name: "Wide", values: { fold_q: 4 } }] }] }, /Wide/],
    ["a parameter that redraws a body", { motions: [{ when: "walk", poses: [{ values: { leaf_width: 5 } }] }] }, /leaf_width/],
    ["one motion twice", { motions: [{ when: "walk", poses: [{ values: { fold_q: 0 } }] }, { when: "walk", poses: [{ values: { fold_q: 1 } }] }] }, /two motions/],
    ["a look that isn't an angle", { look: "fold_q" }, /fold_q/],
    ["a look the part doesn't have", { look: "neck" }, /neck/],
  ])("refuses %s", (_why, avatar, message) => {
    expect(partTypeIssues(worn(avatar)).map((i) => i.message).join("\n")).toMatch(message);
  });

  it("refuses an avatar with no modeled shape, and one with more in it than a frame can draw", () => {
    const { model: _model, ...flat } = leaves;
    expect(partTypeIssues(worn({}, flat)).map((i) => i.message).join("\n")).toMatch(/modeled shape/);
    const many = { motions: [{ when: "walk", poses: Array.from({ length: 17 }, () => ({ values: { fold_q: 0 } })) }] };
    expect(partTypeDefinitionSchema.safeParse(worn(many)).success).toBe(false);
    expect(partTypeDefinitionSchema.safeParse(worn({ eyeHeightMm: 40 })).success).toBe(false);
  });
});

describe("AvatarGait", () => {
  it("climbs by the height gained, backwards on the way down, and holds still while its wearer hangs", () => {
    const step = gaitOf(worn({ motions: [{ when: "still", poses: [{ values: { fold_q: 0 } }] }, { when: "walk", strideMm: 1000, poses: [{ values: { fold_q: 0.1 } }] }, { when: "climb", strideMm: 800, poses: [{ values: { fold_q: 0.4 } }, { values: { fold_q: 0.8 } }] }] }));
    const at = () => step({ climbedMm: 0 }).fold_q ?? NaN;
    step({ climbedMm: 0 }, 120);
    expect(at()).toBeCloseTo(0.4, 3);
    step({ climbedMm: 10 }, 20);
    const up = at();
    expect(up).toBeGreaterThan(0.45);
    step({ climbedMm: 0 }, 60);
    expect(at()).toBeCloseTo(up, 6);
    step({ climbedMm: -10 }, 20);
    expect(at()).toBeCloseTo(0.4, 3);
    step({ climbedMm: -10 }, 20);
    expect(at()).toBeCloseTo(up, 3);
    step({}, 200);
    expect(step({}).fold_q).toBeCloseTo(0, 3);
  });

  it("stands, walks by distance covered, and flies, easing from one to the next", () => {
    const step = gaitOf(worn(flap));
    expect(step({}, 60).fold_q).toBeCloseTo(0, 3);
    const first = Number(step({ movedMm: 30 }).fold_q);
    expect(first).toBeGreaterThan(0);
    expect(first).toBeLessThan(0.2);
    // A full stride goes round both poses, and never past either.
    const seen = Array.from({ length: 120 }, () => Number(step({ movedMm: 30 }).fold_q)).slice(60);
    expect(Math.min(...seen)).toBeCloseTo(0.2, 1);
    expect(Math.max(...seen)).toBeCloseTo(0.6, 1);
    expect(Math.max(...seen)).toBeLessThanOrEqual(0.6);
    expect(step({ airborne: true, movedMm: 30 }, 90).fold_q).toBeCloseTo(1, 3);
    expect(step({}, 90).fold_q).toBeCloseTo(0, 3);
  });

  it("puts out what `use` names over any other motion, as far as the reach has gone, and takes it back", () => {
    const step = gaitOf(worn({ motions: [{ when: "walk", strideMm: 1000, poses: [{ values: { fold_q: 0.2 } }] }, { when: "use", poses: [{ values: { fold_q: 1 } }] }] }));
    expect(step({ movedMm: 30 }, 90).fold_q).toBeCloseTo(0.2, 3);
    expect(step({ movedMm: 30, reach: 0.5 }).fold_q).toBeCloseTo(0.6, 3);
    expect(step({ movedMm: 30, reach: 1 }).fold_q).toBe(1);
    expect(step({ movedMm: 30 }).fold_q).toBeCloseTo(0.2, 3);
  });

  it("looks where its wearer looks, as far as the joint goes", () => {
    const step = gaitOf(worn({ look: "gaze" }, { ...leaves, instanceParams: [...leaves.instanceParams, LOOK] }));
    expect(step({ lookDeg: 12 }).gaze).toBe(12);
    expect(step({ lookDeg: 80 }).gaze).toBe(40);
  });
});

it("poses a part again and again exactly as the model would draw it", () => {
  const pose = partPoser(leaves);
  for (const fold_q of [0, 0.35, 1, 0.35]) expect(pose?.({ fold_q })).toEqual(partBodyPoses(leaves, { fold_q }));
  // Out of reach: the caller keeps the pose it had.
  expect(pose?.({ fold_q: 0.5 })).not.toBeNull();
});

it("reads #rrggbb as a plain colour, and nothing else that looks like one", () => {
  expect(materialOf("#FFD21f")).toMatchObject({ id: "#ffd21f", color: "#ffd21f" });
  expect(materialOf("#ffd21f")).toBe(materialOf("#FFD21F"));
  for (const ref of ["#fff", "#gggggg", "ffd21f", "#ffd21f; url(x)"]) expect(materialOf(ref)).toBeNull();
});

describe("feet that stay where they land", () => {
  const box = (id: string, z: number, height: number) => ({ kind: "extrude" as const, id, name: id, operation: "join" as const, profile: "square", start: z, end: z + height });
  const angle = (name: string, min: number, max: number) => ({ name, label: name, kind: "angle" as const, default: 0, min, max });
  const revolute = (id: string, parent: string, z: number, formula: string) => ({ kind: "revolute" as const, id: `${id}_turn`, name: id, parent, child: id, axis: { at: { x: 0, y: 0, z }, along: "y" as const }, value: { formula } });
  /** A stool with one leg of three links, 1 m tall, hung from its seat. */
  const hopper: PartTypeDefinition = {
    ...leaves, typeName: "Hopper", typeParams: [], typeValues: {}, positions: [], connectors: [],
    instanceParams: [angle("hip", -60, 80), angle("knee", 0, 120), angle("ankle", -40, 40), { name: "drop", label: "Drop", kind: "length", default: 0, min: 0, max: 400 }],
    model: {
      schema: 3, id: "hopper", planDisplay: "both", referencePlanes: [], symbols: [], types: [],
      sketches: [{ id: "s", name: "s", plane: "base", points: [{ id: "a", u: -40, v: -40 }, { id: "b", u: 40, v: -40 }, { id: "c", u: 40, v: 40 }, { id: "d", u: -40, v: 40 }], entities: [{ kind: "rectangle", id: "r", corners: ["a", "b", "c", "d"] }], constraints: [] }],
      profiles: [{ id: "square", name: "square", sketch: "s", outer: { edges: ["r"] } }],
      features: [box("seat_box", 1000, 60), box("upper_box", 520, 470), box("lower_box", 60, 450), box("foot_box", 0, 50)],
      bodies: [{ id: "seat", name: "Seat", features: ["seat_box"] }, { id: "upper", name: "Upper", features: ["upper_box"] }, { id: "lower", name: "Lower", features: ["lower_box"] }, { id: "foot", name: "Foot", features: ["foot_box"] }],
      joints: [
        { kind: "prismatic", id: "sink", name: "Sink", parent: "ground", child: "seat", axis: { at: { x: 0, y: 0, z: 1000 }, along: "z" }, value: { formula: "-drop" } },
        revolute("upper", "seat", 1000, "-hip"), revolute("lower", "upper", 510, "knee"), revolute("foot", "lower", 50, "-ankle"),
      ],
      closures: [],
    },
  };
  const STRIDE = 1000;
  const walk = (plants: boolean): PartAvatar => ({ motions: [{
    when: "walk", strideMm: STRIDE, poses: [{ values: { hip: 24, knee: 14, ankle: 0, drop: 60 } }, { values: { hip: 10, knee: 26, ankle: 0, drop: 60 } }, { values: { hip: -8, knee: 20, ankle: 0, drop: 60 } }, { values: { hip: 20, knee: 60, ankle: 0, drop: 60 } }],
    ...(plants ? { plants: [-40, 40].map((x) => ({ body: "foot", at: { x, y: 0, z: 0 }, from: 0, to: 0.5, with: ["hip", "knee", "ankle"] })) } : {}),
  }] });
  /** How far the foot wanders over the ground while it should stand on it. */
  const slips = (avatar: PartAvatar, mmPerSec: number) => {
    const def = worn(avatar, hopper);
    expect(partTypeIssues(def)).toEqual([]);
    const pose = partPoser(def)!;
    const gait = new AvatarGait(def, avatarOf(def)!);
    const on: { x: number; z: number }[] = [];
    let [round, walked, was] = [0, 0, 0];
    // Some steps to be at full speed, then one to look at.
    for (let i = 0; i < 900 && round < 5; i++) {
      const values = gait.step({ ...STILL, seconds: 1 / 60, movedMm: mmPerSec / 60 });
      walked += mmPerSec / 60;
      const u = (gait as unknown as { tracks: { phase: number; motion: { when: string } }[] }).tracks.find((t) => t.motion.when === "walk")!.phase;
      if (u < was) round++;
      was = u;
      if (round !== 4 || u < 0.04 || u > 0.46) continue;
      const m = pose(values)!.find((b) => b.id === "foot")!.transform;
      // Where the sole's middle is over the ground, the walker being this far along.
      on.push({ x: m[12]! + walked, z: m[14]! });
    }
    const spread = (at: number[]) => Math.max(...at) - Math.min(...at);
    return { x: spread(on.map((p) => p.x)), z: spread(on.map((p) => p.z)) };
  };

  it("alters a walk so a planted point neither slides nor sinks", () => {
    const drawn = slips(walk(false), 1400);
    const held = slips(walk(true), 1400);
    expect(drawn.x).toBeGreaterThan(40);
    expect(held.x).toBeLessThan(6);
    expect(held.z).toBeLessThan(4);
    // Half the speed that is fully walking: shorter steps, and the foot still stays put.
    expect(slips(walk(true), 450).x).toBeLessThan(20);
  });

  it("is worked out in small steps to the same walk, and places only the bodies asked for on the way", () => {
    const [one, two] = [worn(walk(true), hopper), worn(walk(true), hopper)];
    let steps = 0;
    for (const _ of avatarSteps(one, avatarOf(one)!)) steps++;
    expect(steps).toBeGreaterThan(40);
    const [stepped, atOnce] = [one, two].map((def) => motionCycle(def, avatarOf(def)!, avatarOf(def)!.motions![0]!));
    expect(stepped).toEqual(atOnce);
    const pose = partPoser(one)!;
    const values = { hip: 12, knee: 30 };
    expect(pose(values, new Set(["foot"]))).toEqual(pose(values)!.filter((b) => b.id === "foot"));
  });

  it("works a walk out once for a type, whoever wears it", () => {
    const def = worn(walk(true), hopper);
    const avatar = avatarOf(def)!;
    const cycle = () => motionCycle(def, avatar, avatar.motions![0]!);
    expect(cycle()).toBe(cycle());
    expect(cycle().map((c) => c.name).sort()).toEqual(["ankle", "drop", "hip", "knee"]);
  });

  it.each([
    [{ body: "tail", from: 0, to: 0.5, with: ["hip"] }, 1000, /no body tail/],
    [{ body: "foot", from: 0.5, to: 0.4, with: ["hip"] }, 1000, /in that order/],
    [{ body: "foot", from: 0, to: 0.4, with: ["wing"] }, 1000, /wing isn't/],
    [{ body: "foot", from: 0, to: 0.4, with: ["hip"] }, undefined, /give it a stride/],
  ])("says what is wrong with a plant", (plant, strideMm, message) => {
    const avatar = { motions: [{ when: "walk", ...(strideMm ? { strideMm } : { seconds: 1 }), poses: [{ values: { hip: 0 } }], plants: [{ ...plant, at: { x: 0, y: 0, z: 0 } }] }] };
    expect(partTypeIssues(worn(avatar, hopper)).map((i) => i.message).join("\n")).toMatch(message);
  });

  it("adds a breath to whatever it does, and blinks now and then, each wearer in their own time", () => {
    const def = worn({
      motions: [{ when: "still", poses: [{ values: { hip: 10 } }] }],
      layers: [{ name: "Breath", seconds: 4, poses: [{ values: { hip: 0 } }, { values: { hip: 5 } }] }, { name: "Blink", seconds: 0.2, restSeconds: [2, 4], poses: [{ values: { knee: 90 } }] }],
    }, hopper);
    expect(partTypeIssues(def)).toEqual([]);
    const seen = (wearer: number) => {
      const gait = new AvatarGait(def, avatarOf(def)!, wearer);
      return Array.from({ length: 60 * 30 }, () => ({ ...gait.step(STILL) }));
    };
    const [one, two] = [seen(0), seen(1)];
    const of = (list: typeof one, name: string) => list.map((v) => Number(v[name]));
    expect(Math.min(...of(one, "hip"))).toBeCloseTo(10, 1);
    expect(Math.max(...of(one, "hip"))).toBeCloseTo(15, 1);
    const blinks = of(one, "knee").filter((v, i, all) => v > 45 && (all[i - 1] ?? 0) <= 45).length;
    expect(blinks).toBeGreaterThanOrEqual(6);
    expect(blinks).toBeLessThanOrEqual(15);
    expect(of(one, "knee").filter((v) => v === 0).length).toBeGreaterThan(1500);
    expect(two).not.toEqual(one);
    expect(seen(0)).toEqual(one);
  });

  it("turns its head first and its body after, and at once when it walks off", () => {
    const def = worn({ turn: "ankle" }, hopper);
    const gait = new AvatarGait(def, avatarOf(def)!);
    // A small look round stays in the neck.
    expect(gait.step({ ...STILL, turnedDeg: 15 }).ankle).toBeCloseTo(15);
    for (let i = 0; i < 120; i++) gait.step(STILL);
    expect(gait.behindDeg).toBeCloseTo(15);
    // Further than the neck goes, the body comes too, then catches up.
    expect(gait.step({ ...STILL, turnedDeg: 90 }).ankle).toBeLessThanOrEqual(40);
    for (let i = 0; i < 120; i++) gait.step(STILL);
    expect(Math.abs(gait.behindDeg)).toBeLessThan(2.1);
    gait.step({ ...STILL, turnedDeg: -15 });
    for (let i = 0; i < 90; i++) gait.step({ ...STILL, movedMm: 20 });
    expect(Math.abs(gait.behindDeg)).toBeLessThan(0.1);
  });

  it("takes a hand to what it holds with whatever joints its arm has, follows it, and lets go", () => {
    const def = worn({ holds: [{ side: "right", body: "foot", at: { x: 0, y: 0, z: 0 }, with: ["hip", "knee", "ankle"], values: { drop: 20 } }] }, hopper);
    expect(partTypeIssues(def)).toEqual([]);
    const poses = jest.fn(partPoser(def)!);
    const reach = new AvatarReach(def, avatarOf(def)!, poses);
    const at = (x: number, z: number, seconds = 1 / 60) => {
      const held = { right: { at: [x, 0, z] as const, out: [0, 0, 1] as const } };
      const m = reach.step({}, held, seconds)!.find((b) => b.id === "foot")!.transform;
      return { miss: Math.hypot(m[12]! - x, m[14]! - z), resting: reach.resting(held) };
    };
    for (let i = 0; i < 90; i++) at(180, 160);
    expect(at(180, 160)).toEqual({ miss: expect.any(Number), resting: true });
    expect(at(180, 160).miss).toBeLessThan(1);
    // It keeps up with something that moves 300 mm/s.
    const worst = Math.max(...Array.from({ length: 60 }, (_, i) => at(180 - i * 5, 160).miss));
    expect(worst).toBeLessThan(12);
    poses.mockClear();
    for (let i = 0; i < 30; i++) at(-115, 160);
    poses.mockClear();
    at(-115, 160);
    expect(poses).toHaveBeenCalledTimes(1);
    // Out of reach it goes as far that way as it can, and nothing breaks.
    for (let i = 0; i < 60; i++) at(3000, 160);
    expect(at(3000, 160).miss).toBeLessThan(2900);
    for (let i = 0; i < 120; i++) reach.step({}, {}, 1 / 60);
    expect(reach.step({}, {}, 1 / 60)!.find((b) => b.id === "foot")!.transform[14]).toBeCloseTo(0);
    expect(reach.resting({})).toBe(true);
  });

  it("says when nothing moved, so nobody poses one who stands still far off", () => {
    const def = worn({ motions: [{ when: "still", poses: [{ values: { hip: 10 } }, { values: { hip: 12 } }] }], layers: [{ seconds: 4, poses: [{ values: { knee: 0 } }, { values: { knee: 5 } }] }] }, hopper);
    const gait = new AvatarGait(def, avatarOf(def)!);
    gait.step(STILL);
    expect(gait.moving).toBe(true);
    gait.step({ ...STILL, far: true });
    gait.step({ ...STILL, far: true });
    expect(gait.moving).toBe(false);
    gait.step({ ...STILL, far: true, movedMm: 10 });
    gait.step({ ...STILL, far: true, lookDeg: 5 });
    expect(gait.moving).toBe(true);
  });
});

describe("what an avatar stands on", () => {
  // A trunk on two legs a metre long, each turning about its top, with a sole 200 mm long.
  const leg = (y: number) => [0, y, 1000, -50, y, 0, 150, y, 0];
  const footing = finishSteps(AvatarFooting.steps([
    { body: "trunk", positions: [0, 0, 1000, 0, 0, 1800, 400, 0, 1500] },
    { body: "left", positions: leg(100) },
    { body: "right", positions: leg(-100) },
  ]));
  type Placed = Parameters<AvatarFooting["lift"]>[0][number];
  /** Turned about its top, toes up for more than zero, and moved up. */
  const turned = (id: string, deg: number, up = 0): Placed => {
    const [c, s] = [Math.cos(deg * Math.PI / 180), Math.sin(deg * Math.PI / 180)];
    return { id, transform: [c, 0, s, 0, 0, 1, 0, 0, -s, 0, c, 0, 1000 * s, 0, 1000 * (1 - c) + up, 1] };
  };

  it("is moved so the lower foot is where it was drawn, heel or toe, up or down", () => {
    expect(footing.lift([turned("trunk", 0), turned("left", 0), turned("right", 0)])).toBeCloseTo(0);
    // Both swung: the foot behind stands on its toes.
    const [back, front] = [turned("left", -10), turned("right", 15)];
    const heightOf = ({ transform: m }: Placed) => Math.min(...[-50, 150].map((x) => m[2] * x + m[14]));
    const lift = footing.lift([front, back]);
    expect(lift).toBeCloseTo(-Math.min(heightOf(back), heightOf(front)));
    expect(Math.abs(lift)).toBeGreaterThan(5);
    expect(footing.lift([turned("left", 0, -12), turned("right", 40)])).toBeCloseTo(12);
  });

  it("touches the ground with what is down, whichever way it lies, and with nothing that lifted", () => {
    const at = (...pose: Placed[]) => footing.touches(pose, footing.lift(pose));
    const flat = at(turned("trunk", 0), turned("left", 0), turned("right", 0));
    expect(flat).toHaveLength(2);
    expect(flat[0]).toMatchObject({ x: expect.closeTo(50), y: expect.closeTo(100), long: expect.closeTo(100), firm: expect.closeTo(1) });
    expect(Math.sin(flat[0]?.turn ?? 1)).toBeCloseTo(0);
    // On its heel: only the heel, and the other foot is up.
    const heel = at(turned("left", 20), turned("right", 20, 30));
    expect(heel).toHaveLength(1);
    expect(heel[0]?.long).toBeLessThan(20);
    expect(at(turned("left", 0, 400), turned("right", 0, 400))).toEqual([]);
  });

  it("touches it right under a wheel, however far it rolled", () => {
    const ring = Array.from({ length: 72 }, (_, i) => (i * Math.PI) / 36).flatMap((a) => [-50, 50].flatMap((y) => [300 * Math.sin(a), y, 300 - 300 * Math.cos(a)]));
    const wheel = finishSteps(AvatarFooting.steps([{ body: "wheel", positions: ring }, { body: "seat", positions: [0, 0, 1200] }]));
    for (let deg = 0; deg < 360; deg += 7) {
      const [c, s] = [Math.cos(deg * Math.PI / 180), Math.sin(deg * Math.PI / 180)];
      const pose = [{ id: "wheel", transform: [c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, -300 * s, 0, 300 * (1 - c), 1] }] satisfies Placed[];
      const [touch, ...more] = wheel.touches(pose, wheel.lift(pose));
      expect(more).toEqual([]);
      expect(Math.abs(touch?.x ?? 999)).toBeLessThan(30);
      expect(Math.max(touch?.long ?? 999, touch?.wide ?? 999)).toBeLessThan(100);
      expect(touch?.firm).toBeCloseTo(1);
    }
  });

  it("leaves a hop a hop, and doesn't stand it on a hand that hangs lower than its feet", () => {
    expect(footing.lift([turned("left", 0, 400), turned("right", 0, 400)])).toBe(-80);
    expect(footing.lift([turned("trunk", 0, -1500), turned("left", 0), turned("right", 0)])).toBeCloseTo(0);
    expect(footing.lift([])).toBe(0);
  });
});
