/**
 * Idea bank #4, first step: read walls and doors from a one-sheet vector PDF.
 * The fixture (fixtures/one-sheet-plan.ts) is a real PDF built here and read
 * by the real PDF.js (in a child node: Jest cannot load its ES modules), then
 * through `extractPdfVectorsFromOps` and `readPlanFromVectors`.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { UnderlayVectorData } from "@permitzip/bim-kernel";
import { extractPdfVectorsFromOps, readPlanFromVectors, readRegisteredPlan, type PdfOperatorListLike, type PdfOpsTable, type PdfTextItemLike, type PlanRead } from "../src";
import { FOUR_ROOM_HATCH_LINES, FOUR_ROOM_MM_PER_POINT, FOUR_ROOM_ORIGIN_PT, buildFourRoomPlanPdf } from "./fixtures/four-room-plan";
import { DOOR2_HINGE, DOOR2_STRIKE, DOOR2_TIP, PLAN_MM_PER_POINT, PLAN_ORIGIN_MM, buildOneSheetPlanPdf } from "./fixtures/one-sheet-plan";

const ROOT = resolve(__dirname, "../../..");

async function readFixtureSheet(build: () => Promise<Uint8Array> = buildOneSheetPlanPdf): Promise<{ vectors: UnderlayVectorData; warnings: readonly string[] }> {
  const dir = mkdtempSync(join(tmpdir(), "mutiny-plan-pdf-"));
  try {
    const file = join(dir, "plan.pdf");
    writeFileSync(file, await build());
    const out = execFileSync(process.execPath, [join(__dirname, "fixtures", "pdf-operator-list.mjs"), file], { cwd: ROOT, encoding: "utf8", timeout: 60_000 });
    const page = JSON.parse(out) as { OPS: PdfOpsTable; opList: PdfOperatorListLike; textItems: PdfTextItemLike[]; width: number; height: number };
    return extractPdfVectorsFromOps(page.opList, page.OPS, page.textItems, page.width, page.height);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Shift a read back to the plan's own origin, so it compares with the drawing's numbers. */
function local(read: PlanRead) {
  const p = (q: { x: number; y: number }) => ({ x: q.x - PLAN_ORIGIN_MM.x, y: q.y - PLAN_ORIGIN_MM.y });
  return {
    walls: read.walls.map((w) => ({ start: p(w.start), end: p(w.end), thicknessMm: w.thicknessMm })),
    doors: read.doors.map((d) => ({ ...d, hinge: p(d.hinge), strike: p(d.strike), leafTip: p(d.leafTip) })),
  };
}

function expectPoint(actual: { x: number; y: number }, expected: readonly [number, number]) {
  expect(Math.abs(actual.x - expected[0])).toBeLessThanOrEqual(1);
  expect(Math.abs(actual.y - expected[1])).toBeLessThanOrEqual(1);
}

