/** @jest-environment node */
/**
 * Dimension text that can be moved by hand and can hide what is behind it, on every dimension kind, and extension
 * lines that stay inside a cropped view. All of it is drawn by `drawDimension`, so a plan, a section, a detail and a
 * 3D view, on screen and in print, agree.
 */
import { buildSheetSceneFor, buildViewScene, DIMENSION_TEXT_FEATURE, dimensionParts, drawDimension, modelToPaper, sceneToSvg, sheetProof, toDocumentRecord, type DimSpec, type DrawingItem, type Primitive, type Vec2 } from "../src";
import { element, twoLevels } from "./a13a-fixtures";

type TextPrim = Extract<Primitive, { kind: "text" }>;
type LinePrim = Extract<Primitive, { kind: "line" }>;

const item = (dim: DimSpec, points: Vec2[]): DrawingItem => ({ id: "d", kind: "drawing_item", shape: "dimension", ownerId: "v", points, dim, version: 1, authoredRev: {} }) as unknown as DrawingItem;
/** Drawn at 1:1 with paper y down, as a sheet draws. */
function drawn(dim: DimSpec, points: Vec2[]) {
  const prims: Primitive[] = [];
  const ctx = { model: { elements: {} }, view: null, toPaper: (p: Vec2) => ({ x: p.x, y: -p.y }), scale: 1 };
  const boxes = drawDimension({ ...ctx, prims }, item(dim, points));
  return { boxes, prims, parts: dimensionParts(ctx, item(dim, points)), texts: prims.filter((p): p is TextPrim => p.kind === "text"), others: prims.filter((p) => p.kind !== "text") };
}
const flat = (x: number, y = 0): Vec2 => ({ x, y });

/** On an arc round 0,0, away is straight out from the centre to where the text prints, and along is up beside it. */
const roundArc = ({ x, y }: Vec2): Vec2 => {
  const r = Math.hypot(x, y);
  return { x: (4 * x + 10 * y) / r, y: (4 * y - 10 * x) / r };
};

/** Every kind whose text can be moved: its spec, its points, and where `along: 10, off: 4` takes its text on paper (y down). */
const KINDS: readonly [string, DimSpec, Vec2[], Vec2 | ((textAt: Vec2) => Vec2)][] = [
  ["horizontal", { kind: "linear", offsetMm: -8 }, [flat(0), flat(60)], { x: 10, y: -4 }],
  ["horizontal, drawn right to left", { kind: "linear", offsetMm: -8 }, [flat(60), flat(0)], { x: 10, y: -4 }],
  ["horizontal below what it measures", { kind: "linear", offsetMm: 8 }, [flat(0), flat(60)], { x: 10, y: -4 }],
  ["vertical, text on its left", { kind: "linear", direction: "vertical", offsetMm: 8 }, [flat(0), flat(0, 60)], { x: -4, y: -10 }],
  ["vertical, text on its right", { kind: "linear", direction: "vertical", offsetMm: -8 }, [flat(0), flat(0, 60)], { x: 4, y: -10 }],
  ["aligned at 3-4-5", { kind: "aligned", offsetMm: -8 }, [flat(0), flat(40, 30)], { x: 10 * 0.8 - 4 * 0.6, y: -10 * 0.6 - 4 * 0.8 }],
  ["angular", { kind: "angular", offsetMm: 20 }, [flat(0), flat(30, -30), flat(30, 30)], roundArc],
  ["arc length", { kind: "arc_length", offsetMm: 5 }, [flat(0), flat(30, -30), flat(30, 30)], roundArc],
  ["radial", { kind: "radial", offsetMm: 0 }, [flat(0), flat(30)], { x: 10, y: -4 }],
  ["diameter", { kind: "diameter", offsetMm: 0 }, [flat(0), flat(30)], { x: 10, y: -4 }],
];

