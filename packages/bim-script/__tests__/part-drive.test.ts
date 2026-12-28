/** @jest-environment node */
import { driveFollowers, driveOf, driveSeat, PARTS_BEHAVIORS_FEATURE, PARTS_INTERACTIONS_FEATURE, partPoser, partTypeIssues, partTypeProtocolFeatures, stepDriveFollowers } from "@permitzip/bim-kernel";
import { PartBuildError, parts } from "../src/kit-parts";
import { searchReference, units } from "../src";

const { mm } = units;

function lift() {
  const b = parts.part("Lift table", { type: "1500 raised", category: "generic" });
  b.instanceParam("raise", { label: "Height raised", kind: "length", min: 0, max: 1500, default: 0 });
  b.box({ length: mm(800), width: mm(1600), height: mm(500) }, { base: mm(130), id: "base" });
  b.box({ length: mm(800), width: mm(1600), height: mm(80) }, { base: mm(650), id: "deck" });
  return b.mechanism({
    bodies: [{ id: "deck", name: "Deck", features: ["deck"] }],
    joints: [{ kind: "prismatic", id: "lift", name: "Lift", parent: "ground", child: "deck", axis: { at: { x: 0, y: 0, z: 0 }, along: "z" }, value: { param: "raise" } }],
    closures: [],
  });
}

const how = { name: "Lift table", seat: { y: units.ft(-2), z: mm(900) }, topSpeed: units.ft(5), acceleration: mm(1200), turnDegPerSec: 60 };

/** The lift table again, raised by a lever that turns a whole round for each stroke. */
function pumped(more: object = {}, lever: object = {}) {
  const b = parts.part("Lift table", { type: "1500 raised", category: "generic" });
  b.instanceParam("raise", { label: "Height raised", kind: "length", min: 0, max: 1500, default: 0 });
  b.instanceParam("pump", { label: "Lever", kind: "angle", min: 0, max: 360, default: 0, ...lever });
  b.box({ length: mm(800), width: mm(1600), height: mm(500) }, { base: mm(130), id: "base" });
  b.box({ length: mm(800), width: mm(1600), height: mm(80) }, { base: mm(650), id: "deck" });
  b.box({ length: mm(40), width: mm(40), height: mm(900) }, { y: mm(1000), base: mm(130), id: "lever" });
  b.mechanism({
    bodies: [{ id: "deck", name: "Deck", features: ["deck"] }, { id: "lever", name: "Lever", features: ["lever"] }],
    joints: [
      { kind: "prismatic", id: "lift", name: "Lift", parent: "ground", child: "deck", axis: { at: { x: 0, y: 0, z: 0 }, along: "z" }, value: { param: "raise" } },
      { kind: "revolute", id: "hinge", name: "Hinge", parent: "ground", child: "lever", axis: { at: { x: 0, y: 1000, z: 130 }, along: "x" }, value: { formula: "15 * (1 - cos(pump))" } },
    ],
    closures: [],
  });
  return b.drive({
    name: "Lift table", seat: { y: units.ft(5), z: mm(0) }, onFoot: true, topSpeed: units.ft(4), acceleration: mm(1200), turnDegPerSec: 60,
    controls: [{ name: "Deck", param: "raise", perSecond: mm(100), stroke: { param: "pump", per: mm(50) } }], ...more,
  });
}

