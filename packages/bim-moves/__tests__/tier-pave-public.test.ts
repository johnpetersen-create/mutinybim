/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { checkDeclaredTierWitness, paveTier, tierPoseAt } from "../src";
import { towerCrane } from "../src/geometry/tier-pave-templates";

it("exposes the explicit frame-tree solver, bound receipt checker and preview through the optional Moves package", () => {
  const f = towerCrane();
  const answer = paveTier(f);
  expect(answer.verdict).toBe("clear");
  expect(checkDeclaredTierWitness(JSON.parse(JSON.stringify(answer.witness)), f)).toEqual({
    status: "ok", summary: answer.witness.obstacles.summary,
  });
  expect(checkDeclaredTierWitness(answer.witness, towerCrane({ roof: 6.4 }))).toMatchObject({ status: "rejected", reason: "stale" });
  expect(checkDeclaredTierWitness(answer.witness, undefined as never)).toMatchObject({ status: "rejected", reason: "receiving fixture required" });
  expect(tierPoseAt(f, [0, 720, 4])).not.toBeNull();
});

it("binds a receipt to exactly the declared frame fields even when the fixture also has a label", () => {
  const fixture = { ...towerCrane(), label: "demo" };
  const witness = JSON.parse(JSON.stringify(paveTier(fixture).witness));
  expect(checkDeclaredTierWitness(witness, fixture)).toMatchObject({ status: "ok" });
  expect(checkDeclaredTierWitness(witness, { ...fixture, maxDepth: fixture.maxDepth + 1 })).toMatchObject({ status: "rejected", reason: "stale" });
});

it("rejects a malformed travel declaration at the public reader", () => {
  const fixture = towerCrane();
  const { witness } = paveTier(fixture);
  expect(witness.storedDigest).toMatch(/^sha384:[0-9a-f]{96}$/);
  const malformed = { ...witness, travel: { ...witness.travel, maxDepth: "1" } };
  expect(checkDeclaredTierWitness(malformed, fixture)).toEqual({ status: "rejected", reason: "schema" });
});

it("rejects an obstacle accessor before reading the driven motion", () => {
  const fixture = towerCrane();
  const { witness } = paveTier(fixture);
  const proof = jest.fn(() => witness.obstacles.proof);
  const obstacles = Object.defineProperty({ ...witness.obstacles }, "proof", { get: proof, enumerable: true });
  expect(checkDeclaredTierWitness({ ...witness, obstacles }, fixture)).toMatchObject({ status: "rejected" });
  expect(proof).not.toHaveBeenCalled();
});
