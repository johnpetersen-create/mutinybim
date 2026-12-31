/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/**
 * Issue #2260 (Later Step 2):
 * Joins drawing tags (#2183) and plumbing fixture symbols (#2191) into the unified
 * read-only `documents.readPlan` report using the exact checked grid-control frame
 * and `crop` window.
 */
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { DEFAULT_SETTINGS, asRevision, executeCommand, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { measureIn, type Measure } from "@permitzip/bim-units";
import {
  defineScript,
  documents,
  equipment,
  runScript,
  searchReference,
  sliceModel,
  type RegisteredPlanReport,
} from "../src";

const PIN = `sha256:${"8".repeat(64)}`;
const LEVEL = "L1";
const MM_PER_PT = (25.4 / 72) * 50; // 1:50 PDF

function apply(model: ModelState, command: Command): ModelState {
  const result = withUpgradePolicy(() => true, () => executeCommand(model, command));
  if (!result.ok) throw new Error(result.error.message);
  return result.model;
}

function base(): ModelState {
  return apply(
    { modelId: "plan-read-fixtures-tags", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS },
    { type: "create_level", levelId: LEVEL, name: "Level 1", elevationMm: 0 },
  );
}

type Seg = { x1: number; y1: number; x2: number; y2: number; layer: string };
const mmOf = (m: Measure) => measureIn(m, "mm");

function segScaled(k: number, layer: string, a: readonly [number, number], b: readonly [number, number]): Seg {
  return { x1: a[0] / k, y1: a[1] / k, x2: b[0] / k, y2: b[1] / k, layer };
}

function box(k: number, layer: string, x: number, y: number, w: number, h: number): Seg[] {
  return [
    segScaled(k, layer, [x, y], [x + w, y]),
    segScaled(k, layer, [x + w, y], [x + w, y + h]),
    segScaled(k, layer, [x + w, y + h], [x, y + h]),
    segScaled(k, layer, [x, y + h], [x, y]),
  ];
}

function circle(k: number, layer: string, cx: number, cy: number, r: number): Seg[] {
  return Array.from({ length: 16 }, (_, i) =>
    segScaled(
      k,
      layer,
      [cx + r * Math.cos((i * Math.PI) / 8), cy + r * Math.sin((i * Math.PI) / 8)],
      [cx + r * Math.cos(((i + 1) * Math.PI) / 8), cy + r * Math.sin(((i + 1) * Math.PI) / 8)],
    ),
  );
}

function arc(k: number, layer: string, cx: number, cy: number, r: number, a0Deg: number, a1Deg: number, steps = 8): Seg[] {
  return Array.from({ length: steps }, (_, i) => {
    const t0 = ((a0Deg + ((a1Deg - a0Deg) * i) / steps) * Math.PI) / 180;
    const t1 = ((a0Deg + ((a1Deg - a0Deg) * (i + 1)) / steps) * Math.PI) / 180;
    return segScaled(k, layer, [cx + r * Math.cos(t0), cy + r * Math.sin(t0)], [cx + r * Math.cos(t1), cy + r * Math.sin(t1)]);
  });
}

/**
 * 8000 x 5000 mm room (200 mm walls) with:
 * - South wall (y=0): swing door at x=1000..1900
 * - North wall (y=5000): glazed window at x=3000..4600
 * - Fixtures on A-FIXT inside room:
 *   - WC at (1400, 3800), 700x450, tank on west (-x) -> backDeg = 180
 *   - Lavatory at (3200, 3800), 600x450
 *   - Double-bowl sink at (6200, 2600), 1200x600
 *   - Locker bank at (6200, 900), 1800x450, 6 leaves
 * - Out-of-crop fixture at (12000, 2500): single-bowl sink (MUST be excluded by crop)
 */
function buildUnifiedPlanVectors(k: number) {
  const W = "A-WALL";
  const D = "A-DOOR";
  const G = "A-GLAZ";
  const F = "A-FIXT";
  const T = "P-TEXT";

  const wallsAndOpenings: Seg[] = [
    // South wall broken at door 1000..1900
    segScaled(k, W, [-100, -100], [1000, -100]),
    segScaled(k, W, [1900, -100], [8100, -100]),
    segScaled(k, W, [100, 100], [1000, 100]),
    segScaled(k, W, [1900, 100], [7900, 100]),
    segScaled(k, W, [1000, -100], [1000, 100]),
    segScaled(k, W, [1900, -100], [1900, 100]),
    // Swing door
    ...arc(k, D, 1000, 100, 900, 0, 90),
    segScaled(k, D, [1000, 100], [1000, 1000]),
    // North wall broken at window 3000..4600
    segScaled(k, W, [-100, 5100], [3000, 5100]),
    segScaled(k, W, [4600, 5100], [8100, 5100]),
    segScaled(k, W, [100, 4900], [3000, 4900]),
    segScaled(k, W, [4600, 4900], [7900, 4900]),
    segScaled(k, G, [3000, 4900], [3000, 5100]),
    segScaled(k, G, [4600, 4900], [4600, 5100]),
    segScaled(k, G, [3000, 4985], [4600, 4985]),
    segScaled(k, G, [3000, 5015], [4600, 5015]),
    // East & West walls
    segScaled(k, W, [8100, -100], [8100, 5100]),
    segScaled(k, W, [7900, 100], [7900, 4900]),
    segScaled(k, W, [-100, -100], [-100, 5100]),
    segScaled(k, W, [100, 100], [100, 4900]),
  ];

  // WC centred at (1400, 3800), 700x450, tank on -x end
  const wc: Seg[] = [
    ...box(k, F, 1050, 3575, 700, 450),
    segScaled(k, F, [1230, 3575], [1230, 4025]),
    ...circle(k, F, 1500, 3800, 160),
    ...circle(k, F, 1500, 3800, 35),
  ];
  // Lavatory centred at (3200, 3800), 600x450
  const lav: Seg[] = [
    ...box(k, F, 2900, 3575, 600, 450),
    ...circle(k, F, 3200, 3800, 160),
    ...circle(k, F, 3200, 3800, 30),
  ];
  // Double-bowl sink centred at (6200, 2600), 1200x600
  const sink: Seg[] = [
    ...box(k, F, 5600, 2300, 1200, 600),
    ...box(k, F, 5660, 2400, 500, 400),
    ...box(k, F, 6240, 2400, 500, 400),
    ...circle(k, F, 5910, 2600, 30),
    ...circle(k, F, 6490, 2600, 30),
  ];
  // 6-leaf locker bank centred at (6200, 900), 1800x450
  const lockers: Seg[] = [
    ...box(k, F, 5300, 675, 1800, 450),
    ...[1, 2, 3, 4, 5].map((n) => segScaled(k, F, [5300 + 300 * n, 675], [5300 + 300 * n, 1125])),
  ];
  // Out-of-crop single-bowl sink at (12000, 2500)
  const outOfCropSink: Seg[] = [
    ...box(k, F, 11700, 2250, 600, 500),
    ...circle(k, F, 12000, 2500, 30),
  ];

  const texts = [
    { x: 1400 / k, y: 3300 / k, text: "WC-1", height: 150 / k, layer: T }, // 275 mm below WC edge
    { x: 3200 / k, y: 3300 / k, text: "LAV-1", height: 150 / k, layer: T }, // 275 mm below LAV edge
    { x: 6200 / k, y: 2050 / k, text: "SK-1", height: 150 / k, layer: T }, // 250 mm below sink edge
    { x: 4000 / k, y: 2500 / k, text: "FD-1", height: 150 / k, layer: T }, // unrequested prefix -> note
    { x: 2500 / k, y: 2500 / k, text: "RESTROOM 101", height: 200 / k, layer: W },
    { x: 6200 / k, y: 1700 / k, text: "BREAK AREA 102", height: 200 / k, layer: W },
    // Out-of-crop texts: MUST be excluded from marks, counts, AND unrequested notes
    { x: 12000 / k, y: 2000 / k, text: "WC-99", height: 150 / k, layer: T },
    { x: 12000 / k, y: 1500 / k, text: "UR-1", height: 150 / k, layer: T },
  ];

  return {
    layers: [{ name: W }, { name: D }, { name: G }, { name: F }, { name: T }],
    segments: [...wallsAndOpenings, ...wc, ...lav, ...sink, ...lockers, ...outOfCropSink],
    texts,
  };
}

describe("documents.readPlan unified walls + openings + tags + fixtures (#2260)", () => {
  it("stays 100% backwards compatible when tags and fixtures are omitted", async () => {
    const k = MM_PER_PT;
    const script = defineScript({
      kind: "inspect",
      reads: { levels: true, kinds: ["drawing_underlay"] },
      parameters: {},
      run(ctx) {
        const id = documents.linkCad(ctx, {
          id: "plan-compat", name: "Compat.pdf", format: "pdf", host: { kind: "level", level: LEVEL }, paperScale: "1:50",
          vectors: buildUnifiedPlanVectors(k),
        });
        const grid = (mx: number, my: number) => ({ sheet: { x: mx / k, y: my / k }, modelMm: { x: mx, y: my } });
        const plan = documents.readPlan(ctx, id, {
          crop: { minX: -200 / k, minY: -200 / k, maxX: 8200 / k, maxY: 5200 / k },
          controls: [grid(0, 0), grid(8000, 0), grid(0, 5000)],
          toleranceMm: 2,
          layers: ["A-WALL"],
        });
        ctx.report("compat", plan);
      },
    });

    const out = await runScript(script, { slice: sliceModel(base(), script.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: PIN });
    if (out.kind !== "edits") throw new Error(`expected edits, got ${out.kind}`);
    const plan = out.report?.[0]?.value as RegisteredPlanReport;
    expect(plan.tags).toBeUndefined();
    expect(plan.fixtures).toBeUndefined();
    expect(plan.walls).toHaveLength(4);
    expect(plan.doors).toHaveLength(1);
    expect(plan.windows).toHaveLength(1);
    expect(plan.summary).toEqual({
      walls: 4,
      doors: 1,
      windows: 1,
      labels: plan.labels.length,
      tags: 0,
      fixtures: 0,
      linkedFixtures: 0,
      notes: plan.notes.length,
    });
  });

  it("joins walls, door, window, room labels, drawing tags and fixture symbols in one read-only report", async () => {
    const k = MM_PER_PT;
    // First persist the underlay so the inspect script runs strictly read-only.
    const setup = defineScript({
      kind: "layout",
      reads: { levels: true, kinds: ["drawing_underlay"] },
      parameters: {},
      run(ctx) {
        documents.linkCad(ctx, {
          id: "plan-unified", name: "P-101_Unified.pdf", format: "pdf", host: { kind: "level", level: LEVEL }, paperScale: "1:50",
          vectors: buildUnifiedPlanVectors(k),
        });
      },
    });
    const setupOut = await runScript(setup, { slice: sliceModel(base(), setup.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: PIN });
    if (setupOut.kind !== "edits") throw new Error("setup failed");
    const withUnderlay = setupOut.batches.reduce(apply, base());

    const inspect = defineScript({
      kind: "inspect",
      reads: { levels: true, kinds: ["drawing_underlay"] },
      parameters: {},
      run(ctx) {
        const grid = (mx: number, my: number) => ({ sheet: { x: mx / k, y: my / k }, modelMm: { x: mx, y: my } });
        const plan = documents.readPlan(ctx, "plan-unified", {
          crop: { minX: -200 / k, minY: -200 / k, maxX: 8200 / k, maxY: 5200 / k },
          controls: [grid(0, 0), grid(8000, 0), grid(0, 5000)],
          toleranceMm: 2,
          layers: ["A-WALL"],
          tags: { prefixes: ["WC", "LAV", "SK"], layers: ["P-TEXT"] },
          fixtures: { layers: ["A-FIXT"] },
        });
        ctx.report("unified", plan);
      },
    });

    const out = await runScript(inspect, { slice: sliceModel(withUnderlay, inspect.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: PIN });
    expect(out.kind).toBe("edits");
    if (out.kind !== "edits") throw new Error("expected edits");
    // Strictly read-only: zero edit batches staged.
    expect(out.batches).toEqual([]);

    const plan = out.report?.[0]?.value as RegisteredPlanReport;
    expect(plan.underlayId).toBe("plan-unified");
    expect(plan.levelId).toBe(LEVEL);
    expect(plan.walls).toHaveLength(4);
    expect(plan.doors).toHaveLength(1);
    expect(plan.windows).toHaveLength(1);

    // Tags section: in-crop only (WC-99 & UR-1 outside crop excluded from marks AND notes).
    expect(plan.tags).toBeDefined();
    expect(plan.tags!.sourceUnit).toBe("pdf-point");
    expect(plan.tags!.marks.map((t) => [t.mark, t.textId, t.atMm.x, t.atMm.y, t.nearestLabel?.text])).toEqual([
      ["LAV-1", "t1", 3200, 3300, "RESTROOM 101"],
      ["SK-1", "t2", 6200, 2050, "BREAK AREA 102"],
      ["WC-1", "t0", 1400, 3300, "RESTROOM 101"],
    ]);
    expect(plan.tags!.counts).toEqual([
      { mark: "LAV-1", count: 1 },
      { mark: "SK-1", count: 1 },
      { mark: "WC-1", count: 1 },
    ]);
    // Only in-crop unrequested tag FD-1 is noted; out-of-crop UR-1 is excluded!
    expect(plan.tags!.notes).toEqual(['1 tag with the prefix FD (FD-1) was not read. Add "FD" to prefixes to read it.']);

    // Fixtures section: in-crop only (out-of-crop sink at x=12000 excluded!).
    expect(plan.fixtures).toBeDefined();
    expect(plan.fixtures!.sourceUnit).toBe("pdf-point");
    expect(plan.fixtures!.symbols.map((s) => ({
      id: s.id,
      kind: s.kind,
      atMm: s.atMm,
      backDeg: s.backDeg,
      bowls: s.bowls,
      leaves: s.leaves,
      matchedTag: s.matchedTag?.mark ?? null,
      nearestLabel: s.nearestLabel?.text ?? null,
      hasSegments: s.segmentIds.length > 0 && s.segmentIds.every((id) => /^s\d+$/.test(id)),
    }))).toEqual([
      { id: "FIX1", kind: "water_closet", atMm: { x: 1400, y: 3800 }, backDeg: 180, bowls: undefined, leaves: undefined, matchedTag: "WC-1", nearestLabel: "RESTROOM 101", hasSegments: true },
      { id: "FIX2", kind: "lavatory", atMm: { x: 3200, y: 3800 }, backDeg: undefined, bowls: undefined, leaves: undefined, matchedTag: "LAV-1", nearestLabel: "RESTROOM 101", hasSegments: true },
      { id: "FIX3", kind: "locker_bank", atMm: { x: 6200, y: 900 }, backDeg: undefined, bowls: undefined, leaves: 6, matchedTag: null, nearestLabel: "BREAK AREA 102", hasSegments: true },
      { id: "FIX4", kind: "sink", atMm: { x: 6200, y: 2600 }, backDeg: undefined, bowls: 2, leaves: undefined, matchedTag: "SK-1", nearestLabel: "BREAK AREA 102", hasSegments: true },
    ]);
    expect(plan.fixtures!.counts).toEqual([
      { kind: "lavatory", count: 1 },
      { kind: "locker_bank", count: 1 },
      { kind: "sink", count: 1 },
      { kind: "water_closet", count: 1 },
    ]);
    expect(plan.fixtures!.notes).toEqual([]);

    // Combined summary matches every section.
    expect(plan.summary).toEqual({
      walls: 4,
      doors: 1,
      windows: 1,
      labels: 6,
      tags: 3,
      fixtures: 4,
      linkedFixtures: 3,
      notes: plan.notes.length + plan.tags!.notes.length + plan.fixtures!.notes.length,
    });
  });

  it("projects tags and fixtures through rotated and translated grid controls, matching walls and labels", async () => {
    const k = 1; // DXF in mm
    const offset = { x: 10_000, y: 5_000 };
    // Rotate +90 deg CCW about sheet origin, then translate by offset: (sx, sy) -> (10000 - sy, 5000 + sx)
    const grid = (sx: number, sy: number) => ({
      sheet: { x: sx, y: sy },
      modelMm: { x: offset.x - sy, y: offset.y + sx },
    });

    const script = defineScript({
      kind: "layout",
      reads: { levels: true, kinds: ["drawing_underlay", "part_type", "part"] },
      parameters: {},
      run(ctx) {
        const id = documents.linkCad(ctx, {
          id: "dxf-rot", name: "Rotated.dxf", format: "dxf", host: { kind: "level", level: LEVEL }, cadUnit: "mm",
          vectors: buildUnifiedPlanVectors(k),
        });
        const plan = documents.readPlan(ctx, id, {
          crop: { minX: -200, minY: -200, maxX: 8200, maxY: 5200 },
          controls: [grid(0, 0), grid(8000, 0), grid(0, 5000)],
          toleranceMm: 2,
          layers: ["A-WALL"],
          tags: { prefixes: ["WC", "LAV", "SK"], layers: ["P-TEXT"] },
          fixtures: { layers: ["A-FIXT"] },
        });
        // Place the recognized WC using its joined `at`, `backDeg`, and `matchedTag` directly.
        const wc = plan.fixtures!.symbols.find((s) => s.kind === "water_closet")!;
        const placed = equipment.place(ctx, {
          level: plan.levelId,
          type: "builtin:plumbing-wc-flush-tank@1",
          at: wc.at,
          rotationDeg: wc.backDeg! - 90,
          ...(wc.matchedTag ? { mark: wc.matchedTag.mark } : {}),
        });
        ctx.report("rotated", { plan, placedId: placed.id });
      },
    });

    const initial = base();
    const out = await runScript(script, { slice: sliceModel(initial, script.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: PIN });
    if (out.kind !== "edits") throw new Error("expected edits");
    const model = out.batches.reduce(apply, initial);
    const { plan, placedId } = out.report?.[0]?.value as { plan: RegisteredPlanReport; placedId: string };

    // WC at sheet (1400, 3800) rotated +90 deg + (10000, 5000) -> model (6200, 6400); backDeg 180 + 90 = 270.
    const wc = plan.fixtures!.symbols.find((s) => s.kind === "water_closet")!;
    expect(wc.atMm).toEqual({ x: 6200, y: 6400 });
    expect(mmOf(wc.at.x)).toBe(6200);
    expect(mmOf(wc.at.y)).toBe(6400);
    expect(wc.backDeg).toBe(270);
    expect(wc.matchedTag?.mark).toBe("WC-1");

    // Tag WC-1 at sheet (1400, 3300) -> model (6700, 6400).
    const wcTag = plan.tags!.marks.find((t) => t.mark === "WC-1")!;
    expect(wcTag.atMm).toEqual({ x: 6700, y: 6400 });

    const placedEl = model.elements[placedId];
    expect(placedEl?.kind).toBe("part");
    if (placedEl?.kind === "part") {
      expect(placedEl.mark).toBe("WC-1");
      expect(placedEl.position.x).toBe(6200);
      expect(placedEl.position.y).toBe(6400);
      expect(placedEl.rotationDeg).toBe(180);
    }
  });

  it("never guesses on ambiguous fixture-to-tag proximity, unresolved outlines, or tied room labels", async () => {
    const k = 1;
    const W = "A-WALL";
    const F = "A-FIXT";
    const T = "P-TEXT";

    // Two identical lavatories 1000 mm apart, with ONE tag centred symmetrically between them,
    // plus an unresolved 2-part outline (no drain), plus two room labels equidistant from the tag.
    const vectors = {
      layers: [{ name: W }, { name: F }, { name: T }],
      segments: [
        // Simple room box (200 mm thick walls)
        segScaled(k, W, [-100, -100], [6100, -100]), segScaled(k, W, [100, 100], [5900, 100]),
        segScaled(k, W, [-100, 4100], [6100, 4100]), segScaled(k, W, [100, 3900], [5900, 3900]),
        segScaled(k, W, [-100, -100], [-100, 4100]), segScaled(k, W, [100, 100], [100, 3900]),
        segScaled(k, W, [6100, -100], [6100, 4100]), segScaled(k, W, [5900, 100], [5900, 3900]),
        // Lavatory A centred at (1500, 2000), 600x450
        ...box(k, F, 1200, 1775, 600, 450), ...circle(k, F, 1500, 2000, 160), ...circle(k, F, 1500, 2000, 30),
        // Lavatory B centred at (2500, 2000), 600x450
        ...box(k, F, 2200, 1775, 600, 450), ...circle(k, F, 2500, 2000, 160), ...circle(k, F, 2500, 2000, 30),
        // Unresolved outline: 2 equal parts, no drain -> goes to fixtures.notes
        ...box(k, F, 4000, 1700, 1200, 600), segScaled(k, F, [4600, 1700], [4600, 2300]),
      ],
      texts: [
        // Symmetrically centred between Lavatory A (edge x=1800) and Lavatory B (edge x=2200)
        { x: 2000, y: 2000, text: "LAV-1", height: 120, layer: T },
        // Equidistant room labels (1000 mm north & south of LAV-1)
        { x: 2000, y: 3000, text: "NORTH BAY", height: 150, layer: W },
        { x: 2000, y: 1000, text: "SOUTH BAY", height: 150, layer: W },
      ],
    };

    const script = defineScript({
      kind: "inspect",
      reads: { levels: true, kinds: ["drawing_underlay"] },
      parameters: {},
      run(ctx) {
        const id = documents.linkCad(ctx, {
          id: "ambig", name: "Ambiguous.dxf", format: "dxf", host: { kind: "level", level: LEVEL }, cadUnit: "mm",
          vectors,
        });
        const plan = documents.readPlan(ctx, id, {
          crop: { minX: -200, minY: -200, maxX: 6200, maxY: 4200 },
          controls: [
            { sheet: { x: 0, y: 0 }, modelMm: { x: 0, y: 0 } },
            { sheet: { x: 6000, y: 0 }, modelMm: { x: 6000, y: 0 } },
            { sheet: { x: 0, y: 4000 }, modelMm: { x: 0, y: 4000 } },
          ],
          toleranceMm: 1,
          layers: [W],
          tags: { prefixes: ["LAV", "SH"], layers: [T] },
          fixtures: { layers: [F] },
        });
        ctx.report("ambig", plan);
      },
    });

    const out = await runScript(script, { slice: sliceModel(base(), script.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: PIN });
    if (out.kind !== "edits") throw new Error("expected edits");
    const plan = out.report?.[0]?.value as RegisteredPlanReport;

    // Neither lavatory is guessed as LAV-1; ambiguity is explicitly noted.
    expect(plan.fixtures!.symbols).toHaveLength(2);
    expect(plan.fixtures!.symbols.every((s) => s.matchedTag === null)).toBe(true);
    expect(plan.fixtures!.notes.some((n) => /equally close to fixtures FIX1, FIX2/.test(n))).toBe(true);
    expect(plan.fixtures!.notes.some((n) => /was not read as a sink or a locker bank/.test(n))).toBe(true);
    // Missing SH prefix is noted in tags.notes.
    expect(plan.tags!.notes.some((n) => /No SH tags were read/.test(n))).toBe(true);
    // Tied room labels -> nearestLabel is null (never guessed).
    expect(plan.tags!.marks[0]!.nearestLabel).toBeNull();
    expect(plan.summary.linkedFixtures).toBe(0);
  });

  it("rejects unknown or malformed options on tags and fixtures upfront via assertKnownOptions", async () => {
    const validFrame = {
      crop: { minX: 0, minY: 0, maxX: 100, maxY: 100 },
      controls: [
        { sheet: { x: 0, y: 0 }, modelMm: { x: 0, y: 0 } },
        { sheet: { x: 10, y: 0 }, modelMm: { x: 1000, y: 0 } },
        { sheet: { x: 0, y: 10 }, modelMm: { x: 0, y: 1000 } },
      ],
      toleranceMm: 2,
    };

    const tryCall = async (fn: (ctx: Parameters<Parameters<typeof defineScript>[0]["run"]>[0]) => void) => {
      const script = defineScript({
        kind: "inspect",
        reads: { levels: true, kinds: ["drawing_underlay"] },
        parameters: {},
        run: fn,
      });
      return runScript(script, { slice: sliceModel(base(), script.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: PIN });
    };

    await expect(tryCall((ctx) => void documents.readPlan(ctx, "missing", { ...validFrame, tags: { prefixes: ["WC"], layres: ["P-TEXT"] } as never }))).rejects.toThrow(/layres.*layers/);
    await expect(tryCall((ctx) => void documents.readPlan(ctx, "missing", { ...validFrame, fixtures: { layres: ["A-FIXT"] } as never }))).rejects.toThrow(/layres.*layers/);
    await expect(tryCall((ctx) => void documents.readPlan(ctx, "missing", { ...validFrame, tags: ["WC"] as never }))).rejects.toThrow(/tags must be an options object/);
    await expect(tryCall((ctx) => void documents.readPlan(ctx, "missing", { ...validFrame, fixtures: true as never }))).rejects.toThrow(/fixtures must be an options object/);
    await expect(tryCall((ctx) => void documents.readDrawingTags(ctx, "missing", { prefixes: ["WC"], bogus: 1 } as never))).rejects.toThrow(/bogus/);
  });

  it("fails closed on missing layers or invalid tag prefixes inside readPlan", async () => {
    const tryWith = async (extra: { tags?: { prefixes: string[]; layers?: string[] }; fixtures?: { layers?: string[] } }) => {
      const script = defineScript({
        kind: "inspect",
        reads: { levels: true, kinds: ["drawing_underlay"] },
        parameters: {},
        run(ctx) {
          const id = documents.linkCad(ctx, {
            id: "u1", name: "Plan.dxf", format: "dxf", host: { kind: "level", level: LEVEL }, cadUnit: "mm",
            vectors: buildUnifiedPlanVectors(1),
          });
          documents.readPlan(ctx, id, {
            crop: { minX: -200, minY: -200, maxX: 8200, maxY: 5200 },
            controls: [
              { sheet: { x: 0, y: 0 }, modelMm: { x: 0, y: 0 } },
              { sheet: { x: 8000, y: 0 }, modelMm: { x: 8000, y: 0 } },
              { sheet: { x: 0, y: 5000 }, modelMm: { x: 0, y: 5000 } },
            ],
            toleranceMm: 2,
            layers: ["A-WALL"],
            ...extra,
          });
        },
      });
      return runScript(script, { slice: sliceModel(base(), script.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: PIN });
    };

    await expect(tryWith({ tags: { prefixes: ["WC-"] } })).rejects.toThrow(/not a tag prefix/);
    await expect(tryWith({ tags: { prefixes: ["WC"], layers: ["NO-SUCH-LAYER"] } })).rejects.toThrow(/has no layer "NO-SUCH-LAYER"/);
    await expect(tryWith({ fixtures: { layers: ["NO-SUCH-FIXT"] } })).rejects.toThrow(/has no layer "NO-SUCH-FIXT"/);
  });

  it("keeps discovery intact: 'which PDF pages are linked' finds documents.underlays in top 3 and unified plan queries find documents.readPlan", () => {
    expect(searchReference("which PDF pages are linked", 3).map((h) => h.name)).toContain("documents.underlays");
    expect(searchReference("read plan with fixtures and tags", 3).map((h) => h.name)).toContain("documents.readPlan");
    expect(searchReference("unified plan report", 3).map((h) => h.name)).toContain("documents.readPlan");
    expect(searchReference("fixture symbols in plan", 3).map((h) => h.name)).toContain("documents.readPlan");
  });
});
