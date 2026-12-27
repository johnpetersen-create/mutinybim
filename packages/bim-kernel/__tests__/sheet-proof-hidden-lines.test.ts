/**
 * @jest-environment node
 *
 * Print Proof draws a sheet to read its words and filled areas. Working out
 * which lines stand behind something is most of what a busy sheet costs, and
 * the proof reads none of those lines, so its drawing leaves them out
 * (`withoutHiddenLines`). Here: it does none of that work, everything else on
 * the paper is the same, every kind of finding is still found, and no screen
 * or print is ever handed the shorter drawing.
 */
import { DEFAULT_SETTINGS, buildSheetSceneFor, exampleFloorDrain, isKind, pointInView3d, sheetProof, type ModelState, type SheetProofKind, type SheetProofResult, type SheetScene } from "../src";
import * as projection from "../src/drawing/projection";
import { withoutHiddenLines } from "../src/drawing/proof-viewports";
import * as views from "../src/drawing/views";
import { createDemoModel } from "@permitzip/bim-pack-mechanical/seed";
import { commit, rect, FT } from "./c7c-fixtures";

type Raw = { readonly type: string } & Record<string, unknown>;

const SHEET = "s-1";
const CAMERA = { eye: { x: -40 * FT, y: -60 * FT, z: 69 * FT }, target: { x: 20 * FT, y: 0, z: 9 * FT }, up: { x: 0, y: 0, z: 1 }, fovDeg: 45, orthoHeightMm: 30000 };
const tag = (itemId: string, ownerId: string, elementId: string, at: { x: number; y: number }): Raw => ({
  type: "add_drawing_item", itemId, ownerId, shape: "tag", points: [at], tag: { elementId, template: "mark", leader: false },
});
const note = (itemId: string, x: number, y: number, text: string): Raw => ({ type: "add_drawing_item", itemId, ownerId: SHEET, shape: "text", points: [{ x, y }], text, textSize: 2.5 });