describe("registered CAD wall faces", () => {
  it.each(["mm", "m"] as const)("reads the same physical wall in %s", (cadUnit) => {
    const k = cadUnit === "m" ? 1000 : 1;
    const bounds = { minX: 0, minY: 0, maxX: 5000 / k, maxY: 200 / k };
    const vectors: UnderlayVectorData = {
      cadUnit, bounds, layers: [{ name: "Walls" }],
      segments: [[0, 0, 5000 / k, 0, 0], [0, 200 / k, 5000 / k, 200 / k, 0]],
    };
    const grid = (x: number, y: number) => ({ sheet: { x: x / k, y: y / k }, modelMm: { x, y } });
    const read = readRegisteredPlan(vectors, { controls: [grid(0, 0), grid(5000, 0), grid(0, 200)], crop: bounds, toleranceMm: 1 });
    expect(read.mmPerPoint).toBe(k);
    expect(read.walls).toMatchObject([{
      start: { x: 0, y: 100 }, end: { x: 5000, y: 100 }, thicknessMm: 200, confidence: "paired", segmentIds: ["s0", "s1"],
    }]);
  });

  it("accounts for lines on excluded layers by their original segment ids, even after cropping", () => {
    const crop = { minX: 0, minY: 0, maxX: 5000, maxY: 1000 };
    const vectors: UnderlayVectorData = {
      cadUnit: "mm", bounds: crop, layers: [{ name: "A-WALL" }, { name: "DETAIL" }],
      segments: [[0, 0, 5000, 0, 0], [0, 200, 5000, 200, 0], [0, 1000, 5000, 1000, 1]],
    };
    const layers = ["A-WALL"];
    const wall = { start: { x: 0, y: 100 }, end: { x: 5000, y: 100 }, thicknessMm: 200, confidence: "paired" };
    const read = readPlanFromVectors(vectors, { mmPerPoint: 1, layers });
    expect(read.walls).toMatchObject([{ ...wall, segmentIds: ["s0", "s1"] }]);
    expect(read.notes).toEqual([{ reason: expect.stringContaining("layers not named as wall layers"), segmentIds: ["s2"] }]);

    const grid = (x: number, y: number) => ({ sheet: { x, y }, modelMm: { x, y } });
    const cropped = readRegisteredPlan({
      ...vectors, bounds: { ...crop, minY: -500 }, segments: [[0, -500, 5000, -500, 1], ...vectors.segments],
    }, { crop, controls: [grid(0, 0), grid(5000, 0), grid(0, 1000)], toleranceMm: 1, layers });
    expect(cropped.walls).toMatchObject([{ ...wall, segmentIds: ["s1", "s2"] }]);
    expect(cropped.excludedSegments).toBe(1);
    expect(cropped.notes.filter((n) => n.reason.includes("layers not named as wall layers")).map((n) => n.segmentIds)).toEqual([["s3"]]);
    expect(cropped.notes).toContainEqual({ reason: expect.stringContaining("outside or crossing the window"), segmentIds: [] });
  });

  it.each([1000, 250])("retains both ends of a longer pair around a %i mm claim", (length) => {
    const end = 2500 + length;
    const vectors: UnderlayVectorData = {
      cadUnit: "mm", layers: [{ name: "Walls" }], bounds: { minX: 0, minY: 0, maxX: 6000, maxY: 200 },
      segments: [[0, 0, 6000, 0, 0], [6000, 200, 0, 200, 0], [end, 80, 2500, 80, 0]],
    };
    const read = readPlanFromVectors(vectors, { mmPerPoint: 1 });
    expect(read.walls).toMatchObject([
      { start: { x: 0, y: 100 }, end: { x: 2500, y: 100 }, thicknessMm: 200, segmentIds: ["s0", "s1"] },
      { start: { x: 2500, y: 40 }, end: { x: end, y: 40 }, thicknessMm: 80, segmentIds: ["s0", "s2"] },
      { start: { x: end, y: 100 }, end: { x: 6000, y: 100 }, thicknessMm: 200, segmentIds: ["s0", "s1"] },
    ]);
  });
});

