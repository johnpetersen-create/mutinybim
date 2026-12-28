/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { DEFAULT_SETTINGS, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { checkStraightMove, linkedMoveBounds, isMoveAnswerCurrent, type StraightMove } from "@permitzip/bim-moves";

// A rigid transfer cage moves 36 m along x and 15 m up without rotating.
// At the lintel's far face, x=18,600, its trailing edge passes when the
// centre reaches x=20,100. Top = 6,400 + 20,100 * 5/12 = 14,775 mm.
function model(soffit: number): ModelState {
  const rec = (id: string, kind: string, fields: object) =>
    ({ id, kind, version: 1, authoredRev: {}, partition: { level: "datum" }, ...fields }) as unknown as BimElement;
  const start = { x: 18300, y: -2200 }, end = { x: 18300, y: 2200 };
  const records = [
    rec("datum", "level", { name: "Datum", elevationMm: 0 }),
    rec("type", "part_type", { definition: {
      familyName: "Transfer", typeName: "Cage", category: "generic", typeParams: [], typeValues: {},
      instanceParams: [], connectors: [], symbol: [], tagFields: [], source: { kind: "builtin", libraryVersion: "1" },
      geometry: [{ kind: "box", center: [0, 0, 1200], size: [3000, 1800, 2400] }],
    } }),
    rec("cage", "part", { typeId: "type", levelId: "datum", position: { x: 0, y: 0 },
      offsetMm: 4000, rotationDeg: 0, values: {}, mark: "C" }),
    rec("lintel", "beam", { sectionName: "Rectangle", start, end, widthMm: 600, depthMm: 600,
      placement: { kind: "line", start, end, levelId: "datum", lateral: "center", vertical: "bottom",
        startOffsetMm: soffit, endOffsetMm: soffit } }),
  ];
  return { modelId: "incline", revision: 1 as ModelState["revision"], settings: DEFAULT_SETTINGS,
    elements: Object.fromEntries(records.map(e => [e.id, e])), connections: [] };
}

const slide: StraightMove = { kind: "slide", partId: "cage", localAxis: [12, 0, 5], fromMm: 0, toMm: 39000 };
const link = (...spans: [number, number, number][]) => linkedMoveBounds([{
  modelId: "steps", version: "1", elements: spans.map(([a, b, top], i) => ({
    globalId: String(i), name: "Step", ifcClass: "IfcSlab", box: [a, -900, -1000, b, 900, top] as const,
  })),
}], true);

const coarse = link([-1500, 37500, 10500]);
// At first horizontal overlap with the high step the floor of the cage
// is already at 4,000 + (18,000 − 1,500) * 5/12 = 10,875 mm.
const split = link([-1500, 18000, 3000], [18000, 37500, 10500]);

test("inclined translation counts the last touching corner in both directions", () => {
  const hit = checkStraightMove(model(14775), slide, split);
  expect(hit).toMatchObject({ state: "blocked", firstContactMm: 21775,
    contacts: [{ obstacleId: "lintel", enterMm: 21775, exitMm: 21775 }] });
  const back = checkStraightMove(model(14775), { ...slide, fromMm: 39000, toMm: 0 }, split);
  expect(back).toMatchObject({ state: "blocked", firstContactMm: 17225 });
  const raised = checkStraightMove(model(14776), slide, split);
  expect(raised).toMatchObject({ state: "clear", clearBeforeMm: 39000 });
  expect(isMoveAnswerCurrent(hit, raised)).toBe(false);
});

test("a coarser enclosure cannot witness contact or hide a known strike", () => {
  const uncertain = checkStraightMove(model(14776), slide, coarse);
  expect(uncertain).toMatchObject({ state: "not-proven", contacts: [], firstContactMm: null });
  const hit = checkStraightMove(model(14775), slide, coarse);
  expect(hit).toMatchObject({ state: "blocked", firstContactMm: null,
    contacts: [{ obstacleId: "lintel", enterMm: 21775 }] });
  const refined = checkStraightMove(model(14776), slide, split);
  expect(refined.state).toBe("clear");
  expect(isMoveAnswerCurrent(uncertain, refined)).toBe(false);
  expect(checkStraightMove(model(14776), slide, link()).state).toBe("not-proven");
});
