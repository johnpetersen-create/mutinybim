// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { createHash } from "node:crypto";
import { canonicalJson } from "@permitzip/bim-kernel";
import { proveHeldTrack, type HeldTrackInput, type HeldTrackWitness } from "../src/geometry/held-track";
import { checkHeldTrackWitness } from "../src/geometry/held-track-witness";

const fixture: HeldTrackInput = {
  range: [0, 1], radiusMm: 40, pinRadiusMm: 5, slotHalfLengthMm: 50, slotHalfWidthMm: 6,
  strokeMm: [-1, 41], preloadN: 12, rateNPerMm: 0.2, maxReturnTorqueNm: 0.7, maxDepth: 8,
};
const snap = proveHeldTrack(fixture);
const partial = proveHeldTrack({ ...fixture, maxReturnTorqueNm: 0.65, maxDepth: 1 });
const short = proveHeldTrack({ ...fixture, slotHalfLengthMm: 40 });
const sha = (value: unknown) => "sha384:" + createHash("sha384").update(canonicalJson(value)).digest("hex");
type Mutable<W> = { -readonly [K in keyof W]: Mutable<W[K]> };
const copy = (w: HeldTrackWitness): Mutable<HeldTrackWitness> => JSON.parse(JSON.stringify(w)) as Mutable<HeldTrackWitness>;

function reseal(w: Mutable<HeldTrackWitness>) {
  const { schema, kind, travel, obstacles } = w;
  const { input, verifiedRange } = travel;
  const { verdict, stop, rows, failure } = obstacles;
  w.travelDigest = sha({ input, verifiedRange });
  w.obstacleDigest = sha({ verdict, stop, rows, failure: failure ? { t: failure.t, row: failure.row } : null });
  const head = { schema, kind, travelDigest: w.travelDigest, obstacleDigest: w.obstacleDigest };
  w.digest = sha(head);
  w.storedDigest = sha({ ...head, travel, obstacles });
}

