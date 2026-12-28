// SPDX-License-Identifier: Apache-2.0
import { qty, to, type InUnit } from "@permitzip/bim-units";
import { inspectGraph, type Band } from "../src/geometry/joint-graph-witness";
import { dockLevellerFixture, DOCK_LEVELLER_PRESETS, readDockLeveller, sealDockLeveller, solveDockLeveller, type DockLevellerReceipt } from "../src/geometry/dock-leveller";
import { readDockLevellerSeat } from "../src/geometry/dock-leveller-witness";

const copy = <T>(v: T): T => JSON.parse(JSON.stringify(v));
const met = solveDockLeveller(DOCK_LEVELLER_PRESETS.met), short = solveDockLeveller(DOCK_LEVELLER_PRESETS.short);
const partial = solveDockLeveller(DOCK_LEVELLER_PRESETS.partial), empty = solveDockLeveller(DOCK_LEVELLER_PRESETS.unknown);
test.each([met, short, partial, empty])("replay closed cells on the serialized question %#", w => {
  expect(readDockLeveller(copy(w), w.fixture)).toEqual({ status: "ok", answer: w.answer });
  for (const stage of ["walk", "transfer"] as const) {
    const native = w.native[stage];
    if (native) expect(inspectGraph(native).cells.map(c => c.drivers[0])).toEqual(w.answer[stage]!.cells.map(c => c.cell));
  }
});

function within([lo, hi]: Band, value: number) {
  if (!(lo <= value && value <= hi)) throw Error(JSON.stringify({lo, value, hi}));
}
test("flat closed form: OpenStax University Physics I §12.1, independent moments about both pins", () => {
  const f = dockLevellerFixture({ lipWeightN: [400,400] });
  const { arrival: u, settled: v } = solveDockLeveller(f).answer.transfer!;
  // Follower local arm (1/16,1/4), direction (-17/16,3/4).
  // Lip moment 75 Nm ⇒ cam (-255,180) N. Settled lip: 200*.375=75.
  within(u!.camXN,-255); within(u!.camZN,180); within(u!.camN,Math.hypot(255,180));
  within(v!.deckSeatN,850); within(v!.lipSeatN,200);
  expect(readDockLevellerSeat(f, u!, v!)).toBe(true);
  expect(readDockLevellerSeat(f, u!, { ...v!, lipSeatN: [201,202] })).toBe(false);
  expect(readDockLevellerSeat(f, { ...u!, lipGapM: [0,.001] }, v!)).toBe(false);
  expect(readDockLevellerSeat(f, u!, { ...v!, springNm: [10,11] })).toBe(false);
});

test("two-body equilibrium along approach and anchor discharge, all eight band corners", () => {
  expect(met.answer.verdict).toBe("met");
  const f = met.fixture;
  let count = 0;
  // Independent ordinary double sample diagnostic only. Solve the two
  // free-body moments directly, not from the solver's potential slope.
  for (const {cell:[lo,hi], values:m} of [...met.answer.walk.cells, ...met.answer.transfer!.cells]) {
    for (const k of f.springNmRad) for (const W of f.lipWeightN) for (const mu of f.pivotMu) {
      for (let i=0;i<=16;i++) {
        const t = lo + (hi-lo) * i / 16, paid = Math.max(0,t-1);
        const q = Math.max(0,1-t)*f.liftDeg*Math.PI/180;
        const x = 1.25*Math.cos(q), z = 1.25*Math.sin(q);
        const rx = Math.cos(3*q)/16 + Math.sin(3*q)/4, rz = Math.cos(3*q)/4 - Math.sin(3*q)/16;
        const nx = 3*rx-x, nz = 3*rz-z;
        const toe = W * paid / 2, deck = (600+W*.625)*paid;
        const pressure = ((W*.1875 - toe*.375)*Math.cos(3*q))/(rx*nz-rz*nx);
        const X = pressure*nx, Z = pressure*nz;
        const spring = k*((1-paid)*65*Math.PI/180-q), friction = mu*25*(1-paid);
        const couple = (x+rx)*Z - (z+rz)*X;
        const moment = 600*Math.cos(q)+W*(x+.1875*Math.cos(3*q));
        const P = (spring+friction+couple+deck+toe*(x+.375*Math.cos(3*q))-moment)/(.75*Math.cos(q));
        within(m.deckGapM, Math.sin(q)); within(m.lipGapM,z-.375*Math.sin(3*q));
        within(m.followerXM,x+rx); within(m.followerZM,z+rz); within(m.springNm,spring);
        within(m.pivotNm,friction); within(m.footN,P); within(m.lipSeatN,toe); within(m.deckSeatN,deck);
        within(m.camXN,X); within(m.camZN,Z); within(m.camN, Math.hypot(X,Z));
        count++;
      }
    }
  }
  expect(count).toBe(17*17*8);
});

