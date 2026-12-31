// SPDX-License-Identifier: Apache-2.0
import test from "node:test";
import assert from "node:assert/strict";
import { compileJets, jetComparison } from "./jet-profile.mjs";
import { inletTurbulence, verifyRans } from "./jet-rans.mjs";
import { compilePorts } from "./terminal-ports.mjs";
import { thermalRoom, patches } from "./thermal-foam.mjs";

const terminals = [
  {kind:"supply",id:"jet",patch:"xMin",fromM:[0.75,0.75],toM:[1.25,1.25],flowM3s:0.25,temperatureK:292},
  {kind:"return",id:"out",patch:"xMax",fromM:[0.75,0.75],toM:[1.25,1.25],flowM3s:0.25},
];
const dimensionsM = [2,2,2], widths = dimensionsM.map(() => Array(8).fill(0.25));
const jets = [{
  profile:{elementId:"T",connectorId:"N",typeId:"device",manufacturer:"Synthetic",product:"Outlet",
    source:"Test table",minM3s:0.1,maxM3s:0.3,jets:[{fraction:1,localDirection:[0,-1,0.25],effectiveAreaM2:0.25/Math.hypot(1,0.25)}]},
  rotationDeg:90,observationSource:"Test measurements",
  outlets:[{portId:"jet",turbulenceIntensity:0.05,lengthScaleM:0.035,observations:[
    {distanceM:0.5,axialMps:1},{distanceM:1.0,axialMps:0.5},
  ]}],
}];

test("turbulent supply preserves mass, transverse momentum, provenance and both transport equations", () => {
  const {k,epsilon} = inletTurbulence({velocityMps:[3,4,0],turbulenceIntensity:0.1,lengthScaleM:0.05});
  assert.equal(k,0.375);
  assert.ok(Math.abs(epsilon-0.09**0.75*0.375**1.5/0.05)<1e-12);
  const {ports,rans} = compileJets(jets,compilePorts(terminals,dimensionsM,widths),widths,293);
  const [x,y,z] = ports[0].velocityMps;
  assert.ok(Math.abs(x*(1+1/300)-1)<1e-10 && Math.abs(y)<1e-10 && Math.abs(z-0.25*x)<1e-10);
  assert.match(rans.files["0/k"],/kqRWallFunction/);
  assert.match(rans.files["0/epsilon"],/epsilonWallFunction/);
  assert.match(rans.files["0/alphat"],/compressible::alphatWallFunction/);
  assert.match(rans.files["constant/momentumTransport"],/realizableKE/);
  const samples = Array.from({length:512},(_,i) => {
    const distance = ((i%8)+0.5)*0.25*Math.hypot(1,0.25);
    return ports[0].jet.direction.map(v => v*(1.5-distance));
  });
  const result = jetComparison(ports,samples);
  assert.equal(result.passed,true);
  assert.equal(result.results[0].observationSource,"Test measurements");
  assert.equal(jetComparison(ports,samples.map(v => v.map(n => -n))).passed,false);
  assert.equal(jetComparison(ports,samples.map(v => v.map(n => 0.7*n))).passed,false);
});

test("reject incomplete profiles, impossible normal flux, out-of-room stations and arbitrary fields", () => {
  for (const change of [
    j => j.profile.jets[0].localDirection=[0,1,0],
    j => j.profile.jets[0].effectiveAreaM2=1,
    j => j.profile.source=" ",
    j => j.outlets[0].turbulenceIntensity=5,
    j => j.outlets[0].lengthScaleM=0,
    j => j.outlets[0].observations[1].distanceM=3,
    j => j.outlets[0].observations[1].distanceM=0.3,
    j => j.outlets[0].portId="out",
    j => j.solver="custom",
  ]) {
    const bad = structuredClone(jets);
    change(bad[0]);
    assert.throws(() => compileJets(bad,compilePorts(terminals,dimensionsM,widths),widths,293));
  }
});

