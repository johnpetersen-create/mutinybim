/**
 * @jest-environment node
 *
 * The isometric on a spool sheet (#2293): a 3D view cropped round the spool's
 * pipe and fittings, with everything else in that box hidden in the view, so
 * the shop sees the spool alone. Checked by what the saved view would draw.
 */
import {
  DEFAULT_SETTINGS, SPOOL_VALUE_KEY, buildSheetSceneFor, dimensionValues, executeCommand, sceneToSvg, sheetDrawingArea, sheetProof, spoolIsoAnnotations, spoolIsoCell, spoolIsoPicture, spoolIsoPictureOf, spoolIsoPictures, spoolTakeoff, view3dShownElements, withUpgradePolicy,
  type Command, type DrawingItem, type ModelState, type RunSize, type ViewElement,
} from "../src";

const FT = 304.8;
const IN = 25.4;
const STEEL = (inches: number): RunSize => ({ shape: "pipe", nominalMm: inches * IN, material: "steel", spec: "sch40" });
const SYS = { id: "chws", kind: "chilled_water_supply" as const, name: "Chilled Water Supply" };
const CELL = spoolIsoCell({ min: { x: 18.7, y: 18.7 }, max: { x: 795.7, y: 590.9 } });

function commit(m: ModelState, c: Command): ModelState {
  const r = withUpgradePolicy(() => true, () => executeCommand(m, c));
  if (!r.ok) throw new Error(`${c.type}: ${r.error.message}`);
  return r.model;
}

/**
 * A 4 in. steel header 20 ft east then 10 ft north at 2.5 m (h-s1, elbow h-f1,
 * h-s2), a 2 in. branch off a tee on h-s1 (b-s1), and a wall the branch passes.
 * SP-1 is h-s1 with its tee and elbow; SP-2 is h-s2.
 */
