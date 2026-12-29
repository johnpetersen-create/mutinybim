/** @jest-environment node */
import { sheetViewportOverhangs, sheetViewportOverlaps, type Sheet, type ViewElement, type Viewport } from "@permitzip/bim-kernel";
import { scheduleV1ToV2 } from "@permitzip/bim-kernel/schedules";
import { lintEdit } from "../src";
import { config, engineFor, id, linkedBuilding, Model } from "./fixtures";

const meta = { version: 0, authoredRev: {}, partition: { level: "project", zone: "documents", discipline: "mechanical" as const } };

function plan(name: string): ViewElement {
  return {
    ...meta, kind: "view", id: id(name), name, viewType: "ceiling_plan",
    cropMin: { x: 0, y: 0 }, cropMax: { x: 1000, y: 1000 },
    props: { level: "Ground", levelElevationMm: 0 },
  };
}

function viewport(name: string, x: number, y: number): Viewport {
  return {
    ...meta, kind: "viewport", id: id(`vp-${name}`), sheetId: id("sheet"), viewId: id(name),
    center: { x, y }, size: { x: 100, y: 60 }, scale: 48,
  };
}

function layout(...placements: Viewport[]) {
  const m = new Model();
  const sheet: Sheet = {
    ...meta, kind: "sheet", id: id("sheet"), number: "M-101", title: "Ceiling plans",
    viewIds: placements.map((v) => v.viewId), props: { titleBlock: "iso_a4_mutinybim" },
  };
  m.put(sheet, ...placements.map((v) => plan(v.viewId)), ...placements);
  return engineFor(m.head).check({ config: config({ ruleset: "issue" }), onlyRules: ["viewport-off-sheet"] });
}

