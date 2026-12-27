import { applyMat4 } from "../src/part-model/mat4";
import { playPartType } from "../src/play/part-type";
import { DEFAULT_SETTINGS, DEFAULT_WALKER_BODY, DRIVE_START, driveControls, driveAtRest, driveControlValuesSchema, driveFollowers, driveOf, drivePoseSchema, DRIVER_EYE_MM, driverEyeMm, driverStands, driveSeat, driveSeatMove, easeDrive, exampleFoldingLeaves, executeCommand, GROUND_BODY, MAX_DRIVE_CONTROLS, PartPlay, partPoser, PARTS_BEHAVIORS_FEATURE, partTypeDefinitionSchema, partTypeIssues, partTypeProtocolFeatures, readDriveControls, rolledMm, steeredBy, stepDrive, stepDriveControl, stepDriveFollowers, travelDrive, withUpgradePolicy, type DriveInput, type DrivePose, type DriveState, type ModelState, type PartDrive, type PartTypeDefinition } from "../src";

const cart: PartDrive = {
  name: "Cart", seat: { x: 0, y: 0, z: 900 }, topSpeedMmPerSec: 4000, accelerationMmPerSec2: 2000, turnDegPerSec: 90,
  controls: [{ name: "Leaves", param: "fold_q", perSecond: 0.5 }],
};
const leaves = exampleFoldingLeaves();
const driven = (drive: object, more: Partial<PartTypeDefinition> = {}): PartTypeDefinition => ({ ...leaves, ...more, behaviors: [{ kind: "drive", ...drive }] });
const anywhere = () => true;

function drive(input: DriveInput, seconds: number, over: { from?: DriveState; fits?: (pose: DrivePose) => boolean; how?: PartDrive; fps?: number } = {}): DriveState {
  const fps = over.fps ?? 60;
  let state = over.from ?? DRIVE_START;
  for (let i = 0; i < Math.round(seconds * fps); i++) state = stepDrive(over.how ?? cart, state, input, 1 / fps, over.fits ?? anywhere);
  return state;
}