describe.each(KINDS)("%s dimension text", (_name, spec, points, move) => {
  it("moves along the line and away from it, on its own", () => {
    const before = drawn(spec, points);
    const after = drawn({ ...spec, textMoves: [{ along: 10, off: 4 }] }, points);
    const by = typeof move === "function" ? move(before.texts[0]!.at) : move;
    expect(after.texts).toHaveLength(1);
    expect(after.texts[0]!.at.x - before.texts[0]!.at.x).toBeCloseTo(by.x, 6);
    expect(after.texts[0]!.at.y - before.texts[0]!.at.y).toBeCloseTo(by.y, 6);
    expect(after.boxes[0]!.min.x - before.boxes[0]!.min.x).toBeCloseTo(by.x, 6);
    expect(after.boxes[0]!.max.y - before.boxes[0]!.max.y).toBeCloseTo(by.y, 6);
    expect(after.others).toEqual(before.others);
  });

  it("hides what is behind it only when asked", () => {
    expect(drawn(spec, points).texts[0]!.mask).toBeUndefined();
    const masked = drawn({ ...spec, mask: true }, points);
    expect(masked.texts[0]!.mask).toBe(true);
    // Large text's background reaches the dimension's own line, so it prints under it.
    expect(masked.prims[0]).toBe(masked.texts[0]);
    expect(masked.others).toEqual(drawn(spec, points).others);
  });
});

describe("a chain's text", () => {
  const points = [flat(0), flat(30), flat(40), flat(90)];
  it.each(["continuous", "baseline"] as const)("moves one measurement of a %s chain, in the order they read, and leaves the rest", (chain) => {
    const spec: DimSpec = { kind: "linear", chain, offsetMm: -8 };
    const before = drawn(spec, points).texts;
    const after = drawn({ ...spec, textMoves: [null, { off: 6 }] }, points).texts;
    expect(after.map((t, i) => [t.at.x - before[i]!.at.x, t.at.y - before[i]!.at.y].map((v) => Math.round(v * 1e6) / 1e6 + 0))).toEqual([[0, 0], [0, -6], [0, 0]]);
  });

  it("reports each measurement's line and text as they print", () => {
    const { parts, boxes } = drawn({ kind: "linear", chain: "continuous", offsetMm: -8 }, points);
    expect(parts.map((p) => p.line?.map((q) => Math.round(q.x)))).toEqual([[0, 30], [30, 40], [40, 90]]);
    expect(parts.map((p) => p.text)).toEqual(boxes);
  });
});

/** Two grids 6 m apart and 20 m long, and a column 150 mm off grid 1, in a small detail around the column. */
function grids(crop?: { min: Vec2; max: Vec2 }) {
  const m = twoLevels("dimension-text");
  m.ok({ type: "create_element", kind: "grid", elementId: "g1", label: "1", levelId: "L1", placement: { kind: "line", start: { x: 0, y: -3000 }, end: { x: 0, y: 17_000 } } });
  m.ok({ type: "create_element", kind: "grid", elementId: "g2", label: "2", levelId: "L1", placement: { kind: "line", start: { x: 6000, y: -3000 }, end: { x: 6000, y: 17_000 } } });
  m.ok({ type: "create_element", kind: "column", elementId: "C1", levelId: "L1", placement: { kind: "point", position: { x: 150, y: 6000 } } });
  m.ok({ type: "create_view", viewId: "v", name: "Column", viewType: "floor_plan", ...(crop ? { crop } : {}), props: { level: "Level 1", scale: 10 } });
  return m;
}
const CROP = { min: { x: -300, y: 5700 }, max: { x: 600, y: 6300 } };
const toGrid = { type: "add_drawing_item", itemId: "d", ownerId: "v", shape: "dimension", points: [{ x: 150, y: 6000 }, { x: 0, y: -3000 }], dim: { kind: "linear", direction: "horizontal", refs: [{ elementId: "C1", anchor: "center" }, { elementId: "g1", anchor: "start" }], offsetMm: 18 } };

function dimLines(m: ReturnType<typeof grids>): { lines: LinePrim[]; paper: (p: Vec2) => Vec2 } {
  const { scene, frame } = buildViewScene(m.head, "v");
  return { lines: scene.primitives.filter((p): p is LinePrim => p.kind === "line" && p.noteId === "d"), paper: (p) => modelToPaper(frame, p) };
}
const upright = (l: LinePrim) => Math.abs(l.a.x - l.b.x) < 1e-6 && Math.abs(l.a.y - l.b.y) > 1;

