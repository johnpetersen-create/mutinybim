// SPDX-License-Identifier: Apache-2.0
import { rackHeatBalance, type RackHeatBalanceSpec } from "../src/gains/rack-heat-balance";

const rack: RackHeatBalanceSpec = {
  rackId: "RACK-1", source: "synthetic", interval: "peak", compressorW: 4000, condenserTo: "outdoors", roomId: "store",
  cases: [{ id: "CASE-A", roomId: "store", loadW: 6000 }, { id: "CASE-B", roomId: "store", loadW: 4000 }],
};

it("gives off what the cases take in plus the compressor input", () => {
  expect(rackHeatBalance(rack)).toMatchObject({ caseLoadW: 10000, rejectedW: 14000, roomGainW: -10000, missing: [] });
  expect(rackHeatBalance({ ...rack, condenserTo: "plant", roomId: "plant" }).roomGainW).toBe(14000);
  expect(rackHeatBalance({ ...rack, roomId: "office" }).roomGainW).toBe(0);
});

it("leaves the room only the compressor input when the condenser is in with the cases", () => {
  expect(rackHeatBalance({ ...rack, condenserTo: "store" }).roomGainW).toBe(4000);
});

it("counts a casing loss once, and every watt ends up somewhere", () => {
  const spec: RackHeatBalanceSpec = { ...rack, casing: { watts: 500, roomId: "plant" } };
  expect(rackHeatBalance(spec).rejectedW).toBe(13500);
  const total = ["store", "plant", "outdoors"].reduce((sum, roomId) => sum + (rackHeatBalance({ ...spec, roomId }).roomGainW ?? NaN), 0);
  expect(total).toBe(rack.compressorW);
});

it("says the room gain isn't known without a condenser location, and never 0", () => {
  const { condenserTo: _gone, ...unplaced } = rack;
  for (const roomId of ["store", "office"]) {
    expect(rackHeatBalance({ ...unplaced, roomId })).toMatchObject({ rejectedW: 14000, condenserTo: null, roomGainW: null, missing: [expect.stringMatching(/condenser/)] });
  }
});

it("refuses a point that can't be balanced", () => {
  const bad: Partial<RackHeatBalanceSpec>[] = [
    { compressorW: 0 }, { compressorW: NaN }, { cases: [] }, { cases: [{ id: "A", roomId: "store", loadW: -1 }] },
    { cases: [{ id: "A", roomId: "store", loadW: 1 }, { id: "A", roomId: "store", loadW: 1 }] },
    { casing: { watts: 4001, roomId: "plant" } }, { casing: { watts: -1, roomId: "plant" } }, { condenserTo: " " }, { source: "" },
    { cases: [{ id: "A", roomId: "store", loadW: Number.MAX_VALUE }, { id: "B", roomId: "store", loadW: Number.MAX_VALUE }] },
  ];
  for (const change of bad) expect(() => rackHeatBalance({ ...rack, ...change })).toThrow();
});
