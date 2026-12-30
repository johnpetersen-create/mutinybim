// SPDX-License-Identifier: Apache-2.0
import { tracerPassageCells, matchPassages, tracerPassagesSchema, encodeTracerRuns, matchesTracerVolume, tracerBand, tracerVolumeBands } from "../src/tracer-volume";

const volume = {
  runId: "flow", nx: 2, ny: 2, nz: 2, x0Mm: 0, y0Mm: 0, z0Mm: 500, dxMm: 300, dyMm: 300, dzMm: 200,
  sourceCell: 0, outletCells: [7], mask: "ICAAID", frames: ["AG", "wAYAgAoAgAYAQA"],
};
const data = {
  runId: "flow", sourceColumn: 0, sourceRow: 0, x0Mm: 0, y0Mm: 0, zMm: 500, dxMm: 300, dyMm: 300,
  playback: { outlets: [{ label: "Exit" }], volume, frames: [
    { rows: [[0, 0], [0, null]] }, { rows: [[1.2, 0.03], [0.1, null]] },
  ] },
};

it("decodes X-fastest, skips solids and checks the recorded plane at both times", () => {
  expect(matchesTracerVolume(data)).toBe(true);
  expect([...tracerVolumeBands(volume, 1)]).toEqual([6, 3, 4, 0, 5, 4, 3, 2]);
  expect([0, .0001, .001, .01, .05, .2, 1, 5].map(tracerBand)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
  expect(matchesTracerVolume({ ...data, zMm: 600 })).toBe(false);
  expect(matchesTracerVolume({ ...data, zMm: 700 })).toBe(false);
  expect(() => tracerVolumeBands(volume, 2)).toThrow();
  expect(encodeTracerRuns(Array.from({ length: 513 }, () => 1))).toBe("P/IA");
});

it.each([
  { runId: "elsewhere" }, { nx: 256, ny: 256, nz: 256 }, { sourceCell: 3 }, { outletCells: [3] },
  { mask: "IH" }, { mask: "IC!!ID" }, { frames: ["AG"] }, { frames: ["AG", "AG"] },
  { frames: ["AH", volume.frames[1]!] }, { frames: ["A", volume.frames[1]!] },
])("refuses damaged or mismatched volume %j", change => {
  expect(matchesTracerVolume({ ...data, playback: { ...data.playback, volume: { ...volume, ...change } } })).toBe(false);
});

it("refuses non-numeric or out-of-range bands before packing a run", () => {
  for (const band of ["1", null, undefined, NaN, Infinity, 0.25, -1, 8]) {
    expect(() => Reflect.apply(encodeTracerRuns, null, [[1, 1, band]])).toThrow("integer bands");
  }
});

it("counts each exit once and never credits a station before mass passes its upstream exit", () => {
  const station = { label: "Fan", pointMm: [2200, 0, 0] as [number, number, number], upstream: [0], passedFractions: [0, .41] };
  const accepts = (stations: typeof station[]) => matchesTracerVolume({ ...data, playback: { ...data.playback,
    outlets: [{ label: "Exit", removedFractions: [0, .5] }],
    volume: { ...volume, downstream: { method: "Test", watchedIds: ["unit"], stations } },
  } });
  expect(accepts([station])).toBe(true);
  expect(accepts([{ ...station, passedFractions: [0, .51] }])).toBe(false);
  expect(accepts([{ ...station, upstream: [1] }])).toBe(false);
  expect(accepts([{ ...station, upstream: [0, 0] }])).toBe(false);
  expect(accepts([{ ...station, passedFractions: [0] }])).toBe(false);
  expect(accepts([station, { ...station, label: "Second" }])).toBe(false);
});

it("ties every route cell to its actual sample time and keeps its position during filtering", () => {
  const cell = { centerMm: [1, 2, 3], axis: [0, 1, 0], diameterMm: 152, lengthMm: 250 };
  const p = tracerPassagesSchema.parse({ runId: "flow", method: "Test", watchedIds: ["fan"],
    routes: [{ label: "A", cells: [cell] }, { label: "B", cells: [{ ...cell, centerMm: [1, 252, 3] }] }],
    frames: [{ seconds: 0, bands: "AB" }, { seconds: .5, bands: encodeTracerRuns([2, 7]) }] });
  const times = [{ seconds: 0 }, { seconds: .5 }];
  expect(matchPassages(p, "flow", times)).toBe(true);
  expect(tracerPassageCells(p, 1, 1).map(c => c.band)).toEqual([2, 7]);
  expect(tracerPassageCells(p, 1, 5).map(c => c.band)).toEqual([0, 7]);
  expect(tracerPassageCells(p, 1, 1, "A").map(c => c.band)).toEqual([2, 0]);
  expect(matchPassages(p, "stale", times)).toBe(false);
  expect(matchPassages(p, "flow", [times[0]!, { seconds: 1 }])).toBe(false);
  expect(matchPassages({ ...p, routes: [p.routes[0]!, p.routes[0]!] }, "flow", times)).toBe(false);
  for (const bands of ["//", "AA", "!!", "ABC"]) {
    expect(matchPassages({ ...p, frames: [p.frames[0]!, { seconds: .5, bands }] }, "flow", times)).toBe(false);
  }
  expect(tracerPassagesSchema.safeParse({ ...p, routes: [{ label: "A", cells: [{ ...cell, axis: [0, 0, 0] }] }] }).success).toBe(false);
});