describe("extension lines in a cropped view", () => {
  it("start at the crop's edge when the measured point is past it", () => {
    const m = grids(CROP);
    m.ok(toGrid);
    const { lines, paper } = dimLines(m);
    const grid = lines.filter((l) => upright(l) && Math.abs(l.a.x - paper({ x: 0, y: 0 }).x) < 1e-6);
    expect(grid).toHaveLength(1);
    // The grid's end is 870 mm below the crop on paper; the line starts at the crop's bottom edge.
    expect(grid[0]!.a.y).toBeCloseTo(paper(CROP.min).y, 6);
  });

  it("run from the crop's edge out to a dimension line below it, never on to the point", () => {
    const m = grids(CROP);
    m.ok({ ...toGrid, dim: { ...toGrid.dim, offsetMm: 40 } });
    const { lines, paper } = dimLines(m);
    const grid = lines.filter((l) => upright(l) && Math.abs(l.a.x - paper({ x: 0, y: 0 }).x) < 1e-6);
    const bottom = paper(CROP.min).y;
    expect(grid.map((l) => [l.a.y - bottom, l.b.y - bottom].map((v) => Math.round(v * 1000) / 1000))).toEqual([[0, 12]]);
  });

  it("keep their place for a grid end that still prints in the margin round the crop", () => {
    // Grid 1 ends 15 mm on paper below this crop.
    const m = grids({ min: { x: -300, y: -2850 }, max: { x: 600, y: 6300 } });
    m.ok({ ...toGrid, dim: { ...toGrid.dim, offsetMm: 20 } });
    const { lines, paper } = dimLines(m);
    const end = paper({ x: 0, y: -3000 });
    const grid = lines.filter((l) => upright(l) && Math.abs(l.a.x - end.x) < 1e-6);
    expect(grid.map((l) => Math.round((end.y - l.a.y) * 1000) / 1000)).toEqual([1.5]);
  });

  it.each([18, 40])("start where the witness crosses a sloping crop edge at offset %i", (offsetMm) => {
    const m = grids(CROP);
    m.ok({ type: "set_view_properties", viewId: "v", props: { cropPolygon: [CROP.min, { x: 600, y: 6000 }, CROP.max, { x: -300, y: 6300 }] } });
    m.ok({ ...toGrid, dim: { ...toGrid.dim, offsetMm } });
    const { lines, paper } = dimLines(m);
    // x = 0 is one third of the way from (-300, 5700) to (600, 6000).
    const crossing = paper({ x: 0, y: 5800 });
    const grid = lines.filter((l) => upright(l) && Math.abs(l.a.x - crossing.x) < 1e-6);
    expect(grid).toHaveLength(1);
    expect(grid[0]?.a.y).toBeCloseTo(crossing.y, 6);
  });

  it("start at a crop outline's edge too", () => {
    const m = grids(CROP);
    m.ok({ type: "set_view_properties", viewId: "v", props: { cropPolygon: [{ x: -300, y: 5800 }, { x: 600, y: 5800 }, { x: 600, y: 6300 }, { x: -300, y: 6300 }] } });
    m.ok(toGrid);
    const { lines, paper } = dimLines(m);
    const grid = lines.filter((l) => upright(l) && Math.abs(l.a.x - paper({ x: 0, y: 0 }).x) < 1e-6);
    expect(grid.map((l) => Math.round(l.a.y * 1000))).toEqual([Math.round(paper({ x: 0, y: 5800 }).y * 1000)]);
  });

  // Where the grid line's extension line starts, in model mm up the grid (x = 0), for each crop outline.
  const at = (x: number, y: number): Vec2 => ({ x, y });
  it.each<[string, Vec2[], number]>([
    ["the first edge of a notched outline it crosses twice", [at(-300, 5700), at(300, 5700), at(300, 6300), at(-300, 6300), at(-300, 6100), at(200, 6100), at(200, 5900), at(-300, 5900)], 5700],
    ["the inside of a notch open towards the point", [at(-300, 5000), at(-100, 5000), at(-100, 5900), at(100, 5900), at(100, 5000), at(600, 5000), at(600, 6300), at(-300, 6300)], 5900],
    ["the near end of an edge it runs along", [at(0, 5750), at(600, 5700), at(600, 6300), at(0, 6300)], 5750],
    ["the outline's near side, level with it, when it passes beside the outline", [at(100, 5700), at(600, 5800), at(600, 6300), at(100, 6300)], 5700],
  ])("start at %s", (_name, cropPolygon, y) => {
    const m = grids(CROP);
    m.ok({ type: "set_view_properties", viewId: "v", props: { cropPolygon } });
    m.ok(toGrid);
    const { lines, paper } = dimLines(m);
    const grid = lines.filter((l) => upright(l) && Math.abs(l.a.x - paper(at(0, 0)).x) < 1e-6);
    expect(grid.map((l) => Math.round((paper(at(0, 0)).y - l.a.y) * 10))).toEqual([y]);
  });

  it.each(["the crop is off", "the point is inside the crop"])("start at the point when %s", (why) => {
    const m = grids(CROP);
    if (why === "the crop is off") {
      m.ok({ type: "set_view_properties", viewId: "v", props: { cropView: false } });
      m.ok(toGrid);
    } else m.ok({ ...toGrid, points: [{ x: 150, y: 6000 }, { x: 300, y: 6100 }], dim: { kind: "linear", direction: "horizontal", offsetMm: 18 } });
    const { lines, paper } = dimLines(m);
    const point = paper(why === "the crop is off" ? { x: 0, y: -3000 } : { x: 300, y: 6100 });
    const line = lines.find((l) => upright(l) && Math.abs(l.a.x - point.x) < 1e-6)!;
    expect(Math.abs(line.a.y - point.y)).toBeCloseTo(1.5, 6);
  });
});

