// SPDX-License-Identifier: Apache-2.0
import { checkSteerSlewWitness as checkBound } from "../src/geometry/steering/steer-slew-witness";
import { proveSteerSlew, sealSteerSlew, STEER_SLEW_PRESETS as P, type SteerSlewWitness, type SteerSlewInput } from "../src/geometry/steering/steer-slew";

type Mutable<T> = { -readonly [K in keyof T]: Mutable<T[K]> };
const copy = (a: SteerSlewWitness): Mutable<SteerSlewWitness> => JSON.parse(JSON.stringify(a)) as Mutable<SteerSlewWitness>;

function reseal(a: Mutable<SteerSlewWitness>) {
  return sealSteerSlew({ schema: a.schema, kind: a.kind, arithmetic: a.arithmetic, assumes: a.assumes, travel: a.travel, obstacles: a.obstacles });
}

// Forensic replay tests deliberately reconstruct the altered receiving question to
// ensure a forged but re-sealed receipt fails geometry, not merely currentness.
function checkSteerSlewWitness(w: SteerSlewWitness, options?: { readonly receiving?: unknown }) {
  return checkBound(w, options ?? { receiving: { ...w.travel.input, obstacles: w.obstacles.items } });
}

describe("M143 equal-span stationary-axle slew", () => {
  test("proves a continuous outbound and return program; each leg has a closed certificate", () => {
    const w = proveSteerSlew(P.met);
    expect(w.travel.requestedRange).toEqual([0, 4]);
    expect(w.travel.hinge.status).toBe("met");
    expect(w.travel.verifiedRange).toEqual({ leg: 1, toRad: 0 });
    expect(w.obstacles.cells).toEqual([
      { leg: 0, fromRad: 0, toRad: P.met.legs[0]!.toRad },
      { leg: 1, fromRad: P.met.legs[0]!.toRad, toRad: 0 },
    ]);
    expect(checkSteerSlewWitness(copy(w), { receiving: P.met })).toEqual({
      ok: true, verdict: "clear", checkedRange: { leg: 1, toRad: 0 },
    });
  });

  test("identical straight ends are clear, interior has a front-body overlap independently checked against the closed form", () => {
    const parked = proveSteerSlew({ ...P.short, legs: [{ toRad: 0, durationS: 1 }] });
    expect(parked.obstacles.verdict).toBe("clear");
    const w = proveSteerSlew(P.short), c = w.obstacles.contact!;
    expect(w.obstacles.verdict).toBe("blocked");
    expect(c.leg).toBe(0);
    expect(c.body).toBe("front");
    expect(c.obstacle).toBe("post");
    expect(c.atRad).toBeGreaterThan(0);
    expect(c.atRad).toBeLessThanOrEqual(P.short.legs[0]!.toRad);
    const θ = Math.tan(c.atRad / 2), [x, y] = c.pointMm;
    const localX = x * Math.cos(θ) + y * Math.sin(θ) + 500;
    const localY = -x * Math.sin(θ) + y * Math.cos(θ);
    expect(localX).toBeGreaterThan(0);
    expect(localX).toBeLessThan(1600);
    expect(Math.abs(localY)).toBeLessThan(50);
    const finalYaw = Math.tan(P.short.legs[0]!.toRad / 2);
    expect(1000 * Math.cos(finalYaw)).toBeCloseTo(964.316, 3);
    expect(1000 * Math.sin(finalYaw)).toBeCloseTo(264.754, 3);
    expect(w.travel.verifiedRange!.toRad).toBeLessThan(c.atRad);
    expect(checkSteerSlewWitness(w)).toMatchObject({ ok: true, verdict: "blocked" });
  });

  test("rear swings about the same hinge and negative bends mirror the witness", () => {
    const w = proveSteerSlew({ ...P.met, obstacles: [{ id: "rear-post", rect: [-1246, -1226, 55, 75] }] });
    expect(w.obstacles.contact?.body).toBe("rear");
    expect(checkSteerSlewWitness(w)).toMatchObject({ ok: true, verdict: "blocked" });
    const f = P.short.obstacles[0]!.rect;
    const reflected = proveSteerSlew({ ...P.short, legs: P.short.legs.map(l => ({ ...l, toRad: -l.toRad })),
      obstacles: [{ id: "mirror-post", rect: [f[0], f[1], -f[3], -f[2]] }] });
    expect(reflected.obstacles.contact?.atRad).toBeLessThan(0);
    expect(checkSteerSlewWitness(reflected)).toMatchObject({ ok: true, verdict: "blocked" });
  });

  test("hard stops and uncertain grazing have different reasons; nothing past either is certified", () => {
    const w = proveSteerSlew(P.stopShort);
    expect(w.travel.hinge).toMatchObject({ status: "short", firstRejectedLeg: 0 });
    expect(w.travel.verifiedRange).toEqual({ leg: 0, toRad: P.stopShort.hingeLimitRad });
    expect(w.obstacles.stop).toBe("hinge-stop");
    expect(checkSteerSlewWitness(w)).toMatchObject({ ok: true });
    const u = proveSteerSlew(P.unknown);
    expect(u.travel.verifiedRange).toBeNull();
    expect(u.obstacles).toMatchObject({ verdict: "not proven", stop: "overlap-unresolved", contact: null });
    expect(checkSteerSlewWitness(u)).toMatchObject({ ok: true, verdict: "not proven" });
    const beyond = proveSteerSlew({ ...P.met, legs: [{ toRad: 1.4, durationS: 2 }] });
    expect(beyond.obstacles.stop).toBe("unsupported-input");
    expect(checkSteerSlewWitness(beyond)).toMatchObject({ ok: true, verdict: "not proven" });
  });

  test.each([
    ["erase outbound cell", (w: Mutable<SteerSlewWitness>) => { w.obstacles.cells.shift(); }],
    ["reverse outbound", (w: Mutable<SteerSlewWitness>) => { w.obstacles.cells[0]!.toRad = -0.2; }],
    ["skip prefix", (w: Mutable<SteerSlewWitness>) => { w.obstacles.cells[0]!.fromRad = .01; }],
    ["claim unsupported full end", (w: Mutable<SteerSlewWitness>) => { w.travel.verifiedRange = { leg: 1, toRad: .2 }; }],
    ["swap clock duration", (w: Mutable<SteerSlewWitness>) => { w.travel.input.legs[0]!.durationS = 7; }],
    ["tighten hinge limit, leave accepted gate", (w: Mutable<SteerSlewWitness>) => { w.travel.input.hingeLimitRad = .35; }],
    ["hide obstacle under full cell", (w: Mutable<SteerSlewWitness>) => { w.obstacles.items.push({ id: "center", rect: [954, 975, 254, 275] }); }],
    ["verdict without contact", (w: Mutable<SteerSlewWitness>) => { w.obstacles.verdict = "blocked"; w.obstacles.stop = "contact"; }],
  ] as const)("rejects re-sealed false clear: %s", (_name, change) => {
    const w = copy(proveSteerSlew(P.met));
    change(w);
    expect(checkSteerSlewWitness(reseal(w))).toEqual({ ok: false, reason: "physics" });
  });

  test.each([
    ["outside obstacle", (w: Mutable<SteerSlewWitness>) => { w.obstacles.contact!.pointMm = [0, 0]; }],
    ["wrong chassis", (w: Mutable<SteerSlewWitness>) => { w.obstacles.contact!.body = "rear"; }],
    ["sample from clear endpoint", (w: Mutable<SteerSlewWitness>) => { w.obstacles.contact!.atRad = 0; }],
    ["outside timeline", (w: Mutable<SteerSlewWitness>) => { w.obstacles.contact!.leg = 2; }],
    ["clear after dropping contact", (w: Mutable<SteerSlewWitness>) => { w.obstacles.contact = null; w.obstacles.verdict = "clear"; w.obstacles.stop = null; }],
  ] as const)("rejects re-sealed false blocked result: %s", (_name, change) => {
    const w = copy(proveSteerSlew(P.short));
    change(w);
    expect(checkSteerSlewWitness(reseal(w))).toEqual({ ok: false, reason: "physics" });
  });

  test("a different receiving fixture cannot adopt the receipt, and mutated caller data does not change old evidence", () => {
    const x = { ...P.met, legs: P.met.legs.map(x => ({ ...x })) };
    const w = proveSteerSlew(x);
    x.legs[0]!.toRad = .55;
    expect(checkSteerSlewWitness(w)).toMatchObject({ ok: true });
    expect(checkSteerSlewWitness(w, { receiving: x })).toEqual({ ok: false, reason: "receiving" });
  });
});


