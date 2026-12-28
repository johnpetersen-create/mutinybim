// SPDX-License-Identifier: Apache-2.0
import { dockLevellerFixture } from "../src/geometry/dock-leveller";
import { readDockLeveller, solveDockLeveller } from "../src/index";

const fixture = dockLevellerFixture();
const receipt = solveDockLeveller(fixture);
const copy = <T>(v: T): T => JSON.parse(JSON.stringify(v));

test("a valid receipt is not evidence for an unprovided authored question", () => {
  expect(readDockLeveller(copy(receipt))).toMatchObject({ status: "unbound" });
  expect(readDockLeveller(copy(receipt), fixture)).toMatchObject({ status: "ok" });
});

test("reject a fixture accessor without executing it", () => {
  const f = dockLevellerFixture();
  let gets = 0;
  Object.defineProperty(f, "liftDeg", { enumerable: true, get() { gets++; return 12; } });
  expect(() => solveDockLeveller(f)).toThrow();
  expect(gets).toBe(0);
});

test("reject hidden claims before replay or sealing", () => {
  const altered = copy(receipt);
  Object.defineProperty(altered.native.walk, "actuatorOverride", { value: 1 });
  expect(readDockLeveller(altered, fixture)).toMatchObject({ status: "rejected" });
});

// Both authored and receipt inputs use the native plain-data boundary.
test("a receipt accessor and alternate authored fixture cannot certify a transfer", () => {
  const w = copy(receipt);
  let reads = 0;
  Object.defineProperty(w.native, "transfer", { enumerable: true, get() { reads++; return receipt.native.transfer; } });
  expect(readDockLeveller(w, fixture).status).toBe("rejected");
  expect(reads).toBe(0);
  expect(readDockLeveller(copy(receipt), dockLevellerFixture({ anchorChartEnd: 1.5 })).status).toBe("rejected");
});

test("accept envelope metadata but still check the complete stored proof", () => {
  const extra = { ...copy(receipt), generation: 2, verdict: "short" };
  expect(readDockLeveller(extra, fixture)).toEqual(readDockLeveller(receipt, fixture));
  const changedProof = { ...extra, native: { ...extra.native, generation: 2 } };
  expect(readDockLeveller(changedProof, fixture)).toMatchObject({ status: "rejected", reason: "Error: receipt digest" });
});

test("reject envelope, fixture and native receipt shapes before interpreting proof", () => {
  for (const invalid of [null, [], {},
    { ...receipt, fixture: { ...fixture, depth: "6" } },
    { ...receipt, fixture: { ...fixture, pivotMu: [.2, .1] } },
    { ...receipt, fixture: { ...fixture, extra: 0 } },
    { ...receipt, answer: [] },
    { ...receipt, native: { walk: receipt.native.walk } },
    { ...receipt, native: { walk: [], transfer: null } },
    { ...receipt, declaredDigest: "fake" }]) {
    expect(readDockLeveller(invalid, fixture)).toMatchObject({ status: "rejected", reason: "Error: receipt shape" });
  }
  expect(() => solveDockLeveller({ ...fixture, depth: 6.5 })).toThrow();
  expect(() => solveDockLeveller({ ...fixture, springNmRad: [1130, 1100] })).toThrow();
});