describe("storing dimension text", () => {
  const bays = { type: "add_drawing_item", itemId: "d", ownerId: "v", shape: "dimension", points: [{ x: 0, y: 0 }, { x: 6000, y: 0 }], dim: { kind: "linear", direction: "horizontal", refs: [{ elementId: "g1", anchor: "start" }, { elementId: "g2", anchor: "start" }], offsetMm: 8, textMoves: [{ along: 12 }], mask: true } };

  it("keeps the move and the background, and the printed value still follows the grids", () => {
    const m = grids();
    m.ok(bays);
    const text = () => buildViewScene(m.head, "v").scene.primitives.find((p): p is TextPrim => p.kind === "text" && p.noteId === "d");
    expect(text()).toMatchObject({ mask: true });
    const was = text()!.text;
    m.ok({ type: "update_drawing_item", itemId: "d", dim: { ...bays.dim, refs: undefined, textMoves: undefined, mask: undefined } });
    expect(text()!.text).toBe(was);
    expect(text()!.mask).toBeUndefined();
  });

  it("refuses more moves than measurements, and a move on a spot, in words", () => {
    const m = grids();
    expect(m.refused({ ...bays, dim: { ...bays.dim, textMoves: [null, { along: 3 }] } })).toContain("prints 1 measurement");
    expect(m.refused({ ...bays, dim: { kind: "spot_elevation", offsetMm: 0, textMoves: [{ along: 3 }] } })).toContain("second point");
  });

  const older = (f: string) => f !== DIMENSION_TEXT_FEATURE;

  it.each([{ mask: false }, { textMoves: [{ off: 3 }] }])("checks peer support before copying a dimension with %j", (fields) => {
    const m = grids();
    m.ok({ ...bays, dim: { kind: "linear", direction: "horizontal", offsetMm: 8, ...fields } });
    const copy = { type: "copy_drawing_items", itemIds: ["d"], toOwnerId: "v", idPrefix: "copy" };
    const duplicate = { type: "duplicate_view", viewId: "v", newViewId: "second" };
    for (const command of [copy, duplicate]) expect(m.refused(command, older)).toContain("moved or opaque text");
    m.ok(duplicate);
    m.ok(copy);
    for (const id of ["second~d", "copy-d"]) expect(element(m.head, id)).toMatchObject({ dim: fields });
  });

  it("checks changes to stored text on restore, but allows unrelated edits and clearing it", () => {
    const m = grids();
    m.ok(bays);
    const before = toDocumentRecord(element(m.head, "d"));
    const pin = m.ok({ type: "update_drawing_item", itemId: "d", pinned: true }, older);
    m.ok({ type: "undo", revision: pin.revision }, older);
    m.ok({ type: "update_drawing_item", itemId: "d", dim: { ...bays.dim, textMoves: [{ along: 4 }] } });
    const restore = { type: "restore_document_elements", items: [{ elementId: "d", expectedVersion: element(m.head, "d").version, before }] };
    expect(m.refused(restore, older)).toContain("moved or opaque text");
    m.ok(restore);
    expect(element(m.head, "d")).toMatchObject({ dim: bays.dim });
    m.ok({ type: "update_drawing_item", itemId: "d", dim: { kind: "linear", direction: "horizontal", offsetMm: 8 } }, older);
  });

  it("checks peer support when collaborative undo brings back a deleted dimension", () => {
    const m = grids();
    m.ok(bays);
    const removed = m.ok({ type: "delete_drawing_item", itemId: "d" }, older);
    const undo = { type: "undo", revision: removed.revision };
    expect(m.refused(undo, older)).toContain("moved or opaque text");
    m.ok(undo);
    expect(element(m.head, "d")).toMatchObject({ dim: bays.dim });
  });

  it("says an older server can't store it, and still stores a plain dimension there", () => {
    const m = grids();
    expect(m.refused(bays, older)).toContain("older version");
    m.ok({ ...bays, dim: { kind: "linear", direction: "horizontal", refs: bays.dim.refs, offsetMm: 8 } }, older);
  });
});