describe("a drive on a part type", () => {
  it("is stored with what a newer version added, and asks a peer to read it", () => {
    const def = driven({ ...cart, horn: "beep" });
    expect(partTypeIssues(def)).toEqual([]);
    expect(partTypeDefinitionSchema.parse(def).behaviors).toEqual(def.behaviors);
    expect(driveOf(def)).toMatchObject({ ...cart, horn: "beep" });
    expect(driveOf(leaves)).toBeNull();
    expect(partTypeProtocolFeatures(def)).toContain(PARTS_BEHAVIORS_FEATURE);
    expect(partTypeProtocolFeatures(leaves)).not.toContain(PARTS_BEHAVIORS_FEATURE);
  });

  it("keeps stationary controls at the placement and rejects ambiguous or empty controls", () => {
    const fixed = { ...cart, kind: "stationary_drive", topSpeedMmPerSec: 0, accelerationMmPerSec2: 0, turnDegPerSec: 0 };
    const def = driven(fixed);
    expect(partTypeIssues(def)).toEqual([]);
    const how = driveOf(partTypeDefinitionSchema.parse(def));
    if (!how) throw new Error("the stationary controls must be readable");
    expect(drive({ throttle: 1, steer: -1 }, 1, { how })).toEqual(DRIVE_START);
    expect(steeredBy(how, DRIVE_START, { xMm: 40, yMm: 0, headingDeg: 5 }, 0.04)).toBe(0);
    for (const extra of [{ controls: [] }, { topSpeedMmPerSec: 100 }, { turnsInPlace: true }, { rolled: "roll" }]) {
      expect(partTypeDefinitionSchema.safeParse(driven({ ...fixed, ...extra })).success).toBe(false);
    }
    const why = (extra: object) => partTypeIssues(driven({ ...fixed, ...extra })).map(({ field, message }) => [field.replace("behaviors.stationary_drive.", ""), message]);
    for (const speed of ["topSpeedMmPerSec", "accelerationMmPerSec2", "turnDegPerSec"]) for (const value of [undefined, null, 500]) {
      expect(why({ [speed]: value })).toEqual([[speed, expect.stringMatching(/^Stationary controls: On a fixed base, set the top speed, acceleration and turning speed to 0/)]]);
    }
    expect(why({ rolled: "roll" })).toEqual([["rolled", expect.stringMatching(/leave out turning in place, reversing, rolled and steered/)]]);
    for (const controls of [undefined, []]) expect(why({ controls })).toEqual([["controls", expect.stringMatching(/at least one control/)]]);
    expect(partTypeIssues({ ...def, behaviors: [fixed, { ...cart, kind: "drive" }] }))
      .toEqual(expect.arrayContaining([expect.objectContaining({ message: expect.stringMatching(/either stationary controls or a mobile drive/) })]));
  });

  it("says what each hand holds, whichever hands that is", () => {
    const grips = { right: { kind: "bar", at: [150, 200, 1100], out: [0, -0.5, 0.87], along: [0, 1, 0], thicknessMm: 28 } };
    const def = driven({ ...cart, grips });
    expect(partTypeIssues(def)).toEqual([]);
    expect(driveOf(partTypeDefinitionSchema.parse(def))?.grips).toEqual(grips);
  });

  it("takes each hand with the body its grip names, and with the seat when it names none", () => {
    const grip = { kind: "bar", at: [1000, 0, 900] as [number, number, number], out: [0, 0, 1] as [number, number, number] };
    const drive = driveOf(driven({ ...cart, grips: { left: { ...grip, body: "first" }, right: grip } }));
    const bodies = partPoser(leaves)?.({ fold_q: 1 });
    if (!drive?.grips || !bodies) throw new Error("the leaves can't stand there");
    const { left, right } = drive.grips;
    const at = (how: PartDrive, hand: typeof left) => applyMat4(driveSeatMove(how, bodies, hand), grip.at).map((n) => Math.round(Math.abs(n)));
    expect(at(drive, left)).toEqual([0, 1000, 900]);
    expect(at(drive, right)).toEqual([1000, 0, 900]);
    expect(at({ ...drive, seatBody: "first" }, right)).toEqual([0, 1000, 900]);
    expect(at({ ...drive, seatBody: "first" }, { ...grip, body: GROUND_BODY })).toEqual([1000, 0, 900]);
  });

  it.each([
    ["no top speed", { ...cart, topSpeedMmPerSec: 0 }],
    ["a speed nothing could follow", { ...cart, topSpeedMmPerSec: 1e6 }],
    ["a seat that isn't anywhere", { ...cart, seat: { x: NaN, y: 0, z: 0 } }],
    ["a key that isn't a letter", { ...cart, controls: [{ name: "Leaves", param: "fold_q", perSecond: 1, keys: ["Space", "F"] }] }],
    ["a grip that follows a parameter", { ...cart, grips: { left: { kind: "bar", at: [{ param: "fold_q" }, 0, 900], out: [0, 0, 1] } } }],
    ["too many controls", { ...cart, controls: Array.from({ length: 9 }, () => ({ name: "Leaves", param: "fold_q", perSecond: 1 })) }],
  ])("can't be read with %s", (_why, how) => {
    expect(partTypeDefinitionSchema.safeParse(driven(how)).success).toBe(false);
  });

  it.each([
    ["a control the part doesn't have", driven({ ...cart, controls: [{ name: "Boom", param: "boom", perSecond: 1 }] }), /Boom moves boom/],
    ["a control that redraws a body", driven({ ...cart, controls: [{ name: "Width", param: "leaf_width", perSecond: 1 }] }), /Width/],
    ["a key that walks", driven({ ...cart, controls: [{ name: "Leaves", param: "fold_q", perSecond: 1, keys: ["W", "S"] }] }), /can't have the key W; a walk leaves R, F/],
    ["the key that hides the walk's list of keys", driven({ ...cart, controls: [{ name: "Leaves", param: "fold_q", perSecond: 1, keys: ["Y", "H"] }] }), /can't have the key H/],
    ["more controls than pairs of keys", driven({ ...cart, controls: ["RT", "FG", "UI", "JK", "OZ", "LX", "VN"].map((k) => ({ name: "Leaves", param: "fold_q", perSecond: 1, keys: [...k] })).concat({ name: "Leaves", param: "fold_q", perSecond: 1 } as never) }), /more controls than there are pairs/],
    ["a key used twice", driven({ ...cart, controls: [{ name: "Leaves", param: "fold_q", perSecond: 1, keys: ["R", "R"] }] }), /already does something else/],
    ["an interaction over the whole part", driven(cart, { interactions: [{ id: "a", name: "Door", trigger: "use", states: [{ name: "Shut", values: { fold_q: 0 } }, { name: "Open", values: { fold_q: 1 } }] }] }), /can't be got on/],
    ["an interaction called what getting on is", driven(cart, { interactions: [{ id: "drive", name: "Door", trigger: "use", body: "leaf_1", states: [{ name: "Shut", values: { fold_q: 0 } }, { name: "Open", values: { fold_q: 1 } }] }] }), /another one/],
    ["a seat on a body the part doesn't have", driven({ ...cart, seatBody: "deck" }), /seat is on the body deck, which the part doesn't have \(it has ground, /],
    ["a hand on a body the part doesn't have", driven({ ...cart, grips: { right: { kind: "bar", at: [0, 0, 900], out: [0, 0, 1], body: "tiller" } } }), /right hand is on the body tiller, which the part doesn't have \(it has ground, /],
    ["no bodies", driven(cart, { model: undefined, geometry: [{ kind: "box", center: [0, 0, 0], size: [1, 1, 1] }] } as unknown as Partial<PartTypeDefinition>), /bodies and joints/],
  ])("is refused with %s", (_why, def, message) => {
    expect(partTypeIssues(def).map((i) => i.message).join("\n")).toMatch(message);
  });

  it("isn't written where an older peer would drop it", () => {
    const empty: ModelState = { modelId: "drive", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    const save = (known: boolean) => withUpgradePolicy((feature) => known || feature !== PARTS_BEHAVIORS_FEATURE, () => executeCommand(empty, { type: "save_part_types", types: [{ typeId: "cart", definition: driven(cart) }] }));
    const refused = save(false);
    expect(refused.ok ? null : refused.error.message).toMatch(/doesn't store what a part does while people walk/);
    expect(save(true).ok).toBe(true);
  });

  it("gives each control its own keys", () => {
    const control = { name: "Leaves", param: "fold_q", perSecond: 1 };
    const keys = (controls: PartDrive["controls"]) => driveControls({ ...cart, controls }).map((c) => c.keys.join(""));
    expect(keys([control, control])).toEqual(["RF", "TG"]);
    expect(keys([control, { ...control, keys: ["F", "R"] }])).toEqual(["TG", "FR"]);
    // Saved before a walk took one of its keys: it gets a free pair.
    expect(keys([{ ...control, keys: ["Y", "H"] }])).toEqual(["RF"]);
    expect(keys([{ ...control, keys: ["N", "M"] }])).toEqual(["RF"]);
    expect(keys(Array.from({ length: MAX_DRIVE_CONTROLS }, () => control))).toHaveLength(MAX_DRIVE_CONTROLS);
  });
});

describe("where the driver is", () => {
  const seatAt = (how: PartDrive, fold_q: number) => {
    const bodies = partPoser(leaves)?.({ fold_q });
    if (!bodies) throw new Error("the leaves can't stand there");
    return driveSeat(how, bodies);
  };

  it("goes with the body the seat is on, and stays where it was drawn without one", () => {
    // The first leaf turns a quarter about the pivot at the part's origin, so its far end comes round to the side.
    const far = { ...cart, seat: { x: 1000, y: 0, z: 900 } };
    const on = { ...far, seatBody: "first" };
    expect(partTypeIssues(driven(on))).toEqual([]);
    expect(seatAt(on, 0)).toEqual(far.seat);
    const turned = seatAt(on, 1);
    expect(turned.x).toBeCloseTo(0);
    expect(Math.abs(turned.y)).toBeCloseTo(1000);
    expect(turned.z).toBeCloseTo(900);
    for (const still of [far, { ...far, seatBody: GROUND_BODY }]) expect(seatAt(still, 1)).toEqual(far.seat);
  });

  it("sees from a seated person's eyes, or a standing one's", () => {
    expect(driverEyeMm(cart)).toBe(DRIVER_EYE_MM);
    expect(driverEyeMm({ ...cart, standing: true })).toBe(DEFAULT_WALKER_BODY.eyeHeightMm);
    expect(driverEyeMm({ ...cart, onFoot: true })).toBe(DEFAULT_WALKER_BODY.eyeHeightMm);
    expect([cart, { ...cart, standing: true }, { ...cart, onFoot: true }].map(driverStands)).toEqual([false, true, true]);
  });
});

describe("driving", () => {
  it("reaches its top speed and no more, the same at any frame rate", () => {
    const smooth = drive({ throttle: 1, steer: 0 }, 5);
    expect(smooth.speedMmPerSec).toBe(4000);
    expect(smooth.yMm).toBeCloseTo(0);
    expect(smooth.xMm).toBeGreaterThan(15_500);
    expect(drive({ throttle: 1, steer: 0 }, 5, { fps: 20 }).xMm).toBeCloseTo(smooth.xMm, -3);
    // A page that froze doesn't throw it across the building.
    expect(stepDrive(cart, smooth, { throttle: 1, steer: 0 }, 30, anywhere).xMm - smooth.xMm).toBeLessThan(401);
  });

  it("rolls to a stop, brakes harder, and stops before it reverses at half speed", () => {
    const fast = drive({ throttle: 1, steer: 0 }, 4);
    const coasted = drive({ throttle: 0, steer: 0 }, 5, { from: fast });
    const braked = drive({ throttle: 1, steer: 0, brake: true }, 5, { from: fast });
    expect([coasted.speedMmPerSec, braked.speedMmPerSec]).toEqual([0, 0]);
    expect(coasted.xMm - fast.xMm).toBeGreaterThan(2 * (braked.xMm - fast.xMm));
    expect(drive({ throttle: -1, steer: 0 }, 0.3, { from: fast }).speedMmPerSec).toBeGreaterThan(0);
    expect(drive({ throttle: -1, steer: 0 }, 5, { from: fast }).speedMmPerSec).toBe(-2000);
    expect(drive({ throttle: -1, steer: 0 }, 5, { from: fast, how: { ...cart, reverses: false } }).speedMmPerSec).toBe(0);
  });

  it("turns left with the left key going forward, right going back, and only in place when it can", () => {
    const left = drive({ throttle: 1, steer: 1 }, 1.5);
    expect(left.headingDeg).toBeGreaterThan(45);
    expect(left.yMm).toBeGreaterThan(300);
    expect(drive({ throttle: -1, steer: 1 }, 1.5).headingDeg).toBeLessThan(-20);
    expect(drive({ throttle: 0, steer: 1 }, 1)).toEqual(DRIVE_START);
    expect(drive({ throttle: 0, steer: 1 }, 1, { how: { ...cart, turnsInPlace: true } })).toMatchObject({ xMm: 0, yMm: 0, headingDeg: expect.closeTo(90) as number });
  });

  it("cannot skip a 100 mm post at the fastest allowed speed", () => {
    const fast = { ...cart, topSpeedMmPerSec: 60_000 };
    const from = { ...DRIVE_START, speedMmPerSec: fast.topSpeedMmPerSec };
    const hit = stepDrive(fast, from, { throttle: 1, steer: 0 }, 0.1, ({ xMm }) => xMm < 90 || xMm > 190);
    expect(hit.xMm).toBe(0);
    expect(hit.speedMmPerSec).toBe(0);
    expect(stepDrive(fast, from, { throttle: 1, steer: 0 }, 0.1, anywhere).xMm).toBeCloseTo(2400);
    expect(stepDrive(fast, from, { throttle: 1, steer: 0 }, 1 / 60, anywhere).xMm).toBeCloseTo(1000);
  });

  it("stops at what is in the way, even at full speed on a slow page, and can turn away", () => {
    // A 100 mm post at 6 m, met by whatever stands at the pose.
    const wall = ({ xMm }: DrivePose) => xMm < 6000 || xMm > 6100;
    const hit = drive({ throttle: 1, steer: 0 }, 6, { fits: wall, fps: 10, how: { ...cart, topSpeedMmPerSec: 9000 } });
    expect(hit.xMm).toBeGreaterThan(5800);
    expect(hit.xMm).toBeLessThan(6000);
    expect(hit.speedMmPerSec).toBeLessThan(500);
    const away = drive({ throttle: 0, steer: 1 }, 1, { from: hit, fits: wall, how: { ...cart, turnsInPlace: true } });
    expect(away.headingDeg).toBeCloseTo(90);
    // Nothing fits any more (a shutter came down on it): it stays.
    const stuck = drive({ throttle: 1, steer: 1 }, 1, { from: hit, fits: () => false });
    expect([stuck.xMm, stuck.yMm]).toEqual([hit.xMm, hit.yMm]);
  });

  it("tests a bounded number of places in a step", () => {
    const fits = jest.fn(anywhere);
    stepDrive({ ...cart, topSpeedMmPerSec: 60_000, turnDegPerSec: 360 }, { ...DRIVE_START, speedMmPerSec: 60_000 }, { throttle: 1, steer: 1 }, 1, fits);
    expect(fits.mock.calls.length).toBeLessThanOrEqual(24);
  });

  it("works a control between its limits, and puts it on the part without touching the model", () => {
    const [control] = driveControls(cart);
    if (!control) throw new Error("the cart has a control");
    const limits = { min: 0, max: 1 };
    let value = 0;
    for (let i = 0; i < 60; i++) value = stepDriveControl(control, value, 1, 1 / 60, limits);
    expect(value).toBeCloseTo(0.5);
    for (let i = 0; i < 120; i++) value = stepDriveControl(control, value, 1, 1 / 60, limits);
    expect(value).toBe(1);
    expect(stepDriveControl(control, 0.01, -1, 0.1, limits)).toBe(0);
    const values = Object.freeze({ fold_q: 0 });
    const play = new PartPlay(() => ({ definition: driven(cart), values }), () => ["cart"]);
    play.use("cart", "position");
    play.put("cart", { fold_q: 0.4 });
    play.step(1);
    expect(play.valuesOf("cart").fold_q).toBe(0.4);
    expect(play.usedIds()).toEqual(["cart"]);
    expect(values).toEqual({ fold_q: 0 });
  });
});

describe("a part someone else drives", () => {
  it("goes a share of the way to where they have it, the short way round, and comes to rest there", () => {
    const from: DriveState = { xMm: 0, yMm: 0, headingDeg: 170, speedMmPerSec: 0 };
    const to = { xMm: 1000, yMm: -500, headingDeg: -170 };
    const half = easeDrive(from, to, 0.5);
    expect(half).toMatchObject({ xMm: 500, yMm: -250 });
    expect(Math.abs(half.headingDeg)).toBeCloseTo(180);
    let at = from;
    for (let i = 0; i < 100; i++) at = easeDrive(at, to, 0.25);
    expect(at).toEqual({ ...to, speedMmPerSec: 0 });
  });

  it("takes only its own controls, within their limits", () => {
    const def = driven(cart);
    const limit = def.instanceParams.find((p) => p.name === "fold_q")?.max;
    expect(readDriveControls(def, cart, { fold_q: 1e9, width: 5 })).toEqual({ fold_q: limit });
    expect(readDriveControls(def, cart, {})).toEqual({});
  });

  it("reads a pose and controls from outside only within bounds", () => {
    expect(drivePoseSchema.safeParse({ xMm: 1, yMm: 2, headingDeg: 3 }).success).toBe(true);
    for (const bad of [{ xMm: Infinity }, { yMm: 1e9 }, { headingDeg: 720 }, { xMm: "1" }]) expect(drivePoseSchema.safeParse({ xMm: 1, yMm: 2, headingDeg: 3, ...bad }).success).toBe(false);
    expect(driveControlValuesSchema.safeParse(Object.fromEntries(Array.from({ length: MAX_DRIVE_CONTROLS + 1 }, (_, i) => [`c${i}`, 1]))).success).toBe(false);
    expect(driveControlValuesSchema.safeParse({ "not a name": 1 }).success).toBe(false);
  });
});

describe("strokes that raise a control", () => {
  // One second for a stroke: 20 mm of the 100 it goes, at 20 mm a second.
  const jack: PartDrive = { ...cart, controls: [{ name: "Forks", param: "raise", perSecond: 20, stroke: { param: "pump", per: 20 } }] };
  const jackType: PartTypeDefinition = {
    ...driven(jack),
    instanceParams: [
      ...leaves.instanceParams,
      { name: "raise", label: "Forks", kind: "length", unit: "mm", min: 0, max: 100, default: 10 },
      { name: "pump", label: "Handle", kind: "angle", min: 0, max: 360, default: 0 },
    ],
  };
  const followers = driveFollowers(jackType, jack);
  if (!followers) throw new Error("the jack has a stroke");
  const still = { rolledMm: 0, steer: 0 };

  /** Hold a key for a while: where the handle goes, frame by frame. */
  function work(from: Record<string, number>, perSecond: number, seconds: number, fps = 60) {
    let values = from;
    const pump: number[] = [];
    for (let i = 0; i < Math.round(seconds * fps); i++) {
      const was = values;
      values = perSecond === 0 ? values : { ...values, raise: Math.min(100, Math.max(0, (values.raise ?? 10) + perSecond / fps)) };
      values = { ...values, ...stepDriveFollowers(jack, followers as NonNullable<typeof followers>, values, { ...still, seconds: 1 / fps }, was) };
      pump.push(values.pump ?? 0);
    }
    return { values, pump };
  }

  it("goes round while it is raised, as often at any frame rate, whatever the control started at", () => {
    for (const fps of [20, 60]) {
      const { values, pump } = work({}, 20, 2.5, fps);
      expect(values.pump).toBeCloseTo(180, 0);
      expect(pump.filter((at, i) => at < (pump[i - 1] ?? 0))).toHaveLength(2);
      expect(Math.max(...pump)).toBeLessThan(360);
    }
  });

  it("finishes the stroke it is in and rests, without jumping", () => {
    const { values } = work({}, 20, 0.5);
    const { pump, values: after } = work(values, 0, 1);
    const moves = pump.map((at, i) => at - (pump[i - 1] ?? values.pump ?? 0)).filter((by) => by !== 0);
    expect(after.pump).toBe(0);
    // Forward the whole way: only the last move wraps, to the start, which looks the same as the end.
    expect(moves.slice(0, -1).every((by) => by > 0 && by < 7)).toBe(true);
    expect(Math.max(...pump)).toBeGreaterThan(350);
    expect(stepDriveFollowers(jack, followers, after, { ...still, seconds: 1 / 60 })).toBeNull();
  });

  it("stays still while it is lowered, at a stop, and as it eases into place for someone watching", () => {
    expect(work({ raise: 80 }, -20, 2).pump.every((at) => at === 0)).toBe(true);
    expect(work({ raise: 100 }, 20, 2).pump.every((at) => at === 0)).toBe(true);
    expect(work({ raise: 80 }, 2, 2).pump.every((at) => at === 0)).toBe(true);
    // Lowered halfway through a stroke, the handle still comes to rest.
    expect(work(work({}, 20, 0.5).values, -20, 1).values.pump).toBe(0);
  });

  it("goes the same for a guest, who gets only what the part needs to move", () => {
    const { definition } = playPartType({ ...jackType, behaviors: [{ kind: "drive", ...jack, onFoot: true, seat: { x: 0, y: 0, z: 0 }, owner: "someone" }] }, new Set());
    const drive = driveOf(definition);
    if (!drive) throw new Error("a guest can drive it");
    expect(drive).toMatchObject({ onFoot: true, controls: jack.controls });
    expect(drive).not.toHaveProperty("owner");
    expect(driveFollowers(definition, drive)).toEqual(followers);
  });

  it("is at rest where what it runs into is measured", () => {
    expect(driveAtRest(followers)).toEqual({ pump: 0 });
  });
});

describe("what a drive sets as it goes", () => {
  // Reading an unused pair of the leaves' own parameters is enough: the values are only numbers here.
  const rolling: PartDrive = { ...cart, rolled: "rolled", steered: "steer" };
  const cartType: PartTypeDefinition = {
    ...driven(rolling),
    instanceParams: [
      ...leaves.instanceParams,
      { name: "rolled", label: "Rolled", kind: "length", unit: "mm", min: 0, max: 1000, default: 0 },
      { name: "steer", label: "Steered", kind: "angle", min: -30, max: 40, default: 0 },
    ],
  };
  const followers = driveFollowers(cartType, rolling);
  if (!followers) throw new Error("the cart sets two parameters");
  const at = (xMm: number, yMm = 0, headingDeg = 0): DrivePose => ({ xMm, yMm, headingDeg });
  const { min: right, max: left } = followers.steered ?? { min: 0, max: 0 };

  /** Drive for a while, as the driver sees it and as someone does who only hears where the cart is. */
  function ride(input: DriveInput, seconds: number, from: DriveState = DRIVE_START, start: Record<string, number> = {}) {
    let state = from;
    let mine: Record<string, number> = { rolled: 0, steer: 0, ...start };
    let theirs = mine;
    for (let i = 0; i < Math.round(seconds * 60); i++) {
      const { state: next, travel } = travelDrive(rolling, state, input, 1 / 60, anywhere);
      mine = { ...mine, ...stepDriveFollowers(rolling, followers as NonNullable<typeof followers>, mine, { ...travel, steer: input.steer }) };
      theirs = { ...theirs, ...stepDriveFollowers(rolling, followers as NonNullable<typeof followers>, theirs, { from: state, to: next, seconds: 1 / 60 }) };
      state = next;
    }
    return { state, mine, theirs };
  }

  it("rolls by the ground covered, forward and back, and never past its limits", () => {
    const roll = (now: number, from: DrivePose, to: DrivePose) => stepDriveFollowers(rolling, followers, { rolled: now }, { from, to, seconds: 0.1 })?.rolled;
    expect(roll(0, at(0), at(250))).toBe(250);
    expect(roll(100, at(0), at(-250))).toBe(850);
    expect(roll(900, at(0), at(5250))).toBeCloseTo(150);
    // Along its heading, whichever way that is, and across a half turn.
    expect(roll(0, at(0, 0, 90), at(0, 80, 90))).toBeCloseTo(80);
    expect(roll(0, at(0, 0, 179), at(-80, 0, -179))).toBeCloseTo(80);
    // Pushed sideways, or stopped at a wall however hard the throttle is held.
    expect(roll(0, at(0), at(0, 80))).toBeUndefined();
    const stuck = stepDrive(rolling, { ...DRIVE_START, speedMmPerSec: 3000 }, { throttle: 1, steer: 0 }, 0.1, () => false);
    expect(roll(0, DRIVE_START, stuck)).toBeUndefined();
    const long = ride({ throttle: 1, steer: 0 }, 30);
    expect(long.state.xMm).toBeGreaterThan(100_000);
    expect(long.mine.rolled).toBeGreaterThanOrEqual(0);
    expect(long.mine.rolled).toBeLessThan(1000);
    expect(long.mine.rolled).toBeCloseTo(long.state.xMm % 1000, 3);
  });

  it("steers to its limit and straightens when the driver lets go or gets off", () => {
    const turning = ride({ throttle: 1, steer: 1 }, 1);
    expect(turning.mine.steer).toBe(left);
    expect(ride({ throttle: 1, steer: -1 }, 1).mine.steer).toBe(right);
    expect(ride({ throttle: 1, steer: 0 }, 1, turning.state, turning.mine).mine.steer).toBe(0);
    // Turned while it stands, which only the driver can see.
    expect(ride({ throttle: 0, steer: 1 }, 1)).toMatchObject({ mine: { steer: left, rolled: 0 }, theirs: { steer: 0, rolled: 0 } });
    // Off it, with nothing moving: straight in a moment, and then nothing more to draw.
    const still = { rolledMm: 0, seconds: 0.5, steer: 0 };
    expect(stepDriveFollowers(rolling, followers, turning.mine, still)).toEqual({ steer: 0 });
    expect(stepDriveFollowers(rolling, followers, { ...turning.mine, steer: 0 }, still)).toBeNull();
  });

  it.each([["forward to the left", 1, 1], ["forward to the right", 1, -1], ["back to the left", -1, 1], ["back to the right", -1, -1]])("shows whoever watches the same, going %s", (_way, throttle, steer) => {
    const { mine, theirs } = ride({ throttle, steer }, 2);
    // Within half a millimetre after two seconds: theirs is worked out from where the cart was.
    expect(theirs.rolled).toBeCloseTo(mine.rolled ?? NaN, 0);
    expect(theirs.steer).toBeCloseTo(mine.steer ?? NaN, 6);
    expect(Math.sign(theirs.steer ?? 0)).toBe(steer);
  });

  it.each([["coarse", 0.1], ["fine", 1 / 60], ["very slow", 0.5]])("rolls by exactly the ground covered in %s frames, turning as hard as a drive can", (_how, frame) => {
    // At its top speed, on a tight circle: straight lines between frames would lose 65 mm in every 4 m.
    const spinning: PartDrive = { ...rolling, turnDegPerSec: 360 };
    let state: DriveState = { ...DRIVE_START, speedMmPerSec: 4000 };
    let [covered, seen, time] = [0, 0, 0];
    for (let i = 0; i < 12; i++) {
      const { state: next, travel } = travelDrive(spinning, state, { throttle: 1, steer: 1 }, frame, anywhere);
      covered += travel.rolledMm;
      time += travel.seconds;
      seen += rolledMm(state, next);
      state = next;
    }
    // A frame moves it for a tenth of a second at most.
    expect(time).toBeCloseTo(12 * Math.min(frame, 0.1));
    expect(covered).toBeCloseTo(4000 * time);
    // Someone watching has only the two ends of each frame: near enough.
    expect(Math.abs(seen / covered - 1)).toBeLessThan(0.002);
  });

  it("rolls only as far as it got when something stops it part of the way", () => {
    const from: DriveState = { ...DRIVE_START, speedMmPerSec: 4000 };
    const blocked = travelDrive(rolling, from, { throttle: 1, steer: 0 }, 0.1, ({ xMm }) => xMm <= 250);
    expect(blocked.state).toMatchObject({ xMm: 200, speedMmPerSec: 0 });
    expect(blocked.travel.rolledMm).toBe(200);
    // Turning on into a wall, the wheels still turn by what it covered.
    const turning = travelDrive(rolling, from, { throttle: 1, steer: 1 }, 0.1, ({ xMm }) => xMm <= 250);
    expect(turning.travel.rolledMm).toBeCloseTo(200);
    expect(stepDriveFollowers(rolling, followers, { rolled: 0 }, { ...turning.travel, steer: 1 })?.rolled).toBeCloseTo(200);
  });

  it("sets nothing for a drive that names neither, and reads tracks turning on the spot", () => {
    expect(driveFollowers(cartType, cart)).toBeNull();
    const tracked = { ...rolling, turnsInPlace: true };
    expect(steeredBy(tracked, at(0), at(0, 0, 9), 0.1)).toBe(1);
    expect(steeredBy(rolling, at(0), at(0, 0, 9), 0.1)).toBe(0);
    expect(steeredBy(tracked, at(0), at(-100, 0, -9), 0.1)).toBe(1);
  });

  it.each([
    ["a parameter it doesn't have", { rolled: "wheels" }, /how far it has rolled with wheels, which isn't a length/],
    ["an angle rolled", { rolled: "steer" }, /which isn't a length/],
    ["a length steered", { steered: "rolled" }, /which isn't an angle/],
    ["one that works itself out", { steered: "fold_deg" }, /which isn't an angle that a placed part can set/],
    ["one of its own controls", { rolled: "rolled", controls: [{ name: "Reach", param: "rolled", perSecond: 1 }] }, /one of its controls already moves/],
    ["steering that can't go straight", { steered: "bent" }, /can't be 0, straight ahead/],
    ["no end to go round at", { rolled: "endless" }, /to go round between/],
  ])("is refused with %s", (_why, how, message) => {
    const odd = { ...cartType, instanceParams: [...cartType.instanceParams, { name: "bent", label: "Bent", kind: "angle", min: 5, max: 40, default: 5 }, { name: "endless", label: "Endless", kind: "length", unit: "mm", min: 0, default: 0 }] } as PartTypeDefinition;
    const issues = (more: object) => partTypeIssues({ ...odd, behaviors: [{ kind: "drive", ...cart, ...more }] }).map((i) => i.message);
    expect(issues({ rolled: "rolled", steered: "steer" })).toEqual([]);
    expect(issues(how).join("\n")).toMatch(message);
  });
});
