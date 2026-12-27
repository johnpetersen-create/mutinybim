/**
 * @jest-environment node
 *
 * An arm's rams, cuts and stresses. The expected numbers are sums written out
 * here, a second method that never looks at a pin or a lever, and a table made
 * by a separate script. None is copied from what this code prints.
 */
import { partPoser, partTypeDefinitionSchema, partTypeIssues, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { PackSet, installedFirstPartyPacks, runPackCalc, withPackSet } from "@permitzip/bim-pack";
import { to } from "@permitzip/bim-units";
import { ARM_STRESS_CAVEAT, armBodies, armOf, solveArm, type ArmAnswer, type ArmCut, type ArmSide, type ArmSpec } from "../src";
import { DIGGER_ARM, diggerSkeleton } from "./fixtures/digger-arm";

type Pose = readonly [boom: number, stick: number, bucket: number];
type Solved = Exclude<ReturnType<typeof solveArm>, { noAnswer: string }>;
const solved = (answer: ReturnType<typeof solveArm>): ArmAnswer => {
  if ("noAnswer" in answer) throw new Error(answer.noAnswer);
  return answer;
};
const why = (answer: ReturnType<typeof solveArm>) => ("noAnswer" in answer ? answer.noAnswer : "it has an answer");
const digger = (pose: Pose, arm: ArmSpec = DIGGER_ARM) => solved(solveArm(arm, armBodies(arm, pose)));
const at = <T>(list: readonly T[], i: number): T => {
  const own = list[i];
  if (own === undefined) throw new Error(`nothing at ${i}`);
  return own;
};
const missing = (what: string): never => { throw new Error(what); };
const kN = ({ n, v, m }: ArmCut) => [to(n, "kN"), to(v, "kN"), to(m, "kN.m")];
const close = (values: readonly number[], places: number) => values.map((v) => expect.closeTo(v, places));
const pushes = (answer: Solved) => answer.rams.map(({ push }) => to(push, "kN"));
const peaks = (answer: Solved) => answer.links.map(({ peak }) => to(peak, "MPa"));

const G = 9.80665;

describe("one link, worked by hand", () => {
  // 10 kN hangs 4 m out. The ram stands upright at 2 m. The link weighs nothing.
  const jib = (ram: ArmSpec["links"][number]["ram"]): ArmSpec => ({
    house: "mast", yieldMpa: 355, yieldSource: "a test", fullColorMpa: 90,
    links: [{ name: "Jib", bodies: ["jib"], pin: [0, 0], path: [[0, 0], [4000, 0]], ram, box: { widthMm: 450, depthMm: 650, webMm: 10, flangeMm: 14 }, massKg: 0, centre: [0, 0] }],
    load: { body: "load", at: [4000, 0], massKg: 10_000 / G },
  });
  const upright = (y: number) => jib({ name: "Ram", base: [y, -1500], eye: [y, 0] });

  it("pushes 20 kN and bends to 3.880 MPa", () => {
    const answer = digger([0, 0, 0], upright(2000));
    // Moments about the pin: 10 kN x 4 m / 2 m.
    expect(pushes(answer)).toEqual(close([20], 9));
    // At the ram: 10 kN x 2 m = 20 kN·m, bending the tip down. I = (450 x 650³ - 430 x 622³) / 12 = 1.675438e9 mm⁴.
    const link = at(answer.links, 0);
    expect(kN(link.cut(2000, "tip"))).toEqual(close([0, -10, -20], 9));
    // Toward the foot the ram's push counts too: 20 - 10 = 10 kN up.
    expect(kN(link.cut(2000, "foot"))).toEqual(close([0, 10, -20], 9));
    const inertia = (450 * 650 ** 3 - 430 * 622 ** 3) / 12;
    expect(inertia).toBeCloseTo(1.675437947e9, 0);
    expect(to(link.peak, "MPa")).toBeCloseTo((20e6 * 325) / inertia, 9);
    expect(to(link.peak, "MPa").toFixed(3)).toBe("3.880");
    expect(link.peakAtMm).toBe(2000);
    // The middle has shear only: Q = 450 x 14 x 318 + 2 x 10 x 311² / 2 = 2,970,610 mm³.
    expect(to(link.stress(2000, 0), "MPa")).toBeCloseTo((Math.sqrt(3) * 10_000 * 2_970_610) / (2 * 10 * inertia), 9);
    // At an end, each default reads the side that has steel.
    expect(kN(link.cut(4000))).toEqual(close([0, -10, 0], 9));
    expect(kN(link.cut(0))).toEqual(close([0, 10, 0], 9));
  });

  it("pulls when the ram is above the pin's far side", () => {
    // Its eye is 1 m behind the pin, so holding the load down takes 10 x 4 / 1 = 40 kN, pulling its eye down to its base.
    const answer = solved(solveArm(jib({ name: "Ram", base: [-1000, -1500], eye: [-1000, 0], count: 2, boreMm: 100, rodMm: 60 }), armBodies(upright(0), [0])));
    expect(pushes(answer)).toEqual(close([-40], 9));
    // A pull works on the bore less the rod: 2 x π/4 x (100² - 60²) = 10,053.1 mm².
    expect(to(at(answer.rams, 0).oil ?? missing("no oil"), "MPa")).toBeCloseTo(40_000 / ((Math.PI / 2) * (100 ** 2 - 60 ** 2)), 9);
  });

  it("gives no answer when the ram's line passes too close to its pin", () => {
    expect(why(solveArm(upright(49), armBodies(upright(49), [0])))).toBe("Ram can't hold the arm here: the ram's line passes too close to Jib's pin");
    expect(pushes(digger([0, 0, 0], upright(51)))).toEqual(close([(10 * 4000) / 51], 9));
    // Both eyes in one place is no ram at all.
    const none = jib({ name: "Ram", base: [2000, 0], eye: [2000, 0] });
    expect(why(solveArm(none, armBodies(none, [0])))).toMatch(/^Ram can't hold the arm here/);
  });
});

describe("the made-up digger at 0/-90/-90, worked by hand", () => {
  // The stick hangs straight down from B (6500, 1700) and the bucket is turned back under it.
  const load = 4003.5 * G;
  const bucket = 900 * G;
  const boomArea = 2 * 450 * 14 + 2 * 10 * 622;
  const stickArea = 2 * 350 * 12 + 2 * 10 * 476;
  const boom = boomArea * 6500 * 7850e-9 * G;
  const stick = stickArea * 3600 * 7850e-9 * G;
  const answer = digger([0, -90, -90]);

  it("finds each ram from the moments about its pin", () => {
    // Metres from each pin, by drawing it: hook at y 5950, bucket's middle at 6000, stick at 6500, boom's middle at 3500.
    const aboutG = load * 0.55 + bucket * 0.5;
    const aboutA = load * 5.45 + bucket * 5.5 + stick * 6 + boom * 3;
    expect(aboutA / 1000).toBeCloseTo(329.9015, 3);
    // Each lever is |base x eye| / length, from the pin, in the axes of the piece the base is on.
    const bucketLever = (400 * 130 + 350 * 2700) / Math.hypot(2700, 130);
    const stickLever = (400 * 900 + 1000 * 3700) / Math.hypot(3700, 900);
    const liftLever = (500 * 1180 + 550 * 2125) / Math.hypot(2125, 1180);
    const expected = [aboutA / liftLever, aboutG / stickLever, aboutG / bucketLever];
    expect(expected.map((v) => Number(v.toFixed(2)))).toEqual([455.93, 24.39, 70.51]);
    expect(pushes(answer)).toEqual(close(expected, 6));
    // Two 120 mm bores hold the boom: 22,619.5 mm².
    expect(to(at(answer.rams, 0).oil ?? missing("no oil"), "MPa")).toBeCloseTo((aboutA / liftLever) * 1000 / (Math.PI * 2 * 60 ** 2), 6);
  });

  it("finds the boom's peak just past the lift rams' eye", () => {
    // The eye (2625, 630) from A, square onto the run that climbs 5 in 12: (2625 x 12 + 630 x 5) / 13.
    const along = (2625 * 12 + 630 * 5) / 13;
    const y = (along * 12) / 13;
    const rest = (boom * (3250 - along)) / 6500;
    const beyond = load + bucket + stick + boom / 2 + rest;
    const moment = load * (5450 - y) + bucket * (5500 - y) + stick * (6000 - y) + (boom / 2) * (4500 - y) + (rest * (3000 - y)) / 2;
    const link = at(answer.links, 0);
    expect(link.enters).toContainEqual({ name: "Lift rams", atMm: expect.closeTo(along, 6) });
    expect([link.peakAtMm, link.peakSide, link.peakDepthMm]).toEqual([expect.closeTo(along, 6), "tip", -325]);
    expect(kN(link.cut(along, "tip"))).toEqual(close([(-beyond * 5) / 13 / 1000, (-beyond * 12) / 13 / 1000, -moment / 1e6], 6));
    // Squeezed along and bent down: the lower face takes both.
    const inertia = (450 * 650 ** 3 - 430 * 622 ** 3) / 12;
    const peak = (beyond * 5) / 13 / boomArea + (moment * 325) / inertia;
    expect(peak.toFixed(2)).toBe("34.85");
    expect(to(link.peak, "MPa")).toBeCloseTo(peak, 6);
  });

  it("finds the stick's peak just below the boom's end", () => {
    // It hangs, so it is stretched by what is below and bent by the bucket's moment.
    const pull = load + bucket + (stick * 3000) / 3600;
    const inertia = (350 * 500 ** 3 - 330 * 476 ** 3) / 12;
    const peak = pull / stickArea + ((load * 550 + bucket * 500) * 250) / inertia;
    expect(peak.toFixed(3)).toBe("12.476");
    const link = at(answer.links, 1);
    expect([to(link.peak, "MPa"), link.peakAtMm, link.peakSide]).toEqual([expect.closeTo(peak, 6), 600, "tip"]);
  });
});

/** Each row from the separate script: ram forces, kN; oil, MPa; then each box's peak, MPa, where, which side, and N, V, M there. */
const TABLE: readonly { pose: Pose; push: readonly number[]; oil: readonly number[]; boom: readonly [number, number, ArmSide, number, number, number]; stick: readonly [number, number, ArmSide, number, number, number] }[] = [
  { pose: [0, -90, -90], push: [455.93, 24.39, 70.51], oil: [20.16, 1.58, 6.23], boom: [34.849, 2665.4, "tip", -23.25, -55.8, -174.86], stick: [12.476, 600, "tip", 52.23, 0, 26.01] },
  { pose: [45, -110, -60], push: [487.85, -70.43, -8.73], oil: [21.57, 8.48, 1.55], boom: [50.735, 2665.4, "tip", -55.89, -23.01, -250.04], stick: [27.632, 600, "tip", 47.33, -22.07, -67.97] },
  { pose: [30, -40, -60], push: [678.2, -243.7, -61.88], oil: [29.98, 29.34, 10.98], boom: [75.885, 2665.4, "tip", -48.03, -36.7, -381.31], stick: [78.564, 600, "foot", 227.08, 88.9, -179.21] },
  { pose: [45, -135, -90], push: [342, 35.96, 70.51], oil: [15.12, 2.34, 6.23], boom: [32.676, 3223.1, "tip", -28.01, -46.48, -162.69], stick: [12.476, 600, "tip", 52.23, 0, 26.01] },
  { pose: [40, -40, -42], push: [675.66, -252.33, -66.06], oil: [29.87, 30.38, 11.72], boom: [75.017, 2665.4, "tip", -53.67, -27.8, -375.68], stick: [81.353, 600, "foot", 235.27, 92.03, -185.56] },
  { pose: [-10, -40, -20], push: [707.38, -173.74, -62.44], oil: [31.27, 20.92, 11.08], boom: [61.738, 2665.4, "tip", -13.21, -58.98, -315.55], stick: [55.974, 600, "foot", 161.36, 63.33, -127.75] },
];

describe("the made-up digger against a separate script", () => {
  it.each(TABLE)("$pose", ({ pose, push, oil, ...boxes }) => {
    const answer = digger(pose);
    expect(pushes(answer).map((v) => Number(v.toFixed(2)))).toEqual(push);
    expect(answer.rams.map((ram) => Number(to(ram.oil ?? missing("no oil"), "MPa").toFixed(2)))).toEqual(oil);
    for (const [i, [peak, along, side, n, v, m]] of [boxes.boom, boxes.stick].entries()) {
      const link = at(answer.links, i);
      expect([Number(to(link.peak, "MPa").toFixed(3)), Number(link.peakAtMm.toFixed(1)), link.peakSide]).toEqual([peak, along, side]);
      expect(kN(link.cut(link.peakAtMm, link.peakSide)).map((x) => Number(x.toFixed(2)) + 0)).toEqual([n, v, m]);
      // The stress read at the peak's own place is the peak.
      expect(to(link.stress(link.peakAtMm, link.peakDepthMm, link.peakSide), "MPa")).toBeCloseTo(peak, 3);
    }
  });

  it("jumps where a ram enters", () => {
    const [boom, stick] = digger([30, -40, -60]).links;
    const jump = (link: typeof boom, name: string) => {
      const where = link?.enters.find((e) => e.name === name);
      if (!link || !where) throw new Error(`${name} doesn't enter`);
      return (["foot", "tip"] as const).map((side) => kN(link.cut(where.atMm, side)).map((v) => Number(v.toFixed(2))));
    };
    expect(jump(boom, "Lift rams")).toEqual([[626.22, 36.33, -92.68], [-48.03, -36.7, -381.31]]);
    expect(jump(boom, "Stick ram")).toEqual([[-47.18, -36.04, -361.03], [-229.89, 125.22, -230.32]]);
    expect(jump(stick, "Stick pin")).toEqual([[227.08, 88.9, -179.21], [9.07, -51.43, -179.21]]);
    expect(jump(stick, "Bucket ram")).toEqual([[8.9, -50.48, -143.54], [-52.97, -51.06, -113.84]]);
  });

  it("works less with nothing hanging, and stays under the hottest colour over the whole range", () => {
    const empty: ArmSpec = { ...DIGGER_ARM, load: { ...DIGGER_ARM.load, massKg: 0 } };
    expect(peaks(digger([30, -40, -60], empty)).map((v) => v.toFixed(3))).toEqual(["19.163", "14.752"]);
    expect(pushes(digger([30, -40, -60], empty)).map((v) => v.toFixed(2))).toEqual(["187.71", "-45.55", "-3.01"]);
    const most = [0, 0];
    for (const boom of [-10, 5, 20, 27, 40, 55]) for (const stick of [-135, -110, -85, -60, -40]) for (const bucket of [-95, -60, -42, -29, -20]) peaks(digger([boom, stick, bucket])).forEach((v, i) => { most[i] = Math.max(most[i] ?? 0, v); });
    expect(most.map((v) => v.toFixed(1))).toEqual(["76.8", "81.4"]);
  });
});

/**
 * The second method. Nothing here knows about pins, levers or links handing
 * forces on. A ram's force is the height energy gained for each mm it grows.
 * A cut is then the whole arm sawn through once: everything on one side of the
 * saw, with a ram counted only when the saw parts its two eyes.
 */
function secondMethod([boomDeg, stickDeg, bucketDeg]: Pose) {
  type P = readonly [number, number];
  const turn = (a: number, [y, z]: P): P => [Math.cos(a) * y - Math.sin(a) * z, Math.sin(a) * y + Math.cos(a) * z];
  const plus = (a: P, b: P): P => [a[0] + b[0], a[1] + b[1]];
  const rad = Math.PI / 180;
  const boomPerMm = (2 * 450 * 14 + 2 * 10 * 622) * 7850e-9 * G;
  const stickPerMm = (2 * 350 * 12 + 2 * 10 * 476) * 7850e-9 * G;
  const stand = (b: number, s: number, k: number) => {
    const boom = (p: P) => turn(b, p);
    const stick = (p: P) => plus(boom([6000, 0]), turn(b + s, p));
    const bucket = (p: P) => plus(stick([3000, 0]), turn(b + s + k, p));
    const rams = { lift: [[500, -550], boom([2625, 630])], stick: [boom([2700, 1900]), stick([-1000, 400])], bucket: [stick([700, 480]), bucket([-350, 400])] } as const;
    const height = 4003.5 * G * bucket([550, 600])[1] + 900 * G * bucket([500, 0])[1] + 3600 * stickPerMm * stick([1200, 0])[1] + 3250 * boomPerMm * (boom([1500, 625])[1] + boom([4500, 625])[1]);
    return { boom, stick, bucket, rams, height };
  };
  const angles = [boomDeg * rad, stickDeg * rad, bucketDeg * rad] as const;
  const here = stand(...angles);
  const reach = ([base, eye]: readonly [P, P]) => Math.hypot(eye[0] - base[0], eye[1] - base[1]);
  const ram = (name: keyof typeof here.rams, joint: 0 | 1 | 2) => {
    const step = 1e-4;
    const nudged = ([-1, 1] as const).map((way) => stand(angles[0] + (joint === 0 ? way * step : 0), angles[1] + (joint === 1 ? way * step : 0), angles[2] + (joint === 2 ? way * step : 0)));
    const [less, more] = [at(nudged, 0), at(nudged, 1)];
    return (more.height - less.height) / (reach(more.rams[name]) - reach(less.rams[name]));
  };
  const force = { lift: ram("lift", 0), stick: ram("stick", 1), bucket: ram("bucket", 2) };
  const on = (name: keyof typeof force): P => {
    const [base, eye] = here.rams[name];
    const k = force[name] / reach(here.rams[name]);
    return [(eye[0] - base[0]) * k, (eye[1] - base[1]) * k];
  };
  const back = ([y, z]: P): P => [-y, -z];
  type Pull = readonly [where: P, force: P];
  const down = (n: number): P => [0, -n];
  const hung: Pull[] = [[here.bucket([550, 600]), down(4003.5 * G)], [here.bucket([500, 0]), down(900 * G)]];
  const read = (pulls: readonly Pull[], middle: P, way: P, sign: 1 | -1) => {
    let [y, z, m] = [0, 0, 0];
    for (const [where, f] of pulls) {
      y += f[0];
      z += f[1];
      m += (where[0] - middle[0]) * f[1] - (where[1] - middle[1]) * f[0];
    }
    return [y * way[0] + z * way[1], z * way[0] - y * way[1], m / 1000].map((v) => (v * sign) / 1000);
  };

  /** Boom, mm along it. The eye and the stick ram's base are square to it at 34650/13 and 41900/13. */
  const boomSaw = (along: number, sign: 1 | -1) => {
    const lower = along < 3250;
    const spot = (mm: number): P => (mm <= 3250 ? here.boom([(mm * 12) / 13, (mm * 5) / 13]) : here.boom([3000 + ((mm - 3250) * 12) / 13, 1250 - ((mm - 3250) * 5) / 13]));
    const piece = (from: number, end: number): Pull => [spot((from + end) / 2), down((end - from) * boomPerMm)];
    const way = turn(angles[0], lower ? [12 / 13, 5 / 13] : [12 / 13, -5 / 13]);
    const wholeStick: Pull = [here.stick([1200, 0]), down(3600 * stickPerMm)];
    const beyond: Pull[] = [...hung, wholeStick, ...(lower ? [piece(along, 3250), piece(3250, 6500)] : [piece(along, 6500)])];
    if (along < 34_650 / 13) beyond.push([here.rams.lift[1], on("lift")]);
    if (along > 41_900 / 13) beyond.push([here.rams.stick[1], on("stick")]);
    if (sign === 1) return read(beyond, spot(along), way, 1);
    // The foot's side: its own weight, the rams that touch it, and whatever the foot pin must give the whole arm.
    const all = 4003.5 * G + 900 * G + 3600 * stickPerMm + 6500 * boomPerMm;
    const lift = on("lift");
    const behind: Pull[] = [[[0, 0], [-lift[0], all - lift[1]]], ...(lower ? [piece(0, along)] : [piece(0, 3250), piece(3250, along)])];
    if (along > 34_650 / 13) behind.push([here.rams.lift[1], lift]);
    if (along > 41_900 / 13) behind.push([here.rams.stick[0], back(on("stick"))]);
    return read(behind, spot(along), way, -1);
  };
  /** Stick, mm along it. Its pin is at 600 and the bucket ram's base at 1300. */
  const stickSaw = (along: number, sign: 1 | -1) => {
    const spot = (mm: number) => here.stick([mm - 600, 0]);
    const way = turn(angles[0] + angles[1], [1, 0]);
    const piece = (from: number, end: number): Pull => [spot((from + end) / 2), down((end - from) * stickPerMm)];
    const tail = on("stick");
    const pin: Pull = [spot(600), [-tail[0], 4003.5 * G + 900 * G + 3600 * stickPerMm - tail[1]]];
    const beyond: Pull[] = [...hung, piece(along, 3600)];
    if (along < 600) beyond.push(pin);
    if (along > 1300) beyond.push([here.rams.bucket[1], on("bucket")]);
    if (sign === 1) return read(beyond, spot(along), way, 1);
    const behind: Pull[] = [[here.rams.stick[1], tail], piece(0, along)];
    if (along > 600) behind.push(pin);
    if (along > 1300) behind.push([here.rams.bucket[0], back(on("bucket"))]);
    return read(behind, spot(along), way, -1);
  };
  return { push: [force.lift / 1000, force.stick / 1000, force.bucket / 1000], saws: [boomSaw, stickSaw] };
}

describe("a second method, from height energy and one saw cut", () => {
  it.each([...TABLE.map(({ pose }) => ({ pose })), { pose: [13, -77, -51] as Pose }])("$pose: the rams, and every cut added up from the tip and from the foot", ({ pose }) => {
    const answer = digger(pose);
    const second = secondMethod(pose);
    // The energy is differenced over 0.0002 radians, which is good to a newton or so.
    expect(pushes(answer)).toEqual(close(second.push, 3));
    for (const [i, places] of [[1, 900, 2600, 2800, 3200, 3240, 3260, 4500, 5785], [1, 300, 590, 610, 1290, 1310, 2500, 3599]].entries()) {
      const link = at(answer.links, i);
      const saw = at(second.saws, i);
      for (const along of places) {
        const own = kN(link.cut(along));
        expect([along, ...own]).toEqual([along, ...close(saw(along, 1), 3)]);
        expect([along, ...own]).toEqual([along, ...close(saw(along, -1), 3)]);
      }
    }
  });
});

describe("a part with joints", () => {
  const poser = partPoser(diggerSkeleton());
  const posed = (boom: number, stick: number, bucket: number, slew = 0) => poser?.({ slew, boom, stick, bucket }) ?? missing("it can't stand like that");

  it("reads the pose its joints put it in", () => {
    const own = solved(solveArm(DIGGER_ARM, posed(30, -40, -60)));
    expect(pushes(own)).toEqual(close(pushes(digger([30, -40, -60])), 6));
    expect(peaks(own).map((v) => v.toFixed(3))).toEqual(["75.885", "78.564"]);
  });

  it.each([90, -37, 180, 360])("slewing it %s degrees changes nothing", (slew) => {
    const still = solved(solveArm(DIGGER_ARM, posed(30, -40, -60)));
    const turned = solved(solveArm(DIGGER_ARM, posed(30, -40, -60, slew)));
    expect(pushes(turned)).toEqual(close(pushes(still), 6));
    expect(peaks(turned)).toEqual(close(peaks(still), 6));
    turned.links.forEach((link, i) => expect(kN(link.cut(2000))).toEqual(close(kN(at(still.links, i).cut(2000)), 6)));
  });

  it("gives no answer for a body it hasn't got, a pin that has come apart or a machine on its side", () => {
    const bodies = posed(30, -40, -60);
    expect(why(solveArm(DIGGER_ARM, bodies.filter(({ id }) => id !== "stick")))).toBe("The part has no body called stick");
    expect(why(solveArm({ ...DIGGER_ARM, house: "cab" }, bodies))).toBe("The part has no body called cab");
    const wrongPin: ArmSpec = { ...DIGGER_ARM, links: DIGGER_ARM.links.map((link) => (link.name === "Stick" ? { ...link, pin: [6400, 1700] } : link)) };
    expect(why(solveArm(wrongPin, bodies))).toMatch(/^Stick's pin has come apart: /);
    // On its side: x is up.
    const side = bodies.map((body) => (body.id === "house" ? { ...body, transform: [0, 0, 1, 0, 0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 0, 1] as const } : body));
    expect(why(solveArm(DIGGER_ARM, side))).toMatch(/^The machine leans sideways/);
  });

  it("refuses a degenerate path even for a link whose concentrated weight is known", () => {
    const bad: ArmSpec = { ...DIGGER_ARM, links: DIGGER_ARM.links.map((link) => link.name === "Bucket"
      ? { ...link, path: [link.pin, link.pin] } : link) };
    expect(solveArm(bad, armBodies(bad, [30, -40, -60]))).toEqual({ noAnswer: "Bucket's path has two points in the same place" });
    const good: ArmSpec = { ...DIGGER_ARM, links: DIGGER_ARM.links.map((link) => link.name === "Bucket"
      ? { ...link, path: [link.pin, [link.pin[0] + 100, link.pin[1]]] } : link) };
    expect(pushes(solved(solveArm(good, armBodies(good, [30, -40, -60]))))).toEqual(close(pushes(digger([30, -40, -60])), 6));
  });

  it("keeps the arm on the part type, and says what is wrong with it", () => {
    const set = PackSet.create([...installedFirstPartyPacks()]);
    const said = (arm: unknown) => withPackSet(set, () => partTypeIssues({ ...diggerSkeleton(), behaviors: [{ kind: "struct.arm", ...(arm as object) }] }).map(({ field, message }) => `${field}: ${message}`));
    const type = partTypeDefinitionSchema.parse(diggerSkeleton()) as PartTypeDefinition;
    const arm = armOf(type);
    expect(arm).toMatchObject(DIGGER_ARM);
    expect(armOf(type)).toBe(arm);
    expect(said(DIGGER_ARM)).toEqual([]);
    expect(said({ ...DIGGER_ARM, yieldMpa: "strong" })).toEqual([expect.stringMatching(/^behaviors\.struct\.arm\.yieldMpa: /)]);
    expect(said({ ...DIGGER_ARM, load: { ...DIGGER_ARM.load, body: "block" } })).toEqual([expect.stringMatching(/^behaviors\.struct\.arm\.load\.body: The arm names the body block, which the part doesn't have/)]);
    const boom = at(DIGGER_ARM.links, 0);
    const first = (change: object) => said({ ...DIGGER_ARM, links: [{ ...boom, ...change }, ...DIGGER_ARM.links.slice(1)] });
    expect(first({ box: { widthMm: 450, depthMm: 650, webMm: 10, flangeMm: 14, toMm: 7000 } })).toEqual([expect.stringMatching(/links\.0\.box: Boom's box must start before it stops, both within its path$/)]);
    expect(first({ massKg: 100 })).toEqual([expect.stringMatching(/Boom needs both its weight and where that acts, or neither$/)]);
    expect(first({ name: "Stick" })).toEqual([expect.stringMatching(/links\.1\.name: Two things on the arm are called Stick/)]);
    expect(first({ bodies: ["house"] })).toEqual([expect.stringContaining("links.0.bodies.0: The arm uses body house more than once")]);
    expect(first({ bodies: ["stick"] })).toEqual([expect.stringContaining("links.1.bodies.0: The arm uses body stick more than once")]);
    expect(said({ ...DIGGER_ARM, load: { ...DIGGER_ARM.load, body: "bucket" } })).toEqual([expect.stringContaining("load.body: The arm uses body bucket more than once")]);
    expect(first({ box: undefined })).toEqual([expect.stringMatching(/Boom needs a box and a path to work out its weight/)]);
  });
});

describe("struct.arm_stress", () => {
  const set = PackSet.create([...installedFirstPartyPacks()]);
  const run = (inputs: unknown) => {
    const r = runPackCalc(set, { calc: "struct.arm_stress", inputs });
    if (!r.ok) throw new Error(r.reason);
    return r.run;
  };

  it("gives a script the same numbers, with their units and what they leave out", () => {
    const { values, steps, issues, detail } = run({ arm: DIGGER_ARM, turns_deg: [30, -40, -60] });
    const of = (key: string) => values.filter((v) => v.key === key).map(({ value, unit }) => [value, unit]);
    expect([of("ram_1_push"), of("ram_2_push"), of("ram_3_push")]).toEqual([678.2, -243.7, -61.88].map((v) => [[expect.closeTo(v, 2), "kN"]]));
    expect([of("ram_2_oil"), of("box_1_peak"), of("box_2_peak"), of("box_2_peak_at")]).toEqual([[[expect.closeTo(29.34, 2), "MPa"]], [[75.885, "MPa"]], [[78.564, "MPa"]], [[600, "mm"]]]);
    expect(of("box_2_share_of_yield")).toEqual([[expect.closeTo(78.564 / 355, 4), "ratio"]]);
    expect(steps.map((step) => step.detail)).toContain("At the upper face, on the foot side of the cut: N 227.08 kN, V 88.9 kN, M -179.21 kN·m");
    expect(issues.map(({ message }) => message)).toContain(ARM_STRESS_CAVEAT);
    expect(detail).toMatchObject({ links: [{ name: "Boom" }, { name: "Stick" }] });
  });

  it("rejects aliases even where the first body transform would make every pin look aligned", () => {
    const arm = {
      ...DIGGER_ARM,
      links: DIGGER_ARM.links.map((link) => ({ ...link, bodies: [DIGGER_ARM.house] })),
      load: { ...DIGGER_ARM.load, body: DIGGER_ARM.house },
    };
    expect(run({ arm, turns_deg: [30, -40, -60] })).toMatchObject({
      values: [], detail: null, issues: [{ severity: "error", message: expect.stringContaining("uses body house more than once") }],
    });
  });

  it("checks yield before rounding the reported share", () => {
    // The stick peaks at 78.564 MPa to three places. Both ratios round to 1.0000.
    for (const yieldMpa of [78.563, 78.565]) {
      const result = run({ arm: { ...DIGGER_ARM, yieldMpa }, turns_deg: [30, -40, -60] });
      expect(result.values.find(({ key }) => key === "box_2_share_of_yield")?.value).toBe(1);
      const errors = result.issues.filter(({ severity }) => severity === "error");
      if (yieldMpa < 78.564) expect(errors).toMatchObject([{ message: expect.stringContaining("Stick exceeds the stated yield") }]);
      else expect(errors).toHaveLength(0);
    }
  });

  it("refuses in words, and says when the steel would yield", () => {
    expect(run({ arm: DIGGER_ARM, turns_deg: [30] })).toMatchObject({ values: [], issues: [{ severity: "error", message: "The arm has 3 links, so give 3 turns, not 1." }] });
    const heavy = run({ arm: { ...DIGGER_ARM, load: { ...DIGGER_ARM.load, massKg: 40_000 } }, turns_deg: [30, -40, -60] });
    expect(heavy.issues.filter(({ severity }) => severity === "error").map(({ message }) => message)).toEqual([expect.stringMatching(/^Boom is at \d+% of the stated yield/), expect.stringMatching(/^Stick is at \d+% of the stated yield/)]);
  });
});
