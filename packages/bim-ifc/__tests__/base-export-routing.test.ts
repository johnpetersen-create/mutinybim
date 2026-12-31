/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, type ModelState } from "@permitzip/bim-kernel";
import { exportIfcOntoBase } from "../src";
import { bytesOfText, textOfBytes } from "../src/step-patch";
import { duct, fitting, nearEndTap, rectDuct } from "./fitting-kinds-fixtures";
import { hostModel } from "./i9-fixtures";
import { importInto } from "./record-fixtures";
import { join, start } from "./revit-mep-fixtures";

beforeAll(() => installFirstPartyAddOns());

function twoTaps() {
  const t = start();
  const trunk = rectDuct(t, "Trunk", 0, 4000, 0, 3150, 600, 300, 4);
  for (const [i, x] of [1500, 1900].entries()) {
    const branch = duct(t, "Branch", [x, 350, 3210], [x, 1500, 3210], 75);
    const tap = fitting(t, "Takeoff", [x - 100, 300, 3110], [x + 100, 350, 3310], 2);
    join(t, trunk.ports[i + 2]!, tap.ports[0]!);
    join(t, tap.ports[1]!, branch.ports[0]!);
  }
  return t;
}

function shortRun() {
  const t = start();
  duct(t, "Short", [0, 0, 3000], [120, 0, 3000], 50);
  return t;
}

it.each([
  { make: nearEndTap, limits: { tapEndClearanceMm: 40 }, taps: 1, runs: 2 },
  { make: twoTaps, limits: { minTapSpacingMm: 350 }, taps: 2, runs: 3 },
  { make: nearEndTap, limits: { tapEndClearanceMm: 0, minTapSpacingMm: 0, minStraightMm: 0 }, taps: 1, runs: 2 },
  { make: shortRun, limits: { minStraightMm: 100 }, taps: 0, runs: 1 },
])("replays the import's routing limits after a settings change: $limits", ({ make, limits, taps, runs }) => {
  const text = make().text();
  const { model, read } = importInto({ ...hostModel(), settings: { ...DEFAULT_SETTINGS, ...limits } }, text);
  expect(read).toMatchObject(limits);
  const elements = Object.values(model.elements);
  expect(elements.filter((e) => e.kind === "run_fitting")).toHaveLength(taps);
  expect(elements.filter((e) => e.kind === "run_segment")).toHaveLength(runs);
  const saved = JSON.parse(JSON.stringify({ ...model, settings: DEFAULT_SETTINGS })) as ModelState;
  const result = exportIfcOntoBase({ model: saved, base: bytesOfText(text) });
  expect(textOfBytes(result.bytes)).toBe(text);
  expect(result.report.missing).toEqual([]);
});

it("keeps an originally refused tap linked even after the end clearance is relaxed", () => {
  const text = nearEndTap().text();
  const { model, read } = importInto(hostModel(), text);
  expect(read).not.toHaveProperty("tapEndClearanceMm");
  expect(Object.values(model.elements).some((e) => e.kind === "run_fitting")).toBe(false);
  const current = { ...model, settings: { ...DEFAULT_SETTINGS, tapEndClearanceMm: 0 } };
  const result = exportIfcOntoBase({ model: current, base: bytesOfText(text) });
  expect(textOfBytes(result.bytes)).toBe(text);
  expect(result.report.missing).toEqual([]);
});