describe("a masked number and what it covers", () => {
  const PATCH = { type: "add_drawing_item", itemId: "patch", ownerId: "v", shape: "region", points: [{ x: 1500, y: 5700 }, { x: 4500, y: 5700 }, { x: 4500, y: 6300 }, { x: 1500, y: 6300 }], fill: { pattern: "solid", masking: true } } as const;
  const LINE = { type: "add_drawing_item", itemId: "line", ownerId: "v", shape: "line", points: [{ x: 3000, y: 5000 }, { x: 3000, y: 7000 }] } as const;
  const dim = (mask: boolean) => ({ type: "add_drawing_item", itemId: "d", ownerId: "v", shape: "dimension", points: [{ x: 0, y: 6000 }, { x: 6000, y: 6000 }], dim: { kind: "linear", direction: "horizontal", offsetMm: 0, ...(mask ? { mask: true } : {}) } }) as const;
  /** The dimension and another item in either order, on a printed sheet. */
  function sheet(first: Parameters<ReturnType<typeof grids>["ok"]>[0], second: typeof first) {
    const m = grids({ min: { x: -1000, y: 4000 }, max: { x: 7000, y: 8000 } });
    m.ok(first);
    m.ok(second);
    m.ok({ type: "create_sheet", sheetId: "s", number: "S-1", name: "Plan" });
    m.ok({ type: "place_viewport", viewportId: "vp", sheetId: "s", viewId: "v", center: { x: 420, y: 300 }, scale: 25 });
    const prims = buildSheetSceneFor(m.head, "s", { projectName: "" }).primitives;
    return { m, prims, number: prims.findIndex((p) => p.kind === "text" && p.noteId === "d"), covered: sheetProof(m.head, "s", { labelsOnly: true }).findings.filter((f) => f.ids.includes("d")) };
  }

  it.each([["before", dim(true), LINE], ["after", LINE, dim(true)]] as const)("hides a line drawn through it when the dimension was added %s the line", (_order, first, second) => {
    const { prims, number } = sheet(first, second);
    const x = (prims[number] as TextPrim).at.x;
    const line = prims.findIndex((p) => p.kind === "line" && p.noteId !== "d" && Math.abs(p.a.x - x) < 0.01 && Math.abs(p.b.x - x) < 0.01);
    expect(line).toBeGreaterThanOrEqual(0);
    expect(number).toBeGreaterThan(line);
  });

  it.each([["before", dim(true), PATCH], ["after", PATCH, dim(true)]] as const)("prints its number when a loose white patch was added and the dimension came %s it", (_order, first, second) => {
    const { m, prims, number, covered } = sheet(first, second);
    const { at } = prims[number] as TextPrim;
    const over = (p: Primitive) => p.kind === "fill" && Math.min(...p.points.map((q) => q.x)) < at.x && Math.max(...p.points.map((q) => q.x)) > at.x && Math.min(...p.points.map((q) => q.y)) < at.y && Math.max(...p.points.map((q) => q.y)) > at.y;
    expect(prims.slice(0, number).filter(over)).toHaveLength(1);
    expect(prims.slice(number).filter(over)).toEqual([]);
    expect(covered).toEqual([]);
    // On the page its own background comes right before it.
    const svg = sceneToSvg(buildSheetSceneFor(m.head, "s", { projectName: "" }));
    const before = svg.slice(0, svg.indexOf(">19'-8 1/4&quot;<"));
    expect(before.length).toBeLessThan(svg.length - 1);
    expect(before.lastIndexOf('fill="#fff"')).toBeGreaterThan(before.lastIndexOf("<line"));
  });

  it.each(["before", "after"])("prints over an opaque note in a plan, when the dimension was added %s it", (order) => {
    const NOTE = { type: "create_text_note", itemId: "note", ownerId: "v", at: { x: 2000, y: 6200 }, width: 80, paragraphs: [{ runs: [{ text: "GROUT SOLID" }] }], mask: true } as const;
    const print = (mask: boolean) => {
      const { m } = order === "before" ? sheet(dim(mask), NOTE) : sheet(NOTE, dim(mask));
      return sceneToSvg(buildSheetSceneFor(m.head, "s", { projectName: "" }));
    };
    const place = (svg: string) => ({ number: svg.indexOf(">19'-8 1/4&quot;<"), note: svg.indexOf('data-note-id="note"') });
    const masked = place(print(true));
    expect(masked.note).toBeGreaterThan(0);
    expect(masked.number).toBeGreaterThan(masked.note);
    // Without a background of its own the dimension stays under notes.
    const plain = place(print(false));
    expect(plain.number).toBeGreaterThan(0);
    expect(plain.number).toBeLessThan(plain.note);
  });

  it("is reported by Print Proof when the patch covers a dimension that has no background of its own", () => {
    const { covered } = sheet(dim(false), PATCH);
    expect(covered.map((f) => [f.kind, f.ids])).toEqual([["collision", ["d"]]]);
    expect(covered[0]!.message).toContain("prints as a line with no number");
    expect(sheet(PATCH, dim(false)).covered).toEqual([]);
  });

  it.each([1000, 3010])("counts only the printed part of a white patch in a detail cropped at x = %i", (edge) => {
    const m = twoLevels("cropped-patch");
    // The notch hides the entire patch or leaves the centre of the number and only its left half covered.
    const cropPolygon = [flat(-1000, 4000), flat(7000, 4000), flat(7000, 5500), flat(edge, 5500), flat(edge, 8000), flat(-1000, 8000)];
    m.ok({ type: "create_view", viewId: "v", name: "Detail", viewType: "detail", props: { scale: 25, cropPolygon } });
    m.ok(dim(false));
    m.ok(PATCH);
    m.ok({ type: "create_sheet", sheetId: "s", number: "S-1", name: "Detail" });
    m.ok({ type: "place_viewport", viewportId: "vp", sheetId: "s", viewId: "v", center: { x: 420, y: 300 }, scale: 25 });
    const scene = buildSheetSceneFor(m.head, "s", { projectName: "" });
    const number = scene.primitives.findIndex((p) => p.kind === "text" && p.noteId === "d");
    expect(number).toBeGreaterThanOrEqual(0);
    const patch = scene.primitives.slice(number + 1).find((p) => p.kind === "fill" && p.clipId);
    expect(patch?.clipId && scene.clipRegions?.[patch.clipId]?.polygon).toHaveLength(6);
    const covered = () => sheetProof(m.head, "s").findings.filter((f) => f.kind === "collision" && f.ids.includes("d"));
    expect(covered()).toEqual([]);

    // Move the same pair below the notch. The whole patch now prints over the number.
    for (const { itemId, points } of [dim(false), PATCH]) {
      m.ok({ type: "update_drawing_item", itemId, points: points.map(({ x, y }) => flat(x, y - 1000)) });
    }
    expect(covered()).toHaveLength(1);
    expect(covered()[0]?.message).toContain("prints as a line with no number");
  });

  it("is not reported for a patch that covers only one end of the number", () => {
    const { m, prims, number } = sheet(dim(false), LINE);
    const half = (prims[number] as TextPrim).at.x;
    expect(half).toBeGreaterThan(0);
    m.ok({ ...PATCH, points: [{ x: 3060, y: 5700 }, { x: 4500, y: 5700 }, { x: 4500, y: 6300 }, { x: 3060, y: 6300 }] });
    expect(sheetProof(m.head, "s", { labelsOnly: true }).findings.filter((f) => f.ids.includes("d"))).toEqual([]);
  });
});