describe("viewport placement on A4 paper (297 × 210 mm)", () => {
  it.each<[string, number, number, number, number]>([
    ["left", -1, 0, 50, 100],
    ["right", 1, 0, 247, 100],
    ["minimum y", 0, -1, 150, 30],
    ["maximum y", 0, 1, 150, 180],
  ])("allows 1 mm past the %s edge and flags 2 mm", (_, dx, dy, x, y) => {
    expect(layout(viewport("Lobby", x + dx, y + dy))).toEqual([]);
    expect(layout(viewport("Lobby", x + 2 * dx, y + 2 * dy))).toMatchObject([
      { severity: "warning", elementIds: ["sheet", "vp-Lobby"], message: expect.stringContaining("Lobby hangs off sheet M-101") },
    ]);
  });

  it("reports a placed list growing into its neighbour and off the page after only model edits", () => {
    const m = new Model();
    m.placeDiffuser("a", { x: 0, y: 0 });
    const list: ViewElement = {
      ...plan("Terminals"), viewType: "schedule",
      props: { scheduleV2: scheduleV1ToV2({ category: "air_terminal", columns: [{ field: "mark" }], itemize: true }) },
    };
    const upper = { ...viewport("Terminals", 55, 160), size: { x: 30, y: 20 }, scale: 1 };
    const lower = { ...viewport("Key", 55, 190), size: { x: 30, y: 12 } };
    m.put({
      ...meta, kind: "sheet", id: id("sheet"), number: "M-101", title: "Schedules",
      viewIds: [list.id, lower.viewId], props: { titleBlock: "iso_a4_mutinybim" },
    }, list, plan("Key"), upper, lower);
    const before = m.head;
    const engine = engineFor(before);
    const options = { config: config({ ruleset: "issue" }), onlyRules: ["viewport-off-sheet"] };
    expect(engine.check(options)).toEqual([]);
    const added = Array.from({ length: 12 }, (_, n) => "added-" + n);
    const changedIds = added.flatMap((name, n) => m.placeDiffuser(name, { x: (n + 1) * 2000, y: 0 }));
    expect(m.head.elements[upper.id]).toEqual(upper);
    expect(sheetViewportOverhangs(m.head, "sheet").map(o => o.viewportId)).toContain(upper.id);
    expect(sheetViewportOverlaps(m.head, "sheet").map(o => o.viewportIds)).toContainEqual([upper.id, lower.id]);
    const found = lintEdit(engine, { before, after: m.head, changedIds, options, budgetMs: Infinity });
    const ids = [[upper.sheetId, upper.id], [upper.sheetId, lower.id, upper.id]];
    expect(engine.check(options).map(f => f.elementIds)).toEqual(expect.arrayContaining(ids));
    expect(found.new.map(f => f.ids)).toEqual(expect.arrayContaining(ids));
    // A focused check includes readers of the selected record even without a saved-edit scope.
    for (const selected of [list.id, "added-11"]) {
      expect(engine.check({ ...options, ids: [selected] }).map(f => f.elementIds)).toEqual(expect.arrayContaining(ids));
    }

    const grown = m.head;
    const removed = m.ok({ type: "delete_elements", ids: added, policy: "disconnect" });
    const shrunk = lintEdit(engine, { before: grown, after: m.head, changedIds: removed, options, budgetMs: Infinity });
    expect(shrunk.resolved).toHaveLength(2);
    expect(engine.check({ ...options, ids: [list.id] })).toEqual([]);
    expect(engine.check({ ...options, ids: ["a"] })).toEqual([]);
    expect(engine.check(options)).toEqual([]);
  });

  it("still flags a schedule pulled back onto the paper after it shrinks", () => {
    const m = new Model();
    m.placeDiffuser("a", { x: 0, y: 0 });
    const list: ViewElement = {
      ...plan("Terminals"), viewType: "schedule",
      props: { scheduleV2: scheduleV1ToV2({ category: "air_terminal", columns: [{ field: "mark", widthMm: 60 }], itemize: true }) },
    };
    // Its original top at -35 mm now puts the whole short list above the page.
    // The renderer rescues the list at y=0, where it overlaps the key.
    const upper = { ...viewport("Terminals", 70, 15), size: { x: 60, y: 100 }, scale: 1 };
    const key = { ...viewport("Key", 55, 12), size: { x: 30, y: 12 } };
    m.put({
      ...meta, kind: "sheet", id: id("sheet"), number: "M-101", title: "Schedules",
      viewIds: [list.id, key.viewId], props: { titleBlock: "iso_a4_mutinybim" },
    }, list, plan("Key"), upper, key);
    const findings = engineFor(m.head).check({ config: config({ ruleset: "issue" }), onlyRules: ["viewport-off-sheet"] });
    expect(findings.map(f => f.elementIds)).toEqual(expect.arrayContaining([
      [upper.sheetId, upper.id], [upper.sheetId, key.id, upper.id],
    ]));
  });

  it("names both overlapping views even when another view was placed between them", () => {
    const lobby = viewport("Lobby", 60, 40);
    const office = viewport("Office", 230, 170);
    // The hall meets the lobby at a corner. Both axes must overlap by more than 1 mm.
    expect(layout(lobby, office, viewport("Hall", 159, 98))).toEqual([]);
    expect(layout(lobby, office, viewport("Hall", 158, 99))).toEqual([]);
    expect(layout(lobby, office, viewport("Hall", 158, 98))).toMatchObject([
      { severity: "warning", elementIds: ["sheet", "vp-Hall", "vp-Lobby"], message: expect.stringMatching(/(Lobby and Hall|Hall and Lobby) overlap on sheet M-101/) },
    ]);
  });
});

it("checks every link against a ceiling plan at zero elevation and skips links without storeys", () => {
  const m = new Model();
  m.put(plan("Lobby"));
  const link = (modelId: string, elevationMm: number) => ({
    ...linkedBuilding({ storeys: [{ name: "Level 1", elevationMm }] }), modelId, label: modelId,
  });
  const engine = engineFor(m.head, [
    link("Architecture", 4),
    { ...linkedBuilding({ storeys: [] }), modelId: "survey", label: "Survey" },
    link("Structure", -5),
  ]);
  expect(engine.check({ config: config({ ruleset: "issue" }), onlyRules: ["level-name-mismatch"] })).toMatchObject([
    { severity: "warning", elementIds: ["Lobby"], linked: [{ modelId: "Structure" }] },
  ]);
});
