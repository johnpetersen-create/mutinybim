import { fitWallCandidates, readScanCloud, scanCut, scanWallDeviation, writeLas12, type Command, type ScanCloud, type ScanLink, type WallFit } from "@permitzip/bim-kernel";

/**
 * G-928: scan to walls (#2272, first slice). A made-up point cloud of one room, linked as a reference and read the
 * way a script's run reads it: cut at 1.2 m, straight wall candidates fitted to the cut, and how far each candidate's
 * faces would sit from the scan. Nothing is placed: the sheet shows what the fit proposes.
 *
 * The cloud is synthetic, never a real scan: a 6 m by 4 m room (centre lines) with 200 mm walls, a 100 mm partition
 * with a door in it, a floor and a ceiling, every point jittered by a seeded generator. The east wall bows 12 mm at
 * its middle, so the deviation table has a wall that isn't straight. `packages/bim-script/examples/fixtures/
 * scan-room-synthetic.las` is these points written by `writeLas12`; `showcase-scan.test.ts` fails when they disagree.
 */
const SHEET = "sheet-g928-scan-to-walls";
const CANDIDATES = "view-g928-scan-candidates";
const DEVIATION = "view-g928-scan-deviation";
export const SCAN_SHOWCASE_SHEET = SHEET;
export const SCAN_SHOWCASE_VIEWS = { candidates: CANDIDATES, deviation: DEVIATION } as const;
/** The fixture's file name under packages/bim-script/examples/fixtures. */
export const SCAN_SHOWCASE_FILE = "scan-room-synthetic.las";
/** Where the cut is taken and how thick it is, mm above Level 1. */
export const SCAN_SHOWCASE_CUT = { atMm: 1200, thicknessMm: 100 } as const;