describe.each([["spot_elevation", 1], ["spot_coordinate", 2]] as const)("a %s with an opaque background", (kind, lines) => {
  const PLAN = { min: { x: -1000, y: 4000 }, max: { x: 7000, y: 8000 } };
  let lineX = 0;
  /** The spot in a plan, pointing at a column whose height and place it prints, its text to the right or the left of the leader. */
  function spot(mask: boolean, textX = 4000, textSizeMm = 2.4) {
    const m = grids(PLAN);
    m.ok({ type: "create_element", kind: "column", elementId: "c", levelId: "L1", placement: { kind: "point", position: { x: 3000, y: 5000 } } });
    m.ok({ type: "add_drawing_item", itemId: "d", ownerId: "v", shape: "dimension", points: [{ x: 3000, y: 5000 }, { x: textX, y: 6000 }], dim: { kind, offsetMm: 0, refs: [{ elementId: "c", anchor: "center" }], style: { textSizeMm }, ...(mask ? { mask: true } : {}) } });
    m.ok({ type: "add_drawing_item", itemId: "line", ownerId: "v", shape: "line", points: [{ x: textX + (textX > 3000 ? 100 : -100), y: 5000 }, { x: textX + (textX > 3000 ? 100 : -100), y: 7000 }] });
    const { scene, frame } = buildViewScene(m.head, "v");
    lineX = modelToPaper(frame, { x: textX + (textX > 3000 ? 100 : -100), y: 5000 }).x;
    return scene.primitives;
  }
  const own = (prims: readonly Primitive[]) => prims.filter((p): p is TextPrim => p.kind === "text" && p.noteId === "d");

  it.each([["right", 4000], ["left", 2000]] as const)("hides a line added after it behind every line of its text, on its %s", (_side, x) => {
    expect(own(spot(false, x)).map((t) => t.mask)).toEqual(Array(lines).fill(undefined));
    const prims = spot(true, x);
    expect(own(prims).map((t) => t.mask)).toEqual(Array(lines).fill(true));
    const crossing = prims.findIndex((p) => p.kind === "line" && Math.abs(p.a.x - lineX) < 0.01 && Math.abs(p.b.x - lineX) < 0.01);
    expect(crossing).toBeGreaterThanOrEqual(0);
    expect(Math.min(...own(prims).map((t) => prims.indexOf(t)))).toBeGreaterThan(crossing);
  });

  it("never covers its own text: its white patch comes first, and no line's background reaches the words of another", () => {
    const prims = spot(true, 4000, 5);
    const texts = own(prims);
    const first = Math.min(...texts.map((t) => prims.indexOf(t)));
    const patch = (p: Primitive) => p.kind === "fill" && p.grey === 1 && Math.abs(Math.max(...p.points.map((q) => q.y)) - Math.max(...texts.map((t) => t.at.y)) - 0.7) < 0.01;
    expect(prims.slice(0, first).filter(patch)).toHaveLength(1);
    expect(prims.slice(first).filter(patch)).toEqual([]);
    for (const [i, t] of texts.entries()) {
      // What the page paints behind a later line: from 1.16 of its height above its baseline to 0.4 below.
      for (const later of texts.slice(i + 1)) expect(later.at.y - 1.16 * later.size >= t.at.y || later.at.y + 0.4 * later.size <= t.at.y - t.size).toBe(true);
    }
  });

  it("prints the same words in the same places", () => {
    const words = (prims: readonly Primitive[]) => own(prims).map((t) => [t.text, t.at.x, t.at.y]).sort();
    expect(words(spot(true))).toEqual(words(spot(false)));
    expect(words(spot(true))).toHaveLength(lines);
  });
});
