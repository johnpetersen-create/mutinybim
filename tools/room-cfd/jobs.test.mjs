// SPDX-License-Identifier: Apache-2.0
import assert from "node:assert/strict";
import test from "node:test";
import { createBoxQueue } from "./jobs.mjs";

const prepare = revision => ({ inputFingerprint: revision, input: { spaceId: "r" }, counts: [1,1,1] });
const answer = { spaceId: "r", counts: [1,1,1], vectors: [[1,0,0]], warning: "Sample" };
test("admit only approved inputs and discard late or outdated results", async () => {
  let revision = "a";
  const current = () => revision;
  const submit = createBoxQueue(async () => answer,prepare);
  assert.throws(() => submit(current,{},"b"), /Review/);
  const job = submit(current,{},"a");
  assert.equal(job.read().status,"queued");
  assert.equal((await job.done).status,"succeeded");
  revision = "b";
  assert.equal(job.read().status,"stale");
  assert.equal(job.read().metrics,undefined);
  const late = createBoxQueue(async () => { revision = "c"; return answer; }, prepare)(current,{},"b");
  assert.equal((await late.done).status,"stale");
  assert.equal(late.read().metrics,undefined);
});
test("cancel queued work and refuse bad output without blocking the next case", async () => {
  const submit = createBoxQueue(async () => ({ ...answer, vectors: [] }),prepare);
  const first = submit(() => "a",{},"a");
  first.cancel();
  const second = submit(() => "a",{},"a");
  assert.equal((await first.done).error,"Cancelled");
  assert.match((await second.done).error,/mismatched/);
});

test("refuse missing cells and incomplete velocity triples", async () => {
  for (const vectors of [new Array(1), [new Array(3)]]) {
    const submit = createBoxQueue(async () => ({ ...answer, vectors }), prepare);
    assert.equal((await submit(() => "a", {}, "a").done).status, "failed");
  }
});

test("retain only the reviewed snapshot of a returned field", async () => {
  const result = structuredClone(answer);
  const job = createBoxQueue(async () => result, prepare)(() => "a", {}, "a");
  assert.equal((await job.done).status, "succeeded");
  result.vectors[0][0] = 99;
  assert.deepEqual(job.read().metrics.vectors, [[1, 0, 0]]);
});

test("do not attach a shifted velocity field to the approved room", async () => {
  const originM = [0, 2, 1];
  const dimensionsM = [2, 3, 4];
  const plan = () => ({ ...prepare("a"), input: { spaceId: "r", originM, dimensionsM } });
  const solve = async () => ({ ...answer, originM: [2, 2, 1], dimensionsM });
  const job = createBoxQueue(solve, plan)(() => "a", {}, "a");
  assert.equal((await job.done).status, "failed");
});