describe("PartBuilder.drive", () => {
  it.each(["stationary controls", "gantry crane"])("finds the drive API and Showcase example for '%s'", (query) => {
    const hits = searchReference(query, 3).map((hit) => hit.name);
    expect(hits).toEqual(expect.arrayContaining(["PartBuilder.drive", "work-big-machines"]));
  });

  it("gives a lift table stationary controls without changing the mobile drive contract", () => {
    const def = lift().drive({
      ...how, topSpeed: mm(0), acceleration: mm(0), turnDegPerSec: 0,
      controls: [{ name: "Deck", param: "raise", perSecond: mm(300) }],
    }).build();
    expect(def.behaviors?.[0]?.kind).toBe("stationary_drive");
    expect(partTypeIssues(def)).toEqual([]);
    expect(driveOf(def)).toMatchObject({ topSpeedMmPerSec: 0, controls: [{ param: "raise", perSecond: 300 }] });
  });

  it("says what to set when a lift table's speeds are left out, null or only partly 0", () => {
    const controls = [{ name: "Deck", param: "raise", perSecond: mm(300) }];
    const none = { topSpeed: mm(0), acceleration: mm(0), turnDegPerSec: 0 };
    const tell = (speeds: object) => () => lift().drive({ ...how, ...none, controls, ...speeds }).build();
    for (const value of [undefined, null]) {
      expect(tell({ topSpeed: value, acceleration: value, turnDegPerSec: value })).toThrow("Lift table doesn't say its topSpeed, acceleration, turnDegPerSec. Set all three speeds: above 0 for a part that drives, or 0 for stationary controls on a fixed base.");
      expect(tell({ turnDegPerSec: value })).toThrow(/doesn't say its turnDegPerSec\. Set all three speeds/);
    }
    expect(tell({ acceleration: mm(1200) })).toThrow(/On a fixed base, set the top speed, acceleration and turning speed to 0/);
  });

  it("stores someone who walks with it and the strokes that raise it", () => {
    const def = pumped().build();
    expect(partTypeIssues(def)).toEqual([]);
    expect(driveOf(def)).toMatchObject({ onFoot: true, seat: { y: 1524, z: 0 }, controls: [{ param: "raise", stroke: { param: "pump", per: 50 } }] });
    const drive = driveOf(def);
    // Two strokes a second at this speed, from the lever's rest.
    expect(drive && driveFollowers(def, drive)).toEqual({ strokes: [{ param: "pump", min: 0, max: 360, start: 0, raises: "raise", raisesFrom: 0, roundsPerSecond: 2, raisesPerSecond: 100 }] });
    const control = (stroke: object) => ({ controls: [{ name: "Deck", param: "raise", perSecond: mm(100), stroke }] });
    expect(() => pumped(control({ param: "pump", per: mm(0) })).build()).toThrow(/how far one stroke raises it/);
    expect(() => pumped(control({ param: "pump", per: mm(1600) })).build()).toThrow(/raises Deck by 1600 mm, further than it goes \(0 to 1500 mm\)/);
    expect(() => pumped(control({ param: "raise", per: mm(50) })).build()).toThrow(/the drive already moves/);
    expect(() => pumped(control({ param: "handle", per: mm(50) })).build()).toThrow(/isn't a number, length or angle/);
    expect(() => pumped({}, { default: 90 }).build()).toThrow(/make its default 0/);
    expect(() => pumped({ standing: false }).build()).toThrow(/leave standing out/);
    expect(() => pumped({ seat: { y: units.ft(5), z: mm(200) } }).build()).toThrow(/height of the seat 0/);
    expect(() => pumped({ seat: { y: units.ft(5), z: mm(0), body: "deck" } }).build()).toThrow(/no body of it can carry them/);
  });

  it("stores a part to drive in millimetres, whatever units the script used", () => {
    const def = lift().drive({ ...how, turnsInPlace: true, controls: [{ name: "Deck", param: "raise", perSecond: units.ft(1), keys: ["U", "J"] }] }).build();
    expect(def.behaviors).toEqual([{
      kind: "drive", name: "Lift table", seat: { x: 0, y: -609.6, z: 900 }, topSpeedMmPerSec: 1524, accelerationMmPerSec2: 1200, turnDegPerSec: 60, turnsInPlace: true,
      controls: [{ name: "Deck", param: "raise", perSecond: 304.8, keys: ["U", "J"] }],
    }]);
    expect(partTypeIssues(def)).toEqual([]);
    expect(partTypeProtocolFeatures(def)).toContain(PARTS_BEHAVIORS_FEATURE);
    expect(partTypeProtocolFeatures(def)).not.toContain(PARTS_INTERACTIONS_FEATURE);
    expect(lift().build()).not.toHaveProperty("behaviors");
  });

  it("puts the driver's hands on what they hold", () => {
    const side = (x: number) => ({ kind: "bar", at: [mm(x), mm(170), units.ft(4)], out: [0, 0, 1], along: [0, 1, 0], thickness: mm(28) }) as const;
    const def = lift().drive({ ...how, grips: { left: side(-150), right: side(150) } }).build();
    const stored = (x: number) => ({ kind: "bar", at: [x, 170, 1219.2], out: [0, 0, 1], along: [0, 1, 0], thicknessMm: 28 });
    expect(def.behaviors?.[0]).toMatchObject({ grips: { left: stored(-150), right: stored(150) } });
    expect(partTypeIssues(def)).toEqual([]);
    expect(lift().drive({ ...how, grips: { left: { ...side(0), body: "deck" } } }).build().behaviors?.[0]).toMatchObject({ grips: { left: { ...stored(0), body: "deck" } } });
    expect(() => lift().drive({ ...how, grips: { left: { ...side(0), body: "tiller" } } }).build()).toThrow(/left hand is on the body tiller/);
    expect(() => lift().drive({ ...how, grips: { left: { ...side(0), at: [{ param: "raise" }, mm(0), mm(0)] } } })).toThrow(PartBuildError);
  });

  it("refuses a speed set by a parameter, and a control the part doesn't have", () => {
    expect(() => lift().drive({ ...how, topSpeed: { param: "raise" } })).toThrow(PartBuildError);
    expect(() => lift().drive({ ...how, controls: [{ name: "Boom", param: "boom", perSecond: 1 }] }).build()).toThrow(/Boom moves boom/);
  });

  it("takes a standing driver up with the body they are on", () => {
    const def = lift().drive({ ...how, seat: { y: mm(-500), z: mm(730), body: "deck" }, standing: true, controls: [{ name: "Deck", param: "raise", perSecond: mm(300) }] }).build();
    const drive = driveOf(def);
    expect(drive).toMatchObject({ seat: { x: 0, y: -500, z: 730 }, seatBody: "deck", standing: true });
    expect(partTypeIssues(def)).toEqual([]);
    const up = partPoser(def)?.({ raise: 1500 });
    expect(drive && up ? driveSeat(drive, up) : null).toEqual({ x: 0, y: -500, z: 2230 });
    expect(() => lift().drive({ ...how, seat: { z: mm(730), body: "cab" } }).build()).toThrow(/seat is on the body cab/);
  });

  it("turns and steers wheels by the drive itself", () => {
    const around = 2 * Math.PI * 150;
    const cart = () => {
      const b = lift();
      b.instanceParam("rolled", { label: "Rolled", kind: "length", min: 0, max: around, default: 0 });
      b.instanceParam("steer", { label: "Steered", kind: "angle", min: -35, max: 35, default: 0 });
      b.cylinder({ diameter: mm(300), length: mm(80), axis: "x" }, { y: mm(600), base: mm(0), id: "wheel" });
      return b.mechanism({
        bodies: [{ id: "wheel", name: "Wheel", features: ["wheel"] }],
        joints: [{ kind: "revolute", id: "roll", name: "Axle", parent: "ground", child: "wheel", axis: { at: { x: 0, y: 600, z: 150 }, along: "x" }, value: { formula: "-rolled / 150 * 57.29578" } }],
        closures: [],
      });
    };
    const def = cart().drive({ ...how, rolled: "rolled", steered: "steer" }).build();
    const drive = driveOf(def);
    const followers = drive && driveFollowers(def, drive);
    expect(followers).toEqual({ rolled: { param: "rolled", min: 0, max: around, start: 0 }, steered: { param: "steer", min: -35, max: 35, start: 0 } });
    // A quarter of the way round brings the front of the wheel to the bottom.
    const move = { rolledMm: around / 4, seconds: 1, steer: 0 };
    const values = drive && followers ? stepDriveFollowers(drive, followers, {}, move) : null;
    const bodies = partPoser(def)?.(values ?? {});
    const front = drive && bodies ? driveSeat({ ...drive, seat: { x: 0, y: 750, z: 150 }, seatBody: "wheel" }, bodies) : null;
    expect(front?.z).toBeCloseTo(0, 3);
    expect(() => cart().drive({ ...how, rolled: "steer" }).build()).toThrow(/which isn't a length/);
  });

  it("keeps what an add-on's behaviour says beside its own, one of each kind", () => {
    const def = lift().drive(how).behavior({ kind: "acme.radio", station: "A" }).behavior({ kind: "acme.radio", station: "B" }).drive({ ...how, name: "Table" }).build();
    expect(def.behaviors).toEqual([expect.objectContaining({ kind: "drive", name: "Table" }), { kind: "acme.radio", station: "B" }]);
    expect(partTypeIssues(def)).toEqual([]);
  });
});