test("a witnessed overload is on both closed stops, not a first-loss claim", () => {
  const fail = short.answer.transfer!.failure!;
  expect(short.answer.verdict).toBe("short");
  expect(fail).toMatchObject({id:"lip seat load N", relation:"<=", limit:155});
  expect(fail.value[0]).toBeGreaterThan(155);
  expect(fail.cell[0]).toBeGreaterThan(short.answer.verified![1]);
  expect(short.answer.transfer!.settled).toBeNull();
});
test("takes degree readings for the deck and cam, with explicit conversion of coherent angles", () => {
  const lift = qty("angle", 12, "deg");
  const cam = qty("angle", 16, "deg");
  // @ts-expect-error A coherent angle stores radians, even when constructed from degrees.
  const wrongLift: typeof met.fixture.liftDeg = lift;
  // @ts-expect-error Passing the radian value here would truncate the chart at about 0.279 degrees.
  const wrongCam: typeof met.fixture.camThroughDeg = cam;
  expect([wrongLift, wrongCam]).toEqual([lift, cam]);
  const fixture = dockLevellerFixture({ liftDeg: to(lift, "deg"), camThroughDeg: to(cam, "deg") });
  const checked = solveDockLeveller(fixture);
  expect(checked.answer.verdict).toBe("met");
  expect(checked.answer.verified).toEqual(met.answer.verified);
  expect(readDockLeveller(copy(checked), fixture).status).toBe("ok");
  const truncated = solveDockLeveller({ ...fixture, camThroughDeg: 8 as InUnit<"deg"> });
  expect(truncated.answer).toMatchObject({ verdict: "not proven", stop: "guard: cam profile ends °", verified: null });
});

test("profile truncation, limited anchor chart and depth cap do not invent loads", () => {
  expect(empty.answer).toMatchObject({verdict:"not proven",stop:"guard: cam profile ends °",verified:null,transfer:null});
  expect(partial.answer).toMatchObject({verdict:"not proven",stop:"guard: anchor chart ends",verified:[0,1.5]});
  expect(partial.answer.transfer!.settled).toBeNull();
  expect(solveDockLeveller(dockLevellerFixture({depth:0})).answer.verdict).toBe("not proven");
});
test.each([
  [{springNmRad:[600,625]}, "downward walk force N"],
  [{camLimitN:175},"cam load N"],
  [{deckSeatLimitN:744},"deck seat load N"],
  [{footLimitN:455},"walk force limit N"],
] as const)("witness failure at its specific row %#", (change,id) => {
  const w = solveDockLeveller(dockLevellerFixture(change));
  expect(w.answer).toMatchObject({verdict:"short",stop:id});
  expect(readDockLeveller(w, w.fixture).status).toBe("ok");
});
test("reject unsupported inputs; detach the fixture; external question binding", () => {
  expect(() => solveDockLeveller(dockLevellerFixture({liftDeg: 16}))).toThrow();
  expect(() => solveDockLeveller(dockLevellerFixture({pivotMu: [.4,.3]}))).toThrow();
  expect(() => solveDockLeveller(dockLevellerFixture({depth:NaN}))).toThrow();
  const f = dockLevellerFixture(), w = solveDockLeveller(f);
  f.liftDeg = 8;
  expect(readDockLeveller(copy(w)).status).toBe("unbound");
  expect(readDockLeveller(copy(w), f).status).toBe("rejected");
});

type Mutate = (q: Record<string,any>) => void;
const negatives: [string,DockLevellerReceipt,Mutate][] = [
  ["free lip", met, q=>{q.native.walk.request.graph.joints[1].q=[0];}],
  ["move lip pivot", met, q=>{q.native.walk.request.graph.joints[1].at[0]=1;}],
  ["swap spring stiffness", met, q=>{q.fixture.springNmRad=[950,960];}],
  ["fix friction", met, q=>{q.fixture.pivotMu=[0,0];}],
  ["reverse the cam load", met, q=>{q.answer.walk.cells[0].values.camZN=[-200,-100];}],
  ["break the cam path", met, q=>{q.answer.walk.cells[0].values.followerXM=[0,0];}],
  ["invent a lip clearance",met,q=>{q.answer.walk.cells.at(-1).values.lipGapM=[1,2];}],
  ["place load before seating",met,q=>{q.answer.walk.cells[0].values.deckSeatN=[50,60];}],
  ["take a shorter approach",met,q=>{q.native.walk.request.graph.drivers[0].range=[0,.9];}],
  ["retire G2",met,q=>{q.native.walk.request.graph.pairs=[];}],
  ["substitute soft cam law",met,q=>{q.native.walk.request.graph.hooks.require[12].value=0;}],
  ["remove deck pad bound",met,q=>{q.native.walk.request.graph.hooks.require.splice(4,1);}],
  ["release before contact",met,q=>{q.native.transfer.request.graph.drivers[0].range=[.99,2];}],
  ["truncate dwell",met,q=>{q.native.transfer=null;}],
  ["unload the wrong lip",met,q=>{q.native.transfer.request.graph.lash[0]=[160,180];}],
  ["omit spring discharge",met,q=>{q.answer.transfer.settled.springNm=[123,140];}],
  ["remain on follower",met,q=>{q.answer.transfer.settled.camXN=[-12,-10];}],
  ["wrong lip load split",met,q=>{q.answer.transfer.settled.lipSeatN=[0,0];}],
  ["fake extra overlap",met,q=>{q.answer.transfer.arrival.deckSeatN=[3,5];}],
  ["anchor rotates wrong way",met,q=>{q.native.transfer.request.graph.joints[2].axis=2;}],
  ["alter overload",short,q=>{q.answer.transfer.failure.value=[0,100];}],
  ["claim later prefix",partial,q=>{q.answer.verified=[0,1.75];}],
  ["remove chart guard",partial,q=>{q.native.transfer.request.graph.guards=[];}],
  ["add transfer after gap",empty,q=>{q.native.transfer=met.native.transfer;}],
  ["clear empty prefix",empty,q=>{q.native.walk.summary.verdict="clear";}],
];
test.each(negatives)("freshly re-sealed: reject %s",(_,source,change) => {
  const w = copy(source);
  change(w);
  const result = readDockLeveller(copy(sealDockLeveller(w)), source.fixture);
  expect(result.status).toBe("rejected");
  if (result.status === "rejected") expect(result.reason).not.toMatch(/digest/);
});
