/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { checkDeclaredHeldTrackWitness, proveHeldTrack, type HeldTrackInput } from "../src";
const fixture: HeldTrackInput = {
  range: [0, 1], radiusMm: 40, pinRadiusMm: 5, slotHalfLengthMm: 50, slotHalfWidthMm: 6,
  strokeMm: [-1, 41], preloadN: 12, rateNPerMm: 0.2, maxReturnTorqueNm: 0.7, maxDepth: 8,
};

it("exports a bound declared Scotch-yoke proof from the optional Moves package", () => {
  const receipt = proveHeldTrack(fixture);
  expect(checkDeclaredHeldTrackWitness(JSON.parse(JSON.stringify(receipt)), fixture)).toEqual({ ok: true, verdict: "met", checkedRange: [0, 1] });
  expect(checkDeclaredHeldTrackWitness(receipt, { ...fixture, slotHalfLengthMm: 40 })).toEqual({ ok: false, reason: "stale" });
  expect(checkDeclaredHeldTrackWitness(receipt, undefined as never)).toEqual({ ok: false, reason: "receiving fixture required" });
});

it("rejects malformed stored intervals at the public reader", () => {
  const witness = proveHeldTrack(fixture);
  expect(witness.storedDigest).toMatch(/^sha384:[0-9a-f]{96}$/);
  const malformed = { ...witness, travel: { ...witness.travel, verifiedRange: ["0", 1] } };
  expect(checkDeclaredHeldTrackWitness(malformed, fixture)).toEqual({ ok: false, reason: "shape" });
});

it("rejects a travel accessor before parsing the held track", () => {
  const receipt = proveHeldTrack(fixture);
  const input = jest.fn(() => receipt.travel.input);
  const travel = Object.defineProperty({ ...receipt.travel }, "input", { get: input, enumerable: true });
  expect(checkDeclaredHeldTrackWitness({ ...receipt, travel }, fixture)).toEqual({ ok: false, reason: "shape" });
  expect(input).not.toHaveBeenCalled();
});