describe("ideal centred captive pin with declared spring assistance", () => {
  test("full continuous interval; same centre coordinates and virtual-work torque as the 3-4-5 closed form", () => {
    expect(snap.obstacles.verdict).toBe("met");
    expect(snap.travel.verifiedRange).toEqual([0, 1]);
    expect(checkHeldTrackWitness(JSON.parse(JSON.stringify(snap)))).toEqual({ ok: true, verdict: "met", checkedRange: [0, 1] });
    // tan(theta/2)=1/2 gives a 3-4-5 triangle: X=24, Y=32 exactly, F=16.8 N,
    // moment 16.8*32/1000=0.5376 Nm. Check both accepted cells incident to t=.5.
    const contains = ([low, high]: readonly [number, number], value: number) => low <= value && value <= high;
    const cellsAtHalf = snap.travel.stored.filter((c) => c.range[0] <= 0.5 && c.range[1] >= 0.5);
    expect(cellsAtHalf).toHaveLength(2);
    for (const c of cellsAtHalf) {
      expect(contains(c.stored["slot-end-gap"], 50 - 5 - 32)).toBe(true);
      expect(contains(c.stored["lower-stroke-gap"], 24 - (-1))).toBe(true);
      expect(contains(c.stored["spring-load"], 16.8)).toBe(true);
      expect(contains(c.stored["return-torque"], 0.5376)).toBe(true);
    }
  });

  test("interior torque overload with safe individual parked endpoints", () => {
    const cap = 0.545;
    const w = proveHeldTrack({ ...fixture, range: [0.4, 1], maxReturnTorqueNm: cap });
    const torque = (t: number) => {
      const theta = 2 * Math.atan(t);
      return (12 + 0.2 * 40 * Math.cos(theta)) * 40 * Math.sin(theta) / 1000;
    };
    expect(torque(0.4)).toBeLessThan(cap);
    expect(torque(1)).toBeLessThan(cap);
    expect(w.obstacles.failure?.row).toBe("return-torque");
    expect(w.obstacles.failure?.t).toBeCloseTo(0.7, 12);
    expect(w.obstacles.failure!.stored[0]).toBeGreaterThan(cap);
    expect(checkHeldTrackWitness(w)).toMatchObject({ ok: true, verdict: "short" });
  });

  test("closed slot end, flank, and both stroke stops can block independently", () => {
    for (const [change, row] of [
      [{ slotHalfLengthMm: 40 }, "slot-end-gap"],
      [{ slotHalfWidthMm: 4 }, "slot-flank-gap"],
      [{ strokeMm: [10, 41] as const }, "lower-stroke-gap"],
      [{ strokeMm: [-1, 30] as const }, "upper-stroke-gap"],
    ] as const) {
      const proof = proveHeldTrack({ ...fixture, ...change });
      expect(proof.obstacles.failure?.row).toBe(row);
      expect(proof.obstacles.failure!.stored[1]).toBeLessThan(0);
      expect(checkHeldTrackWitness(proof)).toMatchObject({ ok: true, verdict: "short" });
    }
  });

  test("zero-depth, partial and rejected-domain reports retain true empty or verified prefixes", () => {
    const empty = proveHeldTrack({ ...fixture, maxDepth: 0 });
    const outside = proveHeldTrack({ ...fixture, range: [0, 1.1] });
    const unavailable = proveHeldTrack({ ...fixture, rateNPerMm: -1 });
    expect(empty.obstacles.stop).toBe("subdivision-limit");
    expect(empty.travel.verifiedRange).toBeNull();
    expect(partial.obstacles.stop).toBe("subdivision-limit");
    expect(partial.travel.verifiedRange).toEqual([0, 0.5]);
    expect(partial.obstacles.rows.every((r) => r.status === "not proven")).toBe(true);
    expect(outside.obstacles.stop).toBe("unsupported-range");
    expect(unavailable.obstacles.stop).toBe("unsupported-input");
    for (const w of [empty, partial, outside, unavailable]) {
      expect(checkHeldTrackWitness(w)).toMatchObject({ ok: true, verdict: "not proven", checkedRange: w.travel.verifiedRange });
    }
  });

  test("proves exact tangency at equal flank sizes and exact stop endpoints", () => {
    const proof = proveHeldTrack({ ...fixture, slotHalfWidthMm: 5, strokeMm: [0, 40],
      preloadN: 0, rateNPerMm: 0, maxReturnTorqueNm: 0 });
    expect(proof.obstacles.verdict).toBe("met");
    expect(checkHeldTrackWitness(proof)).toMatchObject({ ok: true, verdict: "met" });
  });

  test("solver rejects nonfinite and malformed input rather than JSON-coercing it", () => {
    expect(() => proveHeldTrack({ ...fixture, radiusMm: NaN })).toThrow(TypeError);
    expect(checkHeldTrackWitness({ schema: "mutiny.spatial/2", kind: "held-track" })).toEqual({ ok: false, reason: "shape" });
  });

  test("narrowing a stored interval never changes the declared names", () => {
    const w = copy(snap);
    w.travel.stored[0]!.stored["slot-end-gap"] = [0, 0];
    expect(checkHeldTrackWitness(w)).toEqual({ ok: false, reason: "seal" });
    reseal(w);
    expect(w.digest).toBe(snap.digest);
    expect(w.travelDigest).toBe(snap.travelDigest);
    expect(w.obstacleDigest).toBe(snap.obstacleDigest);
    expect(w.storedDigest).not.toBe(snap.storedDigest);
    expect(checkHeldTrackWitness(w)).toEqual({ ok: false, reason: "physics" });
  });

  type Mut = Mutable<HeldTrackWitness>;
  const attacks: [string, (w: Mut) => void, HeldTrackWitness?][] = [
    ["smaller declared slot", (w) => { w.travel.input.slotHalfLengthMm = 42; }],
    ["pin enlarged beyond the slot flank", (w) => { w.travel.input.pinRadiusMm = 7; }],
    ["crank throw increased", (w) => { w.travel.input.radiusMm = 43; }],
    ["altered minimum stroke", (w) => { w.travel.input.strokeMm[0] = 1; }],
    ["altered maximum stroke", (w) => { w.travel.input.strokeMm[1] = 39; }],
    ["negative declared spring preload", (w) => { w.travel.input.preloadN = -1; }],
    ["shrink torque allowance under the same passing rows", (w) => { w.travel.input.maxReturnTorqueNm = 0.4; }],
    ["raise spring load with the same passing answer", (w) => { w.travel.input.preloadN = 99; }],
    ["extend verified range beyond available cells", (w) => { w.travel.verifiedRange = [0, 1]; }, partial],
    ["declare unknown beyond supported chart as certified", (w) => { w.travel.input.range[1] = 1.1; }],
    ["swap the first two cells", (w) => { w.travel.stored.reverse(); }],
    ["erase one cell and claim the same range", (w) => { w.travel.stored.pop(); }],
    ["hole between accepted cells", (w) => { w.travel.stored[1]!.range[0] = 0.75; }],
    ["forged crank torque enclosure", (w) => { w.travel.stored[0]!.stored["return-torque"] = [0, 0.01]; }],
    ["widen seal to include nonviolating failure values", (w) => { w.obstacles.failure!.stored = [-10, 1]; }, short],
    ["weaken cell enclosure beyond approved torque cap", (w) => { w.travel.stored[0]!.stored["return-torque"] = [0, 2]; }],
    ["moved failure point", (w) => { w.obstacles.failure!.t = 0; }, short],
    ["wrong row for failure witness", (w) => { w.obstacles.failure!.row = "slot-flank-gap"; }, short],
    ["erase genuine contact failure", (w) => { w.obstacles.failure = null; }, short],
    ["declare a future row met past the certified prefix", (w) => { w.obstacles.rows[5]!.status = "met"; }, partial],
    ["misreport a torque upper bound as a lower bound", (w) => { w.obstacles.rows[5]!.relation = "≥"; }],
    ["invent a stop reason after a full proof", (w) => { w.obstacles.stop = "subdivision-limit"; }],
  ];
  test.each(attacks.map(([label, edit, original = snap]) => ({ label, edit, original })))("rejects re-sealed model/physics tamper: $label", ({ edit, original }) => {
    const w = copy(original);
    edit(w);
    reseal(w);
    expect(checkHeldTrackWitness(w)).toEqual({ ok: false, reason: "physics" });
  });
});
