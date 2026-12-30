// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { buildViewScene, type ModelState } from "../src";
import { twoLevels } from "./a13a-fixtures";
import { sectionGridHeadXs } from "../src/annotation/grid-heads";

function section(reverse = false) {
  const m = twoLevels("section-grid-heads");
  for (const [label, x] of [["G1", 2000], ["G2", 2192], ["G3", 2384], ["G4", 7000]] as const) {
    m.ok({ type: "create_element", elementId: label, label, kind: "grid", levelId: "L1", placement: { kind: "line", start: { x, y: -2000 }, end: { x, y: 2000 } } });
  }
  m.ok({
    type: "create_view", viewId: "cut", viewType: "section", name: "Section",
    crop: { min: { x: 0, y: -500 }, max: { x: 10000, y: 5000 } },
    props: { scale: 96, section: { start: { x: reverse ? 10000 : 0, y: 0 }, end: { x: reverse ? 0 : 10000, y: 0 }, direction: 1, depthMm: 1000 } },
  });
  return m;
}

const drawn = (model: ModelState) => buildViewScene(model, "cut").scene.primitives;
const heads = (model: ModelState) => drawn(model).flatMap(p => p.kind === "text" && /^G\d$/.test(p.text) ? [{ x: p.at.x, text: p.text }] : []).sort((a, b) => a.x - b.x);

it.each([false, true])("separates section heads in paper order and keeps true grid shafts (reverse %s)", reverse => {
  const m = section(reverse);
  const row = heads(m.head);
  const labels = ["G1", "G2", "G3", "G4"];
  expect(row.map(h => h.text)).toEqual(reverse ? labels.reverse() : labels);
  for (let i = 1; i < row.length; ++i) expect(row[i]!.x - row[i - 1]!.x).toBeGreaterThanOrEqual(8.4 - 1e-6);
  const axes = drawn(m.head).flatMap(p => p.kind === "line" && p.dash?.[0] === 6 && p.a.x === p.b.x ? [p.a.x] : []).sort((a, b) => a - b);
  expect(axes).toHaveLength(4);
  const sorted = reverse ? axes.reverse() : axes;
  expect(Math.abs(sorted[1]! - sorted[0]!)).toBeCloseTo(2);
  expect(row.find(h => h.text === "G4")!.x).toBeCloseTo(sorted[3]!);
  m.ok({ type: "set_view_properties", viewId: "cut", props: { hiddenElementIds: ["G2", "G3"] } });
  const remaining = heads(m.head);
  expect(remaining).toHaveLength(2);
  expect(remaining.find(h => h.text === "G1")!.x).toBeCloseTo(sorted[0]!);
});

it("keeps both crossings of an arc independent of the nearby straight grids", () => {
  const m = section();
  m.ok({ type: "create_element", elementId: "arc", label: "G5", kind: "grid", levelId: "L1", placement: { kind: "arc", center: { x: 4600, y: 0 }, radiusMm: 2300, startAngleDeg: 0, sweepDeg: 360 } });
  const row = heads(m.head);
  expect(row.filter(h => h.text === "G5")).toHaveLength(2);
  for (let i = 1; i < row.length; ++i) expect(row[i]!.x - row[i - 1]!.x).toBeGreaterThanOrEqual(8.4 - 1e-6);
});

it("respects the crop, unsorted input, long names and a row too narrow to fit", () => {
  const pair = [{ x: 4, label: "B" }, { x: 2, label: "A" }];
  const normal = sectionGridHeadXs(pair, 3.8, 0, 50);
  expect(normal[1]).toBeCloseTo(3.8);
  expect(normal[0]).toBeCloseTo(12.2);
  const wide = sectionGridHeadXs([{ x: 4, label: "WEST-104" }, pair[1]!], 3.8, 0, 50);
  expect(wide[0]).toBeGreaterThan(normal[0]!);
  expect(sectionGridHeadXs(pair, 3.8, 0, 10)).toEqual([4, 2]);
});