/** The synthetic room's points in metres, in the file's own frame (the room's south-west centre-line corner at 0, 0). */
export function syntheticScanPoints(): [number, number, number][] {
  let seed = 2272;
  const random = () => {
    seed = (seed + 0x6d2b79f5) >>> 0;
    let t = seed;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const noise = (sigma: number) => sigma * Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
  const out: [number, number, number][] = [];
  const put = (x: number, y: number, z: number) => out.push([x + noise(0.002), y + noise(0.002), z + noise(0.002)]);
  const rows: number[] = [];
  for (let z = 0.15; z < 2.6; z += 0.15) rows.push(Math.round(z * 1000) / 1000);
  const step = 0.05;
  // A face along x at y, from x0 to x1, skipping [skip0, skip1].
  const faceX = (y: (x: number) => number, x0: number, x1: number, skip?: readonly [number, number]) => {
    for (const z of rows) for (let x = x0; x <= x1 + 1e-9; x += step) {
      const jx = x + (random() - 0.5) * 0.02;
      if (skip && jx > skip[0] && jx < skip[1]) continue;
      put(jx, y(jx), z);
    }
  };
  const faceY = (x: (y: number) => number, y0: number, y1: number, holes: readonly (readonly [number, number, number])[] = []) => {
    for (const z of rows) for (let y = y0; y <= y1 + 1e-9; y += step) {
      const jy = y + (random() - 0.5) * 0.02;
      if (holes.some(([a, b, top]) => jy > a && jy < b && z < top)) continue;
      put(x(jy), jy, z);
    }
  };
  const bow = (y: number) => 0.012 * Math.sin((Math.PI * y) / 4);
  // South (y = 0) and north (y = 4) walls, 200 mm: outer and inner faces. The partition stands at x 3.45 to 3.55.
  faceX(() => -0.1, -0.1, 6.1);
  faceX(() => 0.1, 0.1, 5.9, [3.45, 3.55]);
  faceX(() => 4.1, -0.1, 6.1);
  faceX(() => 3.9, 0.1, 5.9, [3.45, 3.55]);
  // West (x = 0) and the bowed east (x = 6) walls.
  faceY(() => -0.1, -0.1, 4.1);
  faceY(() => 0.1, 0.1, 3.9);
  faceY((y) => 6.1 + bow(y), -0.1, 4.1);
  faceY((y) => 5.9 + bow(y), 0.1, 3.9);
  // The 100 mm partition at x = 3.5, with a 900 mm door from y 1.0 to 1.9, 2.1 m high.
  faceY(() => 3.45, 0.1, 3.9, [[1.0, 1.9, 2.1]]);
  faceY(() => 3.55, 0.1, 3.9, [[1.0, 1.9, 2.1]]);
  // Floor and ceiling inside the room, on a 200 mm grid.
  for (const z of [0, 2.7]) for (let x = 0.2; x < 5.85; x += 0.2) for (let y = 0.2; y < 3.85; y += 0.2) put(x, y, z);
  return out.map(([x, y, z]) => [Math.round(x * 1000) / 1000, Math.round(y * 1000) / 1000, Math.round(z * 1000) / 1000]);
}

/** The synthetic room written as a LAS 1.2 file: the fixture's bytes. */
export function syntheticScanLas(): Uint8Array {
  return writeLas12(syntheticScanPoints(), { generator: "MutinyBIM synthetic scan" });
}

/**
 * The Showcase's link to the synthetic scan: its digest, the unit and placement the person stated. Metres, and set
 * down 60 m west and 92 m north of the origin, clear of everything else in the Showcase.
 */
export const SCAN_SHOWCASE_LINK: ScanLink = {
  id: "showcase-scan",
  label: "Synthetic room scan (made up)",
  digest: "sha384:97071df87f512c5b7dedd6832a410a93eba387a348de3e7ebb66ed65f5cce038fdd0aa79581d8bccfb73a08feaae04fc",
  format: "las",
  units: "m",
  basis: { kind: "stated", translationMm: { x: -60000, y: 92000, z: 0 }, rotationDeg: 0 },
  synthetic: true,
};

/** The Showcase's scan as a run reads it. */
export function showcaseScanCloud(): ScanCloud {
  return readScanCloud(syntheticScanLas(), SCAN_SHOWCASE_LINK);
}

/** The candidates the fit proposes at the Showcase's cut. */
export function showcaseScanCandidates(cloud: ScanCloud = showcaseScanCloud()): WallFit[] {
  return fitWallCandidates(scanCut(cloud.points, SCAN_SHOWCASE_CUT.atMm, SCAN_SHOWCASE_CUT.thicknessMm));
}

const m = (mm: number) => (mm / 1000).toFixed(3);

/** The candidate table's rows. */
export function showcaseScanCandidateRows(candidates: readonly WallFit[] = showcaseScanCandidates()): Record<string, string>[] {
  return candidates.map((c, i) => ({
    no: String(i + 1),
    from: `${m(c.start.x)}, ${m(c.start.y)}`,
    to: `${m(c.end.x)}, ${m(c.end.y)}`,
    length: String(c.lengthMm),
    thickness: c.thicknessMm === null ? "One face seen" : String(c.thicknessMm),
    residual: c.residualMm.toFixed(1),
    confidence: c.confidence.toFixed(2),
    points: String(c.pointCount),
  }));
}

/** The deviation table's rows: each two-face candidate as if placed full height, against the whole sample. */
export function showcaseScanDeviationRows(cloud: ScanCloud = showcaseScanCloud(), candidates: readonly WallFit[] = showcaseScanCandidates(cloud), toleranceMm = 10): Record<string, string>[] {
  const walls = candidates.flatMap((c, i) => (c.thicknessMm === null ? [] : [{ id: String(i + 1), start: c.start, end: c.end, thicknessMm: c.thicknessMm, baseMm: 0, topMm: 2700 }]));
  return deviationRows(cloud, walls, toleranceMm);
}

/** How much too long the sheet draws one wall, mm, to show a length the scan never measured. */
const OVERRUN_MM = 1500;

/** The first candidate drawn too long past its end, on its own. */
export function showcaseScanOverrunRow(cloud: ScanCloud, candidates: readonly WallFit[]): Record<string, string>[] {
  const c = candidates.find((w) => w.thicknessMm !== null);
  if (!c || c.thicknessMm === null) return [];
  const k = 1 + OVERRUN_MM / c.lengthMm;
  const end = { x: c.start.x + (c.end.x - c.start.x) * k, y: c.start.y + (c.end.y - c.start.y) * k };
  return deviationRows(cloud, [{ id: `${candidates.indexOf(c) + 1}, DRAWN ${m(OVERRUN_MM)} M TOO LONG`, start: c.start, end, thicknessMm: c.thicknessMm, baseMm: 0, topMm: 2700 }], 10);
}

function deviationRows(cloud: ScanCloud, walls: Parameters<typeof scanWallDeviation>[1], toleranceMm: number): Record<string, string>[] {
  return scanWallDeviation(cloud.points, walls, toleranceMm).map((d) => ({
    no: d.wallId,
    points: String(d.pointCount),
    mean: d.meanMm === null ? "" : d.meanMm.toFixed(1),
    p95: d.p95Mm === null ? "" : d.p95Mm.toFixed(1),
    max: d.maxMm === null ? "" : d.maxMm.toFixed(1),
    beyond: String(d.beyondTolerance),
    unmeasured: d.unmeasured.length ? d.unmeasured.map((u) => `${m(u.fromMm)} to ${m(u.toMm)}`).join("; ") : "None",
    status: d.status === "within" ? `Within ${toleranceMm} mm` : d.status === "beyond" ? `Beyond ${toleranceMm} mm` : "No points",
  }));
}

const CANDIDATE_COLUMNS = [
  { key: "no", label: "NO." },
  { key: "from", label: "FROM (X, Y M)" },
  { key: "to", label: "TO (X, Y M)" },
  { key: "length", label: "LENGTH (MM)" },
  { key: "thickness", label: "THICKNESS (MM)" },
  { key: "residual", label: "RESIDUAL (MM)" },
  { key: "confidence", label: "CONFIDENCE" },
  { key: "points", label: "POINTS" },
];

const DEVIATION_COLUMNS = [
  { key: "no", label: "CANDIDATE" },
  { key: "points", label: "SCAN POINTS" },
  { key: "mean", label: "MEAN (MM)" },
  { key: "p95", label: "95% (MM)" },
  { key: "max", label: "MAX (MM)" },
  { key: "beyond", label: "BEYOND TOLERANCE" },
  { key: "unmeasured", label: "NOT MEASURED (M ALONG)" },
  { key: "status", label: "RESULT" },
];

function table(viewId: string, name: string, columns: readonly { key: string; label: string }[], rows: Record<string, string>[], footerNotes: string[]): Command {
  return {
    type: "create_view", viewId, name, viewType: "schedule",
    props: {
      discipline: "architecture",
      scheduleV2: {
        name,
        source: { kind: "static", columns: columns.map((c) => ({ ...c })), rows },
        columns: columns.map((c) => ({ id: c.key, kind: "field" as const, path: c.key, heading: c.label })),
        filters: [], sort: [], groups: [], grandTotals: false, itemize: true,
        presentation: { kind: "list" },
        display: { textSizeMm: 2.2, emptyText: "—" },
        footerNotes,
      },
    },
  };
}

/** Sheet G-928: the synthetic scan's wall candidates and their deviation, as a script reads them. */
export function showcaseScanToWallsSheet(): Command[] {
  const cloud = showcaseScanCloud();
  const candidates = showcaseScanCandidates(cloud);
  return [
    table(CANDIDATES, "Wall candidates fitted to the scan at 1.2 m", CANDIDATE_COLUMNS, showcaseScanCandidateRows(candidates), [
      `A 100 mm cut at 1.2 m above Level 1 through a ${cloud.points.length / 3}-point sample of the ${cloud.pointCount}-point file. Coordinates are in the model, after the stated placement.`,
      "Two faces a wall's thickness apart make one candidate on the line between them. CONFIDENCE scores the geometric fit from 0 to 1. Review both faces before placement.",
    ]),
    table(DEVIATION, "Deviation from the scan, tolerance 10 mm", DEVIATION_COLUMNS, [...showcaseScanDeviationRows(cloud, candidates), ...showcaseScanOverrunRow(cloud, candidates)], [
      "Each candidate as if placed from the floor to 2.7 m. A scan point counts for the wall whose face it is nearest, floor and ceiling left out.",
      "RESULT compares the largest distance with the tolerance. The east wall bows 12 mm at its middle in the scan, so the straight wall fitted to it is beyond 10 mm; a stray point near a corner can tip another.",
      "NOT MEASURED lists lengths over 250 mm with no scan point, from the wall's start. RESULT doesn't cover them. The last row draws one wall too long to show it.",
    ]),
    { type: "create_sheet", sheetId: SHEET, number: "G-928", name: "SCAN TO WALLS", discipline: "general", group: "General", sortOrder: 928, titleBlock: "ansi_b_mutinybim" },
    {
      type: "create_text_note", itemId: "note-g928-scan-to-walls", ownerId: SHEET, at: { x: 19, y: 21 }, width: 320, textSize: 2.5,
      paragraphs: [
        { runs: [{ text: "A LINKED POINT CLOUD, FITTED BEFORE ANY WALL IS PLACED. THE CLOUD IS MADE UP, NOT A REAL SCAN.", bold: true }] },
        { runs: [{ text: "The link names the LAS file by its digest and keeps the unit (metres) and placement the person stated: the file says neither, so neither is guessed. A script reads the same with building.scanSlice, building.fitWalls and building.scanDeviation, and places the walls it accepts through the normal preview and approval." }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-g928-scan-candidates", sheetId: SHEET, viewId: CANDIDATES, center: { x: 150, y: 75 }, title: "none" },
    { type: "place_viewport", viewportId: "vp-g928-scan-deviation", sheetId: SHEET, viewId: DEVIATION, center: { x: 150, y: 150 }, title: "none" },
  ];
}