function model(): ModelState {
  let m: ModelState = { modelId: "spool-iso", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  m = commit(m, { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
  m = commit(m, { type: "route_run", idPrefix: "h", levelId: "lvl-1", domain: "pipe", size: STEEL(4), elevationMm: 2500, system: SYS, points: [{ x: 0, y: 0 }, { x: 20 * FT, y: 0 }, { x: 20 * FT, y: 10 * FT }] });
  m = commit(m, { type: "route_run", idPrefix: "b", levelId: "lvl-1", domain: "pipe", size: STEEL(2), system: SYS, from: { kind: "run_branch", segmentId: "h-s1" }, points: [{ x: 10 * FT, y: 0 }, { x: 10 * FT, y: -5 * FT }] });
  m = commit(m, { type: "create_element", elementId: "wall-1", kind: "wall", levelId: "lvl-1", placement: { kind: "line", start: { x: 5 * FT, y: -1 * FT }, end: { x: 15 * FT, y: -1 * FT } } });
  m = commit(m, { type: "set_element_values", elementIds: ["h-s1"], values: { [SPOOL_VALUE_KEY]: "SP-1" } });
  m = commit(m, { type: "set_element_values", elementIds: ["h-s2"], values: { [SPOOL_VALUE_KEY]: "SP-2" } });
  return m;
}

/** Save the picture as a 3D view, the way the spool sheet does, and list what it draws. */
function drawn(m: ModelState, number: string): string[] {
  const p = spoolIsoPicture(m, number, "M-601", CELL);
  if (!p) throw new Error(`no picture for ${number}`);
  let v = commit(m, { type: "create_3d_view", viewId: "iso", name: p.name, cropBox: p.cropBox, lookFrom: "south_west", projection: "orthographic", showCropBox: false });
  v = commit(v, { type: "set_view_properties", viewId: "iso", props: { detailLevel: "fine", scale: p.scale, ...(p.hiddenElementIds.length > 0 ? { hiddenElementIds: [...p.hiddenElementIds] } : {}) } });
  return view3dShownElements(v, v.elements.iso as ViewElement).map((e) => e.id).sort();
}

let base: ModelState;
beforeAll(() => {
  base = model();
});

describe("spoolIsoPicture", () => {
  it("crops round the spool's pipe and fittings and hides the rest of what is in the box", () => {
    const p = spoolIsoPicture(base, "SP-1", "M-601", CELL)!;
    const tee = Object.values(base.elements).find((e) => e.kind === "run_fitting" && e.host?.segmentId === "h-s1")!.id;
    expect(p.memberIds).toEqual(["h-f1", "h-s1", tee].sort());
    // The crop holds the 20 ft leg with room: 6096 mm plus the pipe and 300 mm each side.
    expect(p.cropBox.halfSize.x * 2).toBeGreaterThan(20 * FT);
    expect(p.cropBox.halfSize.x * 2).toBeLessThan(20 * FT + 1000);
    expect(p.cropBox.center.z).toBeCloseTo(2500, -1);
    // The branch and the wall reach into the box; SP-2's leg starts at the elbow, inside it too.
    expect(p.hiddenElementIds).toEqual(expect.arrayContaining(["b-s1", "wall-1", "h-s2"]));
    expect(p.hiddenElementIds).not.toEqual(expect.arrayContaining([tee]));
    expect(p.name).toBe("Spool SP-1 isometric (M-601)");
    expect(p.center.x).toBeGreaterThan(CELL.x);
  });

  it("draws the spool alone: its pipe and fittings and nothing else", () => {
    const tee = Object.values(base.elements).find((e) => e.kind === "run_fitting" && e.host?.segmentId === "h-s1")!.id;
    expect(drawn(base, "SP-1")).toEqual(["h-f1", "h-s1", tee].sort());
    expect(drawn(base, "SP-2")).toEqual(["h-s2"]);
  });

  it("fits a long straight spool into a narrow paper cell beyond the usual scales", () => {
    const m = commit(base, {
      type: "route_run", idPrefix: "rack", levelId: "lvl-1", domain: "pipe", size: STEEL(4), elevationMm: 2500,
      system: SYS, points: [{ x: 0, y: 4000 }, { x: 18000, y: 4000 }],
    });
    const spool = { number: "SP-3", segmentIds: ["rack-s1"], fittingIds: [] };
    const narrow = { ...CELL, width: 70, height: 150 };
    const picture = spoolIsoPictureOf(m, spool, "M-603", narrow)!;
    // Even the bare 18 m pipe projects to 81 mm on paper at 1:192.
    expect(18000 * Math.cos(Math.PI / 6) / picture.scale).toBeLessThan(narrow.width);
    const { x, y, z } = picture.cropBox.halfSize;
    expect((x + y) * Math.sqrt(3) / picture.scale).toBeLessThanOrEqual(narrow.width * 0.9);
    expect((x + y + 2 * z) / picture.scale).toBeLessThanOrEqual(narrow.height * 0.8);
  });

  it("does not offer an unplaceable picture for a collapsed or unreadable paper cell", () => {
    for (const width of [0, NaN, Infinity, 0.001]) {
      expect(spoolIsoPicture(base, "SP-1", "M-601", { ...CELL, width })).toBeNull();
    }
  });

  it("picks a larger scale for a shorter spool", () => {
    const long = spoolIsoPicture(base, "SP-1", "M-601", CELL)!;
    const short = spoolIsoPicture(base, "SP-2", "M-602", CELL)!;
    expect(short.scale).toBeLessThan(long.scale);
  });

  it("gives the same picture from the members before the number is stored", () => {
    const stored = spoolIsoPicture(base, "SP-2", "M-602", CELL);
    const unstored = { ...base, elements: { ...base.elements, "h-s2": { ...base.elements["h-s2"]!, values: {} } } } as ModelState;
    expect(spoolIsoPicture(unstored, "SP-2", "M-602", CELL)).toBeNull();
    expect(spoolIsoPictureOf(unstored, { number: "SP-2", segmentIds: ["h-s2"], fittingIds: [] }, "M-602", CELL)).toEqual(stored);
  });

  it("is null for a number no segment carries", () => {
    expect(spoolIsoPicture(base, "SP-9", "M-609", CELL)).toBeNull();
  });
});

it("isolates printed floor and ceiling bodies crossing the crop", () => {
  const outline = [{ x: 0, y: -500 }, { x: 2000, y: -500 }, { x: 2000, y: 500 }, { x: 0, y: 500 }];
  let m = commit(base, { type: "create_ceiling", ceilings: [{ ceilingId: "overhead", levelId: "lvl-1", outline, heightMm: 2700 }] });
  m = commit(m, { type: "create_level", levelId: "lvl-2", name: "Level 2", elevationMm: 2850 });
  m = commit(m, { type: "create_element", elementId: "deck", kind: "slab", levelId: "lvl-2", placement: { kind: "area", outline }, size: { thicknessMm: 200 } });
  const p = spoolIsoPicture(m, "SP-1", "M-601", CELL)!;
  expect(p.hiddenElementIds).toEqual(expect.arrayContaining(["overhead", "deck"]));
  expect(drawn(m, "SP-1")).toEqual(p.memberIds);
});

it("isolates the same bodies in a sheet batch as in separate views, including a missing spool", () => {
  const requests = ["SP-2", "absent", "SP-1"].map((spool, i) => ({ spool, sheetNumber: `M-${601 + i}` }));
  const pictures = spoolIsoPictures(base, requests, CELL);
  expect(pictures).toEqual(requests.map(({ spool, sheetNumber }) => spoolIsoPicture(base, spool, sheetNumber, CELL)));
});

it("reads a nearby unrelated wall once per batch, not once per picture", () => {
  const wall = base.elements["wall-1"];
  if (wall?.kind !== "wall") throw new Error("missing wall");
  const wallId = wall.id;
  let visits = 0;
  const recorded = { ...wall, get id() { visits++; return wallId; } };
  const m = { ...base, elements: { ...base.elements, "wall-1": recorded } };
  const spool = { number: "SP-1", segmentIds: ["h-s1"], fittingIds: [] };
  const sheet = (i: number) => ({ spool, sheetNumber: `M-${i + 600}` });
  spoolIsoPictures(m, [sheet(0)], CELL);
  const once = visits;
  expect(once).toBeGreaterThan(0);
  visits = 0;
  const many = spoolIsoPictures(m, Array.from({ length: 100 }, (_, i) => sheet(i)), CELL);
  expect(many.every((p) => p?.hiddenElementIds.includes("wall-1"))).toBe(true);
  expect(visits).toBeLessThanOrEqual(once);
});

describe("spoolIsoAnnotations (piece marks, fitting marks & cut-length dimensions)", () => {
  it("annotates the locked isometric with matching piece marks, fitting marks, and exact cut-length dimensions, passing Print Proof", () => {
    const sheetCell = spoolIsoCell(sheetDrawingArea({ props: { titleBlock: "ansi_b_mutinybim" } }));
    const p = spoolIsoPicture(base, "SP-1", "M-601", sheetCell)!;
    const takeoff = spoolTakeoff(base.elements, "SP-1");
    const plan = spoolIsoAnnotations(base, "iso-sp1", p, takeoff);

    expect(plan.pieces.map((x) => [x.pieceMark, x.dimensioned])).toEqual([["P1", true], ["P2", true]]);
    expect(plan.fittings.map((x) => x.mark)).toEqual(["F1", "F2"]);

    let m = commit(base, { type: "create_sheet", sheetId: "sheet-1", number: "M-601", name: "SPOOL SP-1", titleBlock: "ansi_b_mutinybim" });
    m = commit(m, { type: "create_3d_view", viewId: "iso-sp1", name: p.name, cropBox: p.cropBox, lookFrom: "south_west", projection: "orthographic", showCropBox: false });
    m = commit(m, { type: "set_view_properties", viewId: "iso-sp1", props: { detailLevel: "fine", scale: p.scale, hiddenElementIds: [...p.hiddenElementIds] } });
    for (const cmd of plan.commands) m = commit(m, cmd);
    m = commit(m, { type: "place_viewport", viewportId: "vp-1", sheetId: "sheet-1", viewId: "iso-sp1", center: p.center, scale: p.scale });

    const view = m.elements["iso-sp1"] as ViewElement;
    expect(view.props?.locked).toBe(true);

    // Every piece's 3D dimension measures its exact cutLengthMm from spoolTakeoff.
    for (const piece of plan.pieces) {
      const dimItem = m.elements[piece.dimensionItemId!] as DrawingItem;
      const measured = dimensionValues(m, view, dimItem);
      expect(measured).toHaveLength(1);
      expect(measured[0]).toBeCloseTo(piece.cutLengthMm, 1);
    }

    // Printed sheet SVG contains P1, P2, F1, F2 and passes Print Proof with zero collisions or overhangs.
    const svg = sceneToSvg(buildSheetSceneFor(m, "sheet-1", { projectName: "Test" })).replace(/\u00a0/g, " ");
    for (const mark of ["P1", "P2", "F1", "F2"]) expect(svg).toContain(mark);
    const bad = sheetProof(m, "sheet-1", { projectName: "Test" }).findings.filter((f) =>
      ["collision", "title_block_overflow", "viewport_overhang", "viewport_overlap", "note_overhang"].includes(f.kind),
    );
    expect(bad.map((f) => `${f.kind}: ${f.message}`)).toEqual([]);
  });

  it("annotates a rectangular and round duct spool isometric with piece/fitting marks and cut-length dimensions, passing Print Proof", () => {
    const DUCT_SYS = { id: "sa-iso", kind: "supply_air" as const, name: "Supply Air" };
    let m: ModelState = { modelId: "duct-iso", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: { ...DEFAULT_SETTINGS, unitSystem: "metric" } };
    m = commit(m, { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
    m = commit(m, {
      type: "route_run", idPrefix: "d", levelId: "lvl-1", domain: "duct", size: { shape: "rect", width: 600, height: 300 },
      elevationMm: 3000, system: DUCT_SYS, points: [{ x: 0, y: 0 }, { x: 4000, y: 0 }, { x: 4000, y: 2400 }],
    });
    m = commit(m, {
      type: "route_run", idPrefix: "db", levelId: "lvl-1", domain: "duct", size: { shape: "round", diameter: 300 },
      system: DUCT_SYS, from: { kind: "run_branch", segmentId: "d-s1" }, points: [{ x: 1800, y: 0 }, { x: 1800, y: -1500 }],
    });
    m = commit(m, { type: "set_element_values", elementIds: ["d-s1", "d-s2"], values: { [SPOOL_VALUE_KEY]: "DS-101" } });
    m = commit(m, { type: "set_element_values", elementIds: ["db-s1"], values: { [SPOOL_VALUE_KEY]: "DS-102" } });

    const sheetCell = spoolIsoCell(sheetDrawingArea({ props: { titleBlock: "ansi_b_mutinybim" } }));
    const p = spoolIsoPicture(m, "DS-101", "M-651", sheetCell)!;
    expect(p).not.toBeNull();
    expect(p.hiddenElementIds).toContain("db-s1");
    const takeoff = spoolTakeoff(m.elements, "DS-101", { units: "metric" });
    expect(takeoff.problems).toEqual([]);
    const plan = spoolIsoAnnotations(m, "iso-ds101", p, takeoff, { units: "metric" });
    expect(plan.pieces.map((x) => [x.pieceMark, x.dimensioned])).toEqual([["P1", true], ["P2", true]]);
    expect(plan.fittings.map((x) => x.mark)).toEqual(["F1", "F2"]);

    m = commit(m, { type: "create_sheet", sheetId: "sheet-d1", number: "M-651", name: "SPOOL DS-101", titleBlock: "ansi_b_mutinybim" });
    m = commit(m, {
      type: "add_field_block", itemId: "blk-d1", sheetId: "sheet-d1", at: { x: 19, y: 21 }, textSize: 2.8,
      block: { title: "SPOOL DS-101", subjectId: DUCT_SYS.id, template: "{spool_sheet.DS_101}" },
    });
    m = commit(m, { type: "create_3d_view", viewId: "iso-ds101", name: p.name, cropBox: p.cropBox, lookFrom: "south_west", projection: "orthographic", showCropBox: false });
    m = commit(m, { type: "set_view_properties", viewId: "iso-ds101", props: { detailLevel: "fine", scale: p.scale, hiddenElementIds: [...p.hiddenElementIds] } });
    for (const cmd of plan.commands) m = commit(m, cmd);
    m = commit(m, { type: "place_viewport", viewportId: "vp-d1", sheetId: "sheet-d1", viewId: "iso-ds101", center: p.center, scale: p.scale });

    const view = m.elements["iso-ds101"] as ViewElement;
    for (const piece of plan.pieces) {
      const dimItem = m.elements[piece.dimensionItemId!] as DrawingItem;
      const measured = dimensionValues(m, view, dimItem);
      expect(measured).toHaveLength(1);
      expect(measured[0]).toBeCloseTo(piece.cutLengthMm, 1);
    }

    const svg = sceneToSvg(buildSheetSceneFor(m, "sheet-d1", { projectName: "Duct Test" })).replace(/\u00a0/g, " ");
    for (const token of ["DS-101", "600X300", "P1", "P2", "F1", "F2"]) expect(svg).toContain(token);
    const bad = sheetProof(m, "sheet-d1", { projectName: "Duct Test" }).findings.filter((f) =>
      ["collision", "title_block_overflow", "viewport_overhang", "viewport_overlap", "note_overhang"].includes(f.kind),
    );
    expect(bad.map((f) => `${f.kind}: ${f.message}`)).toEqual([]);
  });
});