describe("reading walls and doors from a one-sheet vector PDF", () => {
  let sheet: { vectors: UnderlayVectorData; warnings: readonly string[] };
  beforeAll(async () => {
    sheet = await readFixtureSheet();
  }, 90_000);

  it("reads the sheet's linework and text through PDF.js", () => {
    expect(sheet.warnings).toEqual([]);
    expect(sheet.vectors.segments.length).toBeGreaterThanOrEqual(16 + 2 + 16);
    expect(sheet.vectors.texts?.map((t) => t.text)).toEqual(expect.arrayContaining(["OFFICE 101"]));
  });

  it("reads the room's four walls, joined at their corners, each 200 mm thick", () => {
    const read = readPlanFromVectors(sheet.vectors, { mmPerPoint: PLAN_MM_PER_POINT });
    const { walls } = local(read);
    expect(walls).toHaveLength(4);
    const expected: Array<readonly [readonly [number, number], readonly [number, number]]> = [
      [[0, 0], [0, 4000]],
      [[0, 0], [6000, 0]],
      [[0, 4000], [6000, 4000]],
      [[6000, 0], [6000, 4000]],
    ];
    expected.forEach(([s, e], i) => {
      expectPoint(walls[i]!.start, s);
      expectPoint(walls[i]!.end, e);
      expect(Math.abs(walls[i]!.thicknessMm - 200)).toBeLessThanOrEqual(1);
    });
    expect(read.notes).toEqual([]);
  });

  it("reads both doors with hinge, strike, leaf and the wall each opens in", () => {
    const read = readPlanFromVectors(sheet.vectors, { mmPerPoint: PLAN_MM_PER_POINT });
    const { walls, doors } = local(read);
    expect(doors).toHaveLength(2);
    const [d1, d2] = [...doors].sort((a, b) => a.hinge.x - b.hinge.x);

    // Door 1: bottom wall, fully open, opening x 1000 to 1900.
    expectPoint(d1!.hinge, [1000, 100]);
    expectPoint(d1!.strike, [1900, 100]);
    expectPoint(d1!.leafTip, [1000, 1000]);
    expect(Math.abs(d1!.widthMm - 900)).toBeLessThanOrEqual(1);
    expect(Math.abs(d1!.swingDeg - 90)).toBeLessThanOrEqual(0.5);
    expectPoint(walls[d1!.wallIndex!]!.end, [6000, 0]);
    expectPoint(walls[d1!.wallIndex!]!.start, [0, 0]);
    expect(Math.abs(d1!.centerAlongWallMm! - 1450)).toBeLessThanOrEqual(1);

    // Door 2: right wall, drawn 83.5 degrees open, leaf and swing in one path.
    expectPoint(d2!.hinge, DOOR2_HINGE);
    expectPoint(d2!.strike, DOOR2_STRIKE);
    expectPoint(d2!.leafTip, DOOR2_TIP);
    expect(Math.abs(d2!.widthMm - 900)).toBeLessThanOrEqual(1);
    expect(Math.abs(d2!.swingDeg - 83.5)).toBeLessThanOrEqual(0.5);
    expectPoint(walls[d2!.wallIndex!]!.start, [6000, 0]);
    expectPoint(walls[d2!.wallIndex!]!.end, [6000, 4000]);
    expect(Math.abs(d2!.centerAlongWallMm! - 1950)).toBeLessThanOrEqual(1);
  });

  it("says when a swing has no leaf instead of dropping it, and keeps the wall broken there", () => {
    // The same sheet without door 1's leaf line (hinge (1000,100) to (1000,1000), in sheet points).
    const k = PLAN_MM_PER_POINT;
    const hx = (PLAN_ORIGIN_MM.x + 1000) / k;
    const isLeaf = ([ax, ay, bx, by]: readonly number[]) =>
      Math.abs(ax! - hx) < 0.01 && Math.abs(bx! - hx) < 0.01 && Math.abs(Math.min(ay!, by!) - (PLAN_ORIGIN_MM.y + 100) / k) < 0.01 && Math.abs(Math.max(ay!, by!) - (PLAN_ORIGIN_MM.y + 1000) / k) < 0.01;
    const vectors = { ...sheet.vectors, segments: sheet.vectors.segments.filter((s) => !isLeaf(s)) };
    expect(vectors.segments.length).toBe(sheet.vectors.segments.length - 1);
    const read = readPlanFromVectors(vectors, { mmPerPoint: k, units: "metric" });
    expect(read.doors).toHaveLength(1);
    expect(read.notes).toHaveLength(1);
    expect(read.notes[0]!.segmentIds.length).toBeGreaterThanOrEqual(4);
    expect(read.notes[0]!.reason).toMatch(/^A door swing centred at \([^()]+, [^()]+\) from the sheet origin has no leaf line from its centre to the end of the arc, so it was not read as a door\. Draw the leaf, or place this door by hand\.$/);
    // With no door to bridge it, the bottom wall reads as the two pieces either side of the opening.
    expect(local(read).walls).toHaveLength(5);
  });

  const controls = [
    { sheet: { x: 100, y: 100 }, modelMm: { x: 10, y: 20 } },
    { sheet: { x: 100 + 6000 / PLAN_MM_PER_POINT, y: 100 }, modelMm: { x: 10, y: 6020 } },
    { sheet: { x: 100, y: 100 + 4000 / PLAN_MM_PER_POINT }, modelMm: { x: -3990, y: 20 } },
  ];
  const frame = { controls, toleranceMm: 1, crop: { minX: 80, minY: 80, maxX: 498, maxY: 360 } };
  it("checks a rotated frame on the PDF, excludes an inset and maps both door ends", () => {
    const read = readRegisteredPlan({ ...sheet.vectors, segments: [...sheet.vectors.segments,
      [500, 300, 600, 300, 0], [500, 310, 600, 310, 0], [450, 310, 510, 310, 0]] }, frame);
    expect(read.excludedSegments).toBe(3);
    expect(read.mmPerPoint).toBeCloseTo(PLAN_MM_PER_POINT);
    expect(Math.max(...read.residualsMm)).toBeLessThan(1);
    expect(read.walls).toHaveLength(4);
    expect(read.doors).toHaveLength(2);
    const bottom = read.doors.find(d => d.hinge.y < 2000)!;
    expectPoint(bottom.hinge, [-90, 1020]);
    expectPoint(bottom.strike, [-90, 1920]);
    expectPoint(bottom.leafTip, [-990, 1020]);
    expect(read.labels.map(l => l.text)).toContain("OFFICE 101");
  });

  it("refuses a reflected, inconsistent or degenerate reference frame", () => {
    const check = (x: number, units?: "imperial" | "metric") => readRegisteredPlan(sheet.vectors, { ...frame, controls: [
      controls[0]!, controls[1]!, { ...controls[2]!, modelMm: { x, y: 20 } },
    ] }, units);
    expect(() => check(-3964.6, "imperial")).toThrow('Grid control 3 misses by 1"');
    expect(() => check(-3964.6, "metric")).toThrow("Grid control 3 misses by 25.4 mm");
    expect(() => check(4010)).toThrow("Grid control 3");
    expect(() => check(-3988)).toThrow("Grid control 3");
    expect(() => readRegisteredPlan(sheet.vectors, { ...frame, controls: [controls[0]!, ...controls] })).toThrow("distinct");
    expect(() => readRegisteredPlan(sheet.vectors, { ...frame, controls: [controls[0]!, controls[1]!, controls[0]!] })).toThrow("off the baseline");
    expect(() => readRegisteredPlan(sheet.vectors, { ...frame, toleranceMm: NaN })).toThrow("tolerance");
    expect(() => readRegisteredPlan({ ...sheet.vectors, segments: [] }, frame)).toThrow("No complete");
  });

  it("asks for the scale rather than guessing it", () => {
    expect(() => readPlanFromVectors(sheet.vectors, { mmPerPoint: 0 })).toThrow("Give the sheet scale as model millimetres per sheet point (17.639 at 1:50).");
  });
});