test("unbound evidence cannot become a current receiving clearance", () => {
  expect(checkBound(proveSteerSlew(P.met)).ok).toBe(false);
});
test("unsupported authored fields cannot masquerade as checked constraints", () => {
  const untrusted = { ...P.met, axleRateLimitRadS: 0 } as unknown as typeof P.met;
  expect(() => proveSteerSlew(untrusted)).toThrow();
});
test("sparse and accessor-authored inputs are refused before reads", () => {
  let called = 0;
  const tagged = Object.defineProperty({ ...P.met }, "axleSpanMm", { enumerable: true, get() { called++; return 500; } });
  expect(() => proveSteerSlew(tagged)).toThrow();
  expect(called).toBe(0);
  const legs = [...P.met.legs]; delete legs[0];
  expect(() => proveSteerSlew({ ...P.met, legs })).toThrow();
});

test("uses shared SHA384 seals and rejects extra resealed receipt fields", () => {
  const w = proveSteerSlew(P.met);
  for (const digest of [w.digest, w.storedDigest, w.travelDigest, w.obstacleDigest]) expect(digest).toMatch(/^sha384:[a-f0-9]{96}$/);
  expect(checkBound({ ...w, extra: true }, { receiving: P.met }).ok).toBe(false);
  const forged = copy(w);
  forged.obstacles.cells[0] = { ...forged.obstacles.cells[0]!, unverifiedExtra: true } as unknown as typeof forged.obstacles.cells[number];
  expect(checkBound(reseal(forged), { receiving: P.met }).ok).toBe(false);
});
test("invalid finite span and duplicated obstacle IDs remain not proven", () => {
  for (const f of [{ ...P.met, axleSpanMm: 0 }, { ...P.met, axleSpanMm: -1 }, { ...P.short, obstacles: [...P.short.obstacles,...P.short.obstacles] }]) {
    const w = proveSteerSlew(f);
    expect(w.obstacles.verdict).toBe("not proven");
    expect(checkBound(w, { receiving: f })).toMatchObject({ ok: true, verdict: "not proven" });
  }
});

