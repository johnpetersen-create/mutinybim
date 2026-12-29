// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { builtinPartType, validateModel, type ModelState } from "@permitzip/bim-kernel";
import { serverProtocol } from "@permitzip/bim-sync";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import straightDrop from "../examples/water-straight-drop";
import review from "../examples/cold-water-taps";
import { resolveValues, runScript, sliceModel } from "../src";

installFirstPartyAddOns();

// Two connected cold supplies, 1,000 mm apart. Both enter a straight main.
// For the header control that same piece already branches from one upstream tee.
function pair(kind: "separate rooms" | "header" | "valved header" | "valve" | "same room" | "no room" = "same room") {
  const m = twoLevels("tap-review");
  const room = (id: string, l: number, r: number) => ({
    spaceId: id, levelId: "L1", number: id, name: "Washroom",
    outline: [{ x: l, y: 0 }, { x: r, y: 0 }, { x: r, y: 4000 }, { x: l, y: 4000 }],
  });
  if (kind !== "no room") m.ok({ type: "create_space", spaces: kind === "separate rooms" ? [room("A", 0, 2500), room("B", 2500, 5000)] : [room("A", 0, 5000)] });
  const pipe = {
    levelId: "L1", system: { id: "water", name: "Cold", kind: "domestic_cold_water" },
    domain: "pipe", size: { shape: "pipe", nominalMm: 25.4, material: "copper" }, elevationMm: 2500,
  };
  const header = kind === "header" || kind === "valved header";
  if (header) m.ok({ type: "route_run", ...pipe, idPrefix: "main", points: [{ x: 0, y: 0 }, { x: 0, y: 5000 }] });
  m.ok({ type: "route_run", ...pipe, idPrefix: "feed",
    ...(header ? { from: { kind: "run_branch", segmentId: "main-s1" } } : {}),
    points: kind === "valved header"
      ? [{ x: 0, y: 1000 }, { x: 1000, y: 1000 }, { x: 1000, y: 3000 }, { x: 5000, y: 3000 }]
      : [{ x: 0, y: 3000 }, { x: 5000, y: 3000 }] });
  if (kind === "valved header") m.ok({ type: "place_run_accessory", accessoryId: "stop", segmentId: "feed-s1", atMm: 500, family: "pipe.valve.ball" });
  const typeId = "builtin:lavatory-wall@1";
  for (const [partId, x] of [["left", 2000], ["right", 3000]] as const) {
    m.ok({ type: "place_part", levelId: "L1", partId, typeId, partType: builtinPartType(typeId)?.definition, mark: partId, position: { x, y: 1200 } });
    m.ok({ type: "route_run", ...pipe, idPrefix: partId, size: { ...pipe.size, nominalMm: 12.7 },
      from: { kind: "run_branch", segmentId: kind === "valved header" ? "feed-s3" : "feed-s1" },
      points: [{ x: x + 100, y: 3000 }, { x: x + 100, y: 1600 }, { x: x + 100, y: 1600, elevationMm: 34 * 25.4 - 150 }],
      to: { kind: "part", partId, connectorId: "cw" } });
  }
  if (kind === "valve") m.ok({ type: "place_run_accessory", accessoryId: "stop", segmentId: "left-s1", atMm: 500, family: "pipe.valve.ball" });
  expect(validateModel(m.head)).toEqual([]);
  return m.head;
}

async function hits(model: ModelState, values: Record<string, string> = {}) {
  const result = await runScript(review, {
    slice: sliceModel(model, review.manifest.reads, [], serverProtocol().features), values: resolveValues(review.manifest, values), scriptHash: "cold-water-taps",
  });
  expect(result).toMatchObject({ kind: "edits", batches: [] });
  return result.report?.find(row => row.label === "Review cold water taps")?.value;
}

it("names the two independent takeoffs, main and fixtures without editing", async () => {
  const model = pair();
  const baseline = await runScript(straightDrop, {
    slice: sliceModel(model, straightDrop.manifest.reads, [], serverProtocol().features), values: {}, scriptHash: "water-straight-drop",
  });
  expect(baseline.report?.find(row => row.label === "Review for a straight water drop")?.value).toEqual([]);
  expect(await hits(model)).toEqual([expect.objectContaining({
    main: "feed-s1", space: "A", fixtures: ["left", "right"], taps: ["left-f3", "right-f3"], spacingMm: 1000,
  })]);
});
it.each(["header", "valved header", "separate rooms", "valve", "no room"] as const)("leaves the %s control alone", async kind => {
  expect(await hits(pair(kind))).toEqual([]);
});
it("lets the operator preserve a dedicated supply by fixture or type", async () => {
  const model = pair();
  expect(await hits(model, { exempt: "left" })).toEqual([]);
  expect(await hits(model, { exempt: "builtin:lavatory-wall@1" })).toEqual([]);
});