describe("a four-room vector PDF plan: each planted case in its confidence bucket or in notes (#2260)", () => {
  let sheet: { vectors: UnderlayVectorData; warnings: readonly string[] };
  beforeAll(async () => {
    sheet = await readFixtureSheet(buildFourRoomPlanPdf);
  }, 90_000);
  const k = FOUR_ROOM_MM_PER_POINT;
  const o = FOUR_ROOM_ORIGIN_PT;
  // Grid A/1 at the plan's origin, A/3 8000 mm east, C/1 6000 mm north: the frame is model mm with (0,0) at A/1.
  const frame = {
    crop: { minX: o.x - 20, minY: o.y - 20, maxX: o.x + 8300 / k, maxY: o.y + 6300 / k }, toleranceMm: 1,
    controls: [
      { sheet: { x: o.x, y: o.y }, modelMm: { x: 0, y: 0 } },
      { sheet: { x: o.x + 8000 / k, y: o.y }, modelMm: { x: 8000, y: 0 } },
      { sheet: { x: o.x, y: o.y + 6000 / k }, modelMm: { x: 0, y: 6000 } },
    ],
  };
  const key = (w: { start: { x: number; y: number }; end: { x: number; y: number } }) =>
    [w.start.x, w.start.y, w.end.x, w.end.y].map((n) => Math.round(n / 10) * 10).join(",");

  it("reads ten paired walls, the broken one as gap_closed and the one-line wall as single_face", () => {
    const read = readRegisteredPlan(sheet.vectors, frame, "metric");
    const by = (c: string) => read.walls.filter((w) => w.confidence === c).map(key).sort();
    expect(by("paired")).toEqual([
      "0,0,0,3000", "0,3000,0,6000", "0,3000,4000,3000", "0,6000,4000,6000", "4000,0,4000,3000",
      "4000,0,8000,0", "4000,3000,4000,6000", "4000,3000,8000,3000", "8000,0,8000,3000", "8000,3000,8000,6000",
    ].sort());
    expect(by("gap_closed")).toEqual(["0,0,4000,0"]);
    const gap = read.walls.find((w) => w.confidence === "gap_closed")!;
    expect(gap.gapMm).toBeCloseTo(200, 0);
    expect(gap.segmentIds).toHaveLength(4);
    expect(by("single_face")).toEqual(["4000,6000,8000,6000"]);
    const single = read.walls.find((w) => w.confidence === "single_face")!;
    expect(single.thicknessMm).toBeCloseTo(200, 0);
    expect(single.segmentIds).toHaveLength(1);
    expect(by("layer_only")).toEqual([]);
    for (const w of read.walls.filter((x) => x.confidence === "paired")) expect(w.segmentIds.length).toBeGreaterThanOrEqual(2);
    expect(read.walls.map((w) => w.id)).toEqual(read.walls.map((_, n) => `W${n + 1}`));
  });

  it("puts the hatch in notes with every one of its segment ids, and reads the room labels", () => {
    const read = readRegisteredPlan(sheet.vectors, frame, "metric");
    expect(read.notes).toHaveLength(1);
    expect(read.notes[0]!.reason).toMatch(/^A hatch of evenly spaced parallel lines between .+ is not a wall and was not read\.$/);
    expect(read.notes[0]!.segmentIds).toHaveLength(FOUR_ROOM_HATCH_LINES.length);
    const used = new Set(read.walls.flatMap((w) => w.segmentIds));
    for (const id of read.notes[0]!.segmentIds) expect(used.has(id)).toBe(false);
    // Every segment on the sheet is accounted for: in a wall or in a note.
    expect(used.size + read.notes[0]!.segmentIds.length).toBe(sheet.vectors.segments.length);
    expect(read.labels.map((l) => l.text).sort()).toEqual(["OFFICE 101", "OFFICE 102", "STORE 103", "STORE 104"]);
    const l101 = read.labels.find((l) => l.text === "OFFICE 101")!;
    expect(Math.abs(l101.at.x - 1500)).toBeLessThan(5);
    expect(Math.abs(l101.at.y - 1500)).toBeLessThan(5);
  });

  it("bridges no gap when maxGapMm is 0, and reads a lone line on a named wall layer as layer_only", () => {
    const strict = readRegisteredPlan(sheet.vectors, { ...frame, maxGapMm: 0 }, "metric");
    expect(strict.walls.filter((w) => w.confidence === "gap_closed")).toEqual([]);
    expect(strict.walls.filter((w) => key(w) === "0,0,1500,0" || key(w) === "1500,0,4000,0" || key(w) === "1700,0,4000,0").length).toBe(2);
    // A lone 2000 mm line on layer A-WALL, far from every wall.
    const lone: readonly [number, number, number, number, number] = [o.x + 2000 / k, o.y + 7000 / k, o.x + 4000 / k, o.y + 7000 / k, 1];
    const vectors = { ...sheet.vectors, layers: [{ name: "PDF" }, { name: "A-WALL" }], segments: [
      ...sheet.vectors.segments.map((s) => [s[0], s[1], s[2], s[3], 1] as const), lone] };
    const named = readRegisteredPlan(vectors, { ...frame, crop: { ...frame.crop, maxY: o.y + 7500 / k }, layers: ["a-wall"] }, "metric");
    const layerOnly = named.walls.filter((w) => w.confidence === "layer_only");
    expect(layerOnly.map(key)).toEqual(["2000,7000,4000,7000"]);
    expect(layerOnly[0]!.segmentIds).toEqual([`s${vectors.segments.length - 1}`]);
    const unnamed = readRegisteredPlan(vectors, { ...frame, crop: { ...frame.crop, maxY: o.y + 7500 / k } }, "metric");
    expect(unnamed.walls.filter((w) => w.confidence === "layer_only")).toEqual([]);
    expect(unnamed.notes.some((n) => n.segmentIds.join() === `s${vectors.segments.length - 1}` && /no partner face/.test(n.reason))).toBe(true);
  });
});
