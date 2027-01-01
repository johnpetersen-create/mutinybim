// SPDX-License-Identifier: Apache-2.0
import assert from "node:assert/strict";
import test from "node:test";
import { examineExchange } from "./surface-exchange.mjs";
const spec = { stepId: "s1", iterations: 30, relaxation: 0.5, toleranceK: 1e-5, toleranceW: 1e-4, maxResidualW: 1e-6,
  timeoutMs: 2000, surfaces: [{ id: "wall", areaM2: 2, temperatureK: 310 }] };
// Analytic two-resistance fixture. q = 2(T - 290), T = 310 - q/2.
const trialAir = async ({stepId,surfaces}) => ({ stepId, advanced: false,
  surfaces: [{ id: "wall", faces: [0.5,1.5].map(areaM2 => ({ areaM2, toAirWm2: surfaces[0].temperatureK - 290 })) }] });
const trialEnvelope = async ({stepId,replaceConvection}) => ({ stepId, advanced: false, surfaces: [
  { id: "wall", replaced: true, appliedToSolidW: replaceConvection[0].toSolidW, temperatureK: 310 + replaceConvection[0].toSolidW / 2 },
] });
test("solves the heated face interface without claiming qualification", async () => {
  const r = await examineExchange(spec,{ trialAir,trialEnvelope });
  assert.deepEqual(r.surfaces,[{ id: "wall", temperatureK: 300, toAirW: 20 }]);
  assert.equal(r.qualified,false);
});
test("reverts on missing hooks, inconsistent geometry, timeout or oscillation", async () => {
  assert.equal((await examineExchange(spec,{})).mode,"one-way");
  const oscillation = await examineExchange({ ...spec, relaxation: 1 },{ trialAir,trialEnvelope });
  assert.equal(oscillation.mode,"one-way");
  assert.equal(oscillation.failureCode,"trial-limit");
  assert.match((await examineExchange({ ...spec, surfaces: [{ ...spec.surfaces[0],areaM2: 3 }] },{ trialAir,trialEnvelope })).reason,/area/);
  const timeout = await examineExchange({ ...spec, timeoutMs: 10 },{ trialAir: () => new Promise(() => {}),trialEnvelope });
  assert.match(timeout.reason,/timed out/);
  assert.equal(timeout.failureCode,"interval-timeout");
});

test("a missing CFD face cannot disappear from the area check", async () => {
  const sparse = async input => {
    const result = await trialAir(input);
    result.surfaces[0].faces.length++;
    return result;
  };
  const r = await examineExchange(spec, { trialAir: sparse, trialEnvelope });
  assert.equal(r.mode, "one-way");
  assert.match(r.reason, /Invalid CFD face/);
});

test("discard an adapter reply after the deadline even before the timer can run", async () => {
  const slow = input => {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    return trialAir(input);
  };
  const r = await examineExchange({ ...spec, timeoutMs: 5 }, { trialAir: slow, trialEnvelope });
  assert.equal(r.mode, "one-way");
  assert.match(r.reason, /timed out/);
  assert.equal(r.failureCode,"interval-timeout");
});

test("never publish nonfinite heat balances", async () => {
  const hot = async input => {
    const result = await trialAir(input);
    for (const face of result.surfaces[0].faces) face.toAirWm2 = 5e307;
    return result;
  };
  const envelope = async input => {
    const result = await trialEnvelope(input);
    result.surfaces[0].temperatureK = 310;
    result.surfaces[0].appliedToSolidW = 1e308;
    return result;
  };
  const r = await examineExchange(spec, { trialAir: hot, trialEnvelope: envelope });
  assert.equal(r.mode, "one-way");
  assert.match(r.reason, /balance/);
  assert.equal(r.history, undefined);
});

test("bounded Aitken relaxation settles a stiff wall without relaxing either test",async ()=>{
  // q = 2(T - 290), T = 310 - 2q. Fixed point 294 K, 8 W.
  const wall = async input=>{
    const result = await trialEnvelope(input);
    const surface = result.surfaces[0];
    surface.temperatureK = 310+2*surface.appliedToSolidW;
    return result;
  };
  const request = {...spec,iterations:8,relaxation:0.8};
  const adapters = {trialAir,trialEnvelope:wall};
  const fixed = await examineExchange(request,adapters);
  assert.equal(fixed.mode,"one-way");
  const solved = await examineExchange({...request,adaptiveRelaxation:true},adapters);
  assert.equal(solved.mode,"interface-test");
  assert.ok(Math.abs(solved.surfaces[0].temperatureK-294)<1e-6);
  assert.ok(Math.abs(solved.surfaces[0].toAirW-8)<1e-6);
  const last = solved.history.at(-1);
  assert.ok(last.deltaK<=request.toleranceK && last.deltaW<=request.toleranceW);
  const blocked = await examineExchange({...request,adaptiveRelaxation:true},{...adapters,converged:()=>false});
  assert.equal(blocked.mode,"one-way");
});
