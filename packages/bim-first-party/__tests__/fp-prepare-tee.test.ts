/** @jest-environment node */
import { canonicalJson } from "@permitzip/bim-kernel";
import { WHOLE_MODEL_READ_SCOPE as full } from "@permitzip/bim-kernel/packs";
import { FP_PREPARE_TEE } from "../src/fp-schedule";
import { applyCommand, fixture, run } from "./fp-fixture";

test("tee preparation refuses partial, ambiguous or unsafe requests before any placement", () => {
  const m = fixture(1000);
  const before = canonicalJson(m);
  const spec = {systemId:"s",teeId:"tee-b-f1",mainK:0,branchK:100,source:"Synthetic pair"};
  let calls = 0;
  for (const bad of [{...spec,mainK:NaN},{...spec,branchK:101},{...spec,mainK:-1},{...spec,source:" "},
    {...spec,teeId:"fp-s1"},{...spec,unknown:true},{...spec,get source(){ calls++;return "unsafe"; }}]) {
    expect(FP_PREPARE_TEE.run(m,bad,full)).toHaveProperty("refused");
  }
  expect(calls).toBe(0);
  for (const missing of ["service_link","load_point"]) {
    expect(FP_PREPARE_TEE.run(m,spec,{complete:true,holdsAll:k=>k!==missing})).toHaveProperty("refused",expect.stringMatching(/^INCOMPLETE_SCOPE/));
  }
  expect(FP_PREPARE_TEE.run({...m,storedFlows:new Set()},spec,full)).toHaveProperty("refused");
  const result = FP_PREPARE_TEE.run(m,spec,full);
  if (!("command" in result)) throw Error(result.refused);
  expect(canonicalJson(m)).toBe(before);
  const saved = applyCommand(m,result.command);
  expect(run(saved)).toHaveProperty("receipt");
  expect(FP_PREPARE_TEE.run(saved,spec,full)).toHaveProperty("refused");
});