test("reader-gated refinement splits a one-ulp separation disagreement",()=>{
 const x:SteerSlewInput={axleSpanMm:500,frontBody:[0,1000,-50,50],rearBody:[-500,0,-10,10],hingeLimitRad:.2,legs:[{durationS:1,toRad:.1}],obstacles:[{id:"post",rect:[503.12695378575745,504,-100,100]}]};
 const w=proveSteerSlew(x);
 expect(w.obstacles.cells).toEqual([{leg:0,fromRad:0,toRad:.05},{leg:0,fromRad:.05,toRad:.1}]);
 expect(checkBound(w,{receiving:x})).toEqual({ok:true,verdict:"clear",checkedRange:{leg:0,toRad:.1}});
});
test("independent-cell refinement exhausts its existing budget without earning full clear",()=>{
 const x:SteerSlewInput={axleSpanMm:500,frontBody:[0,1000,-50,50],rearBody:[-500,0,-10,10],hingeLimitRad:.2,
  legs:Array.from({length:32},(_,i)=>({durationS:1,toRad:i%2===0?.2:0})),obstacles:[{id:"post",rect:[Math.hypot(500,50)+.1,504,-100,100]}]};
 const w=proveSteerSlew(x);expect(w.obstacles).toMatchObject({verdict:"not proven",stop:"sweep-budget",contact:null});expect(w.obstacles.cells).toHaveLength(1038);expect(w.travel.verifiedRange).toEqual({leg:30,toRad:.17500000000000002});
 expect(checkBound(w,{receiving:x})).toEqual({ok:true,verdict:"not proven",checkedRange:w.travel.verifiedRange});
});

test("each receipt owns its assumptions", () => {
  const first = proveSteerSlew(P.met) as unknown as { assumes: string[] }, second = proveSteerSlew(P.met);
  first.assumes[0] = "Changed by whoever holds the first receipt.";
  expect(checkBound(first, { receiving: P.met }).ok).toBe(false);
  for (const w of [second, proveSteerSlew(P.met)]) expect(checkBound(w, { receiving: P.met })).toMatchObject({ ok: true, verdict: "clear" });
});

test("refuses an inherited constraint both when solving and when checking the receiving declaration", () => {
  const prototype = { axleRateLimitRadS: 0 };
  Object.setPrototypeOf(prototype, null);
  const inherited = { ...P.met };
  Object.setPrototypeOf(inherited, prototype);
  const witness = proveSteerSlew(P.met);
  expect(checkBound(witness, { receiving: P.met })).toMatchObject({ ok: true, verdict: "clear" });
  expect(() => proveSteerSlew(inherited)).toThrow();
  expect(checkBound(witness, { receiving: inherited }).ok).toBe(false);
});

test("replay binds only to a supplied declaration and never calls a getter to choose one", () => {
  const witness = proveSteerSlew(P.met);
  const stale = { ...P.met, axleSpanMm: 600 };
  let reads = 0;
  const changing = { get receiving() { return reads++ ? P.met : stale; } };
  const inherited = Object.create({ receiving: P.met }) as { receiving: SteerSlewInput };
  const hidden = Object.defineProperty({}, "receiving", { value: P.met });
  for (const options of [{ receiving: stale }, changing, inherited, hidden])
    expect(checkBound(witness, options)).toEqual({ ok: false, reason: "receiving" });
  expect(reads).toBe(0);
  expect(checkBound(witness, { receiving: P.met })).toMatchObject({ ok: true, verdict: "clear" });
});