/** Ducts over drains and behind a wall, in a plan, a section and a saved 3D view on one metric sheet, with something wrong of every kind. */
function busySheet(): ModelState {
  let m = createDemoModel();
  const add = (c: Raw) => (m = commit(m, c));
  add({ type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
  add({ type: "create_elements", idPrefix: "w", kind: "wall", levelId: "lvl-1", points: [{ x: -4 * FT, y: -6 * FT }, { x: 44 * FT, y: -6 * FT }], size: { thicknessMm: 200 } });
  add({ type: "create_space", spaces: [{ spaceId: "hall", number: "100", name: "Hall", levelId: "lvl-1", outline: rect(0, 8 * FT, 14 * FT, 16 * FT) }] });
  for (const [i, x] of [6, 8, 24, 26, 34].entries()) {
    add({ type: "place_part", partId: `fd-${i}`, typeId: "test.drain", ...(i === 0 ? { partType: exampleFloorDrain() } : {}), levelId: "lvl-1", discipline: "plumbing", position: { x: x * FT, y: 0 }, ...(i === 4 ? {} : { mark: `FD-${i}` }) });
  }
  add({ type: "create_view", viewId: "v-plan", name: "Level 1", viewType: "floor_plan", props: { level: "Level 1", scale: 96, detailLevel: "fine" }, crop: { min: { x: -6 * FT, y: -20 * FT }, max: { x: 46 * FT, y: 20 * FT } } });
  add({ type: "create_view", viewId: "v-cut", name: "Along the main", viewType: "section", props: { scale: 96, detailLevel: "fine", section: { start: { x: -6 * FT, y: -10 * FT }, end: { x: 46 * FT, y: -10 * FT }, depthMm: 30 * FT, direction: 1 } }, crop: { min: { x: 0, y: 0 }, max: { x: 52 * FT, y: 14 * FT } } });
  add({ type: "create_3d_view", viewId: "v-3d", name: "From above", camera: CAMERA, cropBox: { center: { x: 20 * FT, y: 0, z: 7 * FT }, halfSize: { x: 26 * FT, y: 20 * FT, z: 7 * FT }, rotationDeg: 0 }, projection: "orthographic" });
  add({ type: "set_view_properties", viewId: "v-3d", props: { locked: true } });
  add({ type: "create_sheet", sheetId: SHEET, number: "M-101", name: "SCHEDULES - FOUNDATIONS, COLUMNS, PRECAST PIECES AND EVERYTHING ELSE THAT WILL NOT FIT IN ONE TITLE BLOCK SLOT HOWEVER SMALL IT PRINTS" });
  add({ type: "place_viewport", viewportId: "vp-plan", sheetId: SHEET, viewId: "v-plan", center: { x: 250, y: 250 } });
  add({ type: "place_viewport", viewportId: "vp-cut", sheetId: SHEET, viewId: "v-cut", center: { x: 300, y: 320 } });
  add({ type: "place_viewport", viewportId: "vp-3d", sheetId: SHEET, viewId: "v-3d", center: { x: 700, y: 60 }, scale: 96 });
  // A plan cropped so close around one drain that its mark fits nowhere.
  add({ type: "place_part", partId: "fd-long", typeId: "test.drain", levelId: "lvl-1", discipline: "plumbing", position: { x: 40 * FT, y: 16 * FT }, mark: "FLOOR DRAIN 101" });
  add({ type: "create_view", viewId: "v-tight", name: "One drain", viewType: "floor_plan", props: { level: "Level 1", scale: 96 }, crop: { min: { x: 40 * FT - 500, y: 16 * FT - 500 }, max: { x: 40 * FT + 500, y: 16 * FT + 500 } } });
  add({ type: "place_viewport", viewportId: "vp-tight", sheetId: SHEET, viewId: "v-tight", center: { x: 100, y: 480 } });
  // Two tags on top of each other, two that only touch, one off its space and one with nothing to print.
  add(tag("over-1", "v-plan", "fd-0", { x: 6 * FT, y: -14 * FT }));
  add(tag("over-2", "v-plan", "fd-1", { x: 6 * FT + 200, y: -14 * FT }));
  add(tag("touch-1", "v-plan", "fd-2", { x: 24 * FT, y: -14 * FT }));
  add(tag("touch-2", "v-plan", "fd-3", { x: 24 * FT + 7.25 * 96, y: -14 * FT }));
  add(tag("no-mark", "v-plan", "fd-4", { x: 34 * FT, y: -14 * FT }));
  add({ type: "add_drawing_item", itemId: "off-host", ownerId: "v-plan", shape: "tag", points: [{ x: 34 * FT, y: 14 * FT }], tag: { elementId: "hall", template: "auto", leader: false } });
  // In the 3D view a tag prints only while its element is drawn there.
  const v = m.elements["v-3d"];
  if (!v || !isKind(v, "view")) throw new Error("no 3D view");
  const seen = pointInView3d(v, { x: 24 * FT, y: 0, z: 0 });
  if (!seen) throw new Error("no camera");
  add(tag("seen-3d", "v-3d", "fd-2", { x: seen.x, y: seen.y - 1500 }));
  // Tagged there and then hidden there: this one stops printing.
  add(tag("hidden-3d", "v-3d", "fd-3", { x: seen.x + 4000, y: seen.y - 1500 }));
  add({ type: "set_view_properties", viewId: "v-3d", props: { hiddenElementIds: ["fd-3"] } });
  add(note("typed-feet", 60, 60, "Length 10 ft"));
  add(note("off-paper", 640, 555, "THIS NOTE RUNS PAST THE BORDER AND INTO WHATEVER IS PRINTED BESIDE IT ON THE PAPER"));
  add({ type: "set_model_unit_system", unitSystem: "metric", expected: "imperial" });
  return m;
}

/** A cold water main under a wide duct for half its length. Its line code is left off where the duct covers it. */
function mainUnderDuct(covered: boolean): ModelState {
  let m: ModelState = { modelId: "codes", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const add = (c: Raw) => (m = commit(m, c));
  add({ type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
  add({ type: "route_run", idPrefix: "cw", levelId: "lvl-1", domain: "pipe", size: { shape: "pipe", nominalMm: 2 * 25.4, material: "copper" }, elevationMm: 6 * FT, system: { id: "sys-cw", kind: "domestic_cold_water", name: "DCW-1" }, points: [{ x: 0, y: 0 }, { x: 60 * FT, y: 0 }] });
  if (covered) add({ type: "route_run", idPrefix: "sa", levelId: "lvl-1", domain: "duct", size: { shape: "rect", width: 5 * FT, height: FT }, elevationMm: 10 * FT, system: { id: "sys-sa", kind: "supply_air", name: "SA-1" }, points: [{ x: 30 * FT, y: 0 }, { x: 62 * FT, y: 0 }] });
  add({ type: "create_view", viewId: "v-plan", name: "Level 1", viewType: "floor_plan", props: { level: "Level 1", scale: 48, detailLevel: "medium" }, crop: { min: { x: -4 * FT, y: -8 * FT }, max: { x: 64 * FT, y: 8 * FT } } });
  add({ type: "create_sheet", sheetId: SHEET, number: "P-101", name: "Plan" });
  add({ type: "place_viewport", viewportId: "vp-1", sheetId: SHEET, viewId: "v-plan", center: { x: 350, y: 250 } });
  return m;
}

const EVERY_KIND: readonly SheetProofKind[] = ["collision", "tight", "label_off_host", "value_mismatch", "part_mark_omitted", "unit_leak", "title_block_overflow", "viewport_overhang", "viewport_overlap", "note_overhang"];
/** The same model with nothing drawn yet: a sheet's drawing is kept per element record. */
const fresh = (m: ModelState): ModelState => ({ ...m, elements: { ...m.elements } });
const but = (s: SheetScene) => ({ ...s, primitives: s.primitives.filter((p) => p.kind !== "line") });
const printed = (s: SheetScene, text: string) => s.primitives.filter((p) => p.kind === "text" && p.text === text).length;
const lines = (s: SheetScene) => s.primitives.length - but(s).primitives.length;

/** The proof read from the drawing a person gets, hidden lines worked out and all. */
function proofOfFullDrawing(m: ModelState): SheetProofResult {
  const { buildSheetSceneFor: scene, drawView: view } = { ...views };
  const spies = [
    jest.spyOn(views, "buildSheetSceneFor").mockImplementation((model, id, opts) => scene(model, id, { ...opts, [withoutHiddenLines]: false })),
    jest.spyOn(views, "drawView").mockImplementation((...a) => view(a[0], a[1], a[2], a[3], a[4], a[5], a[6], a[7], a[8], a[9], a[10], false)),
  ];
  try {
    return sheetProof(m, SHEET);
  } finally {
    for (const s of spies) s.mockRestore();
  }
}

describe("Print Proof without hidden-line work", () => {
  const model = busySheet();

  it("finds every kind of problem, the same as from the full drawing", () => {
    const short = sheetProof(fresh(model), SHEET);
    expect(EVERY_KIND.filter((k) => short.counts[k] === 0)).toEqual([]);
    expect(short).toEqual(proofOfFullDrawing(fresh(model)));
  });

  it("tests no line for what hides it, where the full drawing tests many", () => {
    const tested = jest.spyOn(projection, "splitHidden");
    try {
      sheetProof(fresh(model), SHEET);
      expect(tested).toHaveBeenCalledTimes(0);
      proofOfFullDrawing(fresh(model));
      expect(tested.mock.calls.length).toBeGreaterThan(100);
    } finally {
      tested.mockRestore();
    }
  });

  it("still drops a plan's line code where a duct covers the pipe", () => {
    const drawn = (m: ModelState, short: boolean) => buildSheetSceneFor(fresh(m), SHEET, { projectName: "Proof", [withoutHiddenLines]: short });
    const [open, covered] = [mainUnderDuct(false), mainUnderDuct(true)];
    expect(printed(drawn(covered, true), "CW")).toBeGreaterThan(0);
    expect(printed(drawn(covered, true), "CW")).toBeLessThan(printed(drawn(open, true), "CW"));
    expect(but(drawn(covered, true))).toEqual(but(drawn(covered, false)));
  });

  it("prints a 3D view's tag only while its element is drawn there", () => {
    const view = model.elements["v-3d"];
    if (!view || !isKind(view, "view")) throw new Error("no 3D view");
    const { hiddenElementIds: _, ...props } = view.props ?? {};
    const shown: ModelState = { ...model, elements: { ...model.elements, "v-3d": { ...view, props } } };
    // The plan prints FD-3 too.
    for (const short of [true, false]) {
      const count = (m: ModelState) => ["FD-2", "FD-3"].map((mark) => printed(buildSheetSceneFor(fresh(m), SHEET, { projectName: "Proof", [withoutHiddenLines]: short }), mark));
      const [seen, hidden] = [count(shown), count(model)];
      expect(hidden).toEqual([seen[0], (seen[1] ?? 0) - 1]);
    }
  });

  it("prints everything but those lines the same, and never hands a screen or a print the shorter drawing", () => {
    const m = fresh(model);
    const opts = { projectName: "Proof", includeMarkups: true };
    const short = buildSheetSceneFor(m, SHEET, { ...opts, [withoutHiddenLines]: true });
    const full = buildSheetSceneFor(m, SHEET, opts);
    expect(lines(full)).toBeGreaterThan(lines(short) + 50);
    expect(but(short)).toEqual(but(full));
    expect(full).toEqual(buildSheetSceneFor(fresh(model), SHEET, opts));
    // Asked again, the proof reads the finished drawing instead of drawing its own.
    expect(buildSheetSceneFor(m, SHEET, { ...opts, [withoutHiddenLines]: true })).toBe(full);
  });
});