test("native oblique supply survives a rejected trial and a warm restart", {skip:process.env.WM_PROJECT_VERSION!=="14"},async () => {
  const occupied = [{id:"seat",localM:[0.5,1,1.1]}];
  const room = await thermalRoom({dimensionsM,maxCellM:0.25,initialK:293,terminals,jets,occupied});
  try {
    const input = {durationS:1,steps:20,temperatureK:Object.fromEntries(patches.map(p => [p,293])),internalW:0};
    const first = await room.trial(input);
    assert.equal(first.jetValidation.passed,false);
    const retry = await room.trial(input);
    assert.deepEqual(retry,first);
    assert.throws(() => room.accept(first));
    room.accept(retry);
    const next = await room.trial(input);
    assert.equal(next.jetValidation.passed,true);
    assert.equal(next.start,1);
    assert.equal(next.occupied[0].id,"seat");
    assert.ok(next.occupied[0].speedMps>0);
    assert.ok(Math.abs(next.ventilation.records[0].massKg+0.3)<1e-6);
    assert.ok(next.jetValidation.results[0].samples[0].predictedMps>0);
  } finally {
    await room.dispose();
  }
});

test("a non-decaying field cannot pass the free-jet check",async () => {
  const {measureRoundJet} = await import("./round-jet.mjs");
  assert.throws(() => measureRoundJet(Array(5400).fill([15,0,0])),/half-width/);
});

test("isothermal round jet at Re 100,000 matches published decay and spread",
  {skip:process.env.WM_PROJECT_VERSION!=="14"},async () => {
    const {roundJetBenchmark} = await import("./round-jet.mjs");
    const reference = await roundJetBenchmark();
    assert.ok(Math.abs(reference.decay-5.8)<1.16 && Math.abs(reference.spread-0.094)<0.0188);
    console.log(reference);
  });

test("a partial solve cannot reuse turbulence evidence from a previous timestep",() => {
  const log = "Selecting RAS turbulence model realizableKE\nTime = 1s\n"+
    "Solving for k, Initial residual = 0.1, Final residual = 0.001, No Iterations 2\n"+
    "Solving for epsilon, Initial residual = 0.2, Final residual = 0.002, No Iterations 2";
  verifyRans(log);
  assert.throws(() => verifyRans(log+"\nTime = 2s\n"));
  assert.throws(() => verifyRans(log.replace("0.002","NaN")));
  const correction = log.slice(log.indexOf("Solving for k"));
  verifyRans(log+"\n"+correction);
  assert.throws(() => verifyRans(log+"\n"+correction.replace("0.001","NaN")));
  assert.throws(() => verifyRans(log+"\n"+correction.replace("0.002","-1")));
  assert.throws(() => verifyRans(log+"\nSolving for k, Initial residual = 0.1, Final residual = "));
  assert.throws(() => verifyRans(log.replace("realizableKE","realizableKEOther")));
});

test("one connector may split over distinct ports with opposite transverse momentum",() => {
  const [supply,extract] = terminals;
  const ports = compilePorts([
    {...supply,id:"left",flowM3s:0.125,toM:[1,1.25]},
    {...supply,id:"right",flowM3s:0.125,fromM:[1,0.75]},
    extract,
  ],dimensionsM,widths);
  const [study] = structuredClone(jets);
  study.rotationDeg = 0;
  study.profile.jets = [-1,1].map(y => ({
    fraction:0.5,localDirection:[1,y,0],effectiveAreaM2:0.125/Math.SQRT2,
  }));
  study.outlets = ["left","right"].map(portId => ({...study.outlets[0],portId}));
  const {ports:[left,right]} = compileJets([study],ports,widths,292);
  assert.deepEqual(left.velocityMps,[1,-1,0]);
  assert.deepEqual(right.velocityMps,[1,1,0]);
  study.outlets[1].portId = "left";
  assert.throws(() => compileJets([study],ports,widths,292),/every supply/);
});
