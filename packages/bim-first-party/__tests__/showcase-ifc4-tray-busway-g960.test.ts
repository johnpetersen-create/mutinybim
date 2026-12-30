/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/**
 * Showcase G-960 (#2333): the open data tray and the busway envelope that the bounded IFC4 export writes are modeled in
 * the Showcase, far east and clear of every other sheet, and G-960 shows them in a plan view drawn from the model, with
 * the note. Hidden everywhere else.
 */
import {
  buildSheetSceneFor, planCommit, reviewRouteSelection, sceneToSvg, sheetProof, validateModel, withUpgradePolicy,
  type Changeset, type Command, type ModelState, type RunFitting, type RunSegment,
} from "@permitzip/bim-kernel";
import { createShowcaseDemoModel } from "../src/seed";

let model: ModelState;
beforeAll(() => {
  model = createShowcaseDemoModel("showcase-g960");
}, 300_000);

const IFC4_TRAY_BUSWAY_SHEET = "sheet-g960-ifc4-tray-busway";
const IFC4_TRAY_BUSWAY_VIEW = "view-g960-ifc4-tray-busway";
const IFC4_TRAY_BUSWAY_GROUP = "group-g960-ifc4-tray-busway";
/** Where the tray starts on Level 1, far east of the campus. */
const { x: X0, y: Y0 } = { x: 780_000, y: 510_000 };
const demo = () => Object.values(model.elements).filter((el) => (el.kind === "run_segment" || el.kind === "run_fitting") && el.id.startsWith("g960-"));
const print = (m: ModelState) => sceneToSvg(buildSheetSceneFor(m, IFC4_TRAY_BUSWAY_SHEET, { projectName: "Showcase" }));
const actor = { id: "g960-test", name: "Tray and busway sheet test", kind: "human" } as const;
const commit = (head: ModelState, command: Command, history: readonly Changeset[] = []) => {
  const result = withUpgradePolicy(() => true, () => planCommit(head, [], {
    idempotencyKey: `g960-${command.type}`, baseRevision: head.revision, actor, command,
  }, () => "2026-12-30T12:00:00.000Z", history));
  if (!result.ok) throw new Error(result.error.message);
  return result;
};

it("models the tray and the busway, each two straights and a 90° bend, as continuous paths", () => {
  for (const [systemId, systemKind, size] of [
    ["g960-tray-system", "electrical.data_tray", { shape: "rect", width: 450, height: 100, openWallMm: 2 }],
    ["g960-busway-system", "electrical.busway_path", { shape: "rect", width: 200, height: 120 }],
  ] as const) {
    expect(model.elements[systemId]).toMatchObject({ kind: "mep_system", systemKind });
    const members = demo().filter((el) => (el as RunSegment | RunFitting).systemId === systemId);
    const straights = members.filter((el): el is RunSegment => el.kind === "run_segment");
    const bends = members.filter((el): el is RunFitting => el.kind === "run_fitting");
    expect(straights).toHaveLength(2);
    expect(bends).toHaveLength(1);
    for (const s of straights) expect(s).toMatchObject({ domain: "profile", levelId: "L1", size });
    expect(bends[0]).toMatchObject({ angleDeg: 90 });
    const ends = straights.flatMap((s) => (["start", "end"] as const).filter((port) => !s.links[port]).map((port) => ({ elementId: s.id, port })));
    expect(reviewRouteSelection(model, { system: systemId, members: members.map((m) => m.id), expectedOpen: ends })).toMatchObject({ standing: "continuous_selection", issues: [] });
  }
});

it("shows them on G-960 in a plan view of the model, with the note, and hides them elsewhere", () => {
  expect(model.elements[IFC4_TRAY_BUSWAY_SHEET]).toMatchObject({ kind: "sheet", number: "G-960" });
  const viewports = Object.values(model.elements).filter((el) => el.kind === "viewport" && Reflect.get(el, "sheetId") === IFC4_TRAY_BUSWAY_SHEET);
  expect(viewports.map((vp) => Reflect.get(vp, "viewId"))).toEqual([IFC4_TRAY_BUSWAY_VIEW]);
  expect(model.elements[IFC4_TRAY_BUSWAY_VIEW]).toMatchObject({ kind: "view", viewType: "floor_plan" });
  expect(model.elements[IFC4_TRAY_BUSWAY_GROUP]).toMatchObject({ kind: "organization", entry: { type: "group", defaultVisibility: "hide" } });
  expect(Object.values(model.elements).filter((e) => Reflect.get(e, "groupId") === IFC4_TRAY_BUSWAY_GROUP).map((e) => e.id).sort()).toEqual(demo().map((e) => e.id).sort());
  const svg = print(model).replace(/\u00a0/g, " ");
  expect(svg).toContain("IFC4 HANDOFF   |   CABLE TRAY AND BUSWAY WITH THEIR BENDS");
  expect(svg).toContain("DATA TRAY   |   2 IFCCABLECARRIERSEGMENT CABLETRAYSEGMENT + 1 ");
  expect(svg).toContain("200 X 120 mm CLOSED");
  expect(sheetProof(model, IFC4_TRAY_BUSWAY_SHEET).findings).toEqual([]);
});

it("draws from the model each time: moving the runs changes the print and undo restores it exactly", () => {
  const before = print(model);
  const { model: moved, changeset } = commit(model, { type: "move_elements", ids: demo().map((e) => e.id), delta: { x: 400, y: 0 } } as Command);
  expect(print(moved)).not.toBe(before);
  const { model: restored } = commit(moved, { type: "undo", revision: changeset.revision }, [changeset]);
  expect(print(restored)).toBe(before);
});

it("keeps clear of the rest of the Showcase", () => {
  const ids = new Set(demo().map((e) => e.id));
  const near = (p: { x: number; y: number }) => p.x > X0 - 3_000 && p.x < X0 + 9_000 && p.y > Y0 - 3_000 && p.y < Y0 + 7_500;
  const others = Object.values(model.elements).filter((el) => {
    if (ids.has(el.id)) return false;
    const r = el as { position?: { x: number; y: number }; outline?: readonly { x: number; y: number }[]; start?: { x: number; y: number }; end?: { x: number; y: number } };
    return [r.position, r.start, r.end, ...(r.outline ?? [])].some((p) => p && typeof p.x === "number" && near(p));
  });
  expect(others.map((el) => el.id)).toEqual([]);
});

it("leaves the model valid", () => {
  expect(validateModel(model).filter((i) => i.elementIds?.some((id) => id.startsWith("g960-")))).toEqual([]);
});
