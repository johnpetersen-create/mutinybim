/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { HOST_VOID_POINT, canonicalJson, executeCommand, withUpgradePolicy, type BimElement, type ModelState, type Vec2 } from "@permitzip/bim-kernel";
import { contribute, definePack, PACK_CONTRACT_VERSION, PackSet } from "@permitzip/bim-kernel/packs";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { Log, twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { checks, defineScript, parseScriptOutput, runScript, sliceModel, units, type FloorFinishCoverage, type FloorFinishCoverageSpec, type FloorFinishCoverageValidation, type ModelSlice } from "../src";

const rect = (left: number, right: number, bottom = 0, top = 3000) => [
  { x: left, y: bottom }, { x: right, y: bottom }, { x: right, y: top }, { x: left, y: top },
];
const points = (ring: Vec2[]) => ring.map(({ x, y }) => ({ x: units.mm(x), y: units.mm(y) }));
const area = (m2: number) => units.of("area", m2, "m2");
const outline = rect(0, 4000);
const stair = rect(1000, 2000, 1000, 2000);
const target = { roomId: "studio" };
const full = { target, finishIds: ["full"] };
const unknown = { status: "not_verified", reason: expect.stringMatching(/\S/) };

let saved: ModelState;
beforeAll(() => {
  installFirstPartyAddOns();
  const m = twoLevels("finish-coverage");
  m.ok({ type: "add_architecture", levelId: "L1", walls: [], openings: [], casework: [],
    rooms: [{ roomId: target.roomId, number: "101", name: "Studio", outline }] });
  const finish = (elementId: string, ring: Vec2[], holes: Vec2[][] = [], levelId = "L1") => m.ok({
    type: "create_element", kind: "slab", elementId, levelId, size: { thicknessMm: 15 },
    placement: { kind: "area", outline: ring, holes },
  });
  finish("full", outline);
  finish("wide", rect(0, 5000, 0, 2000));
  finish("upper-right", rect(2000, 4000, 1000, 2000));
  finish("short", rect(0, 3900));
  finish("shifted", rect(100, 4100));
  finish("inset", rect(100, 3900));
  finish("cut", outline, [stair]);
  finish("infill", stair);
  finish("left", rect(0, 2000));
  finish("right", rect(2100, 4000));
  finish("overlap", rect(1500, 3900));
  finish("upstairs", outline, [], "L2");
  finish("raised", outline);
  finish("ramp", outline);
  m.ok({ type: "create_element", kind: "slab", classId: "struct.floor_deck", elementId: "deck",
    levelId: "L1", size: { thicknessMm: 200 }, placement: { kind: "area", outline } });
  for (const elementId of ["panel", "proxy"]) {
    m.ok({ type: "create_element", kind: "component", category: "floor_finish", elementId, levelId: "L1",
      placement: { kind: "point", position: { x: 2000, y: 1500 } }, size: { widthMm: 4000, depthMm: 3000 } });
  }
  const placement = { kind: "area", levelId: "L1", offsetMm: 0, vertical: "top", outline };
  m.ok({ type: "set_element_placement", elementId: "panel", placement: { ...placement, holes: [stair] } });
  m.ok({ type: "set_element_placement", elementId: "raised", placement: { ...placement, offsetMm: 20 } });
  m.ok({ type: "set_element_placement", elementId: "ramp", placement: { ...placement, slope: { directionDeg: 0, rise: 0.1 } } });
  saved = JSON.parse(canonicalJson(m.head));
});

async function check(spec: FloorFinishCoverageSpec, model = saved, reads: ModelSlice["reads"] = { all: true }, packs?: PackSet): Promise<FloorFinishCoverage> {
  const script = defineScript({
    kind: "layout", reads, parameters: {},
    run(ctx) { ctx.report("Coverage", checks.floorFinishCoverage(ctx, spec)); },
  });
  const slice = sliceModel(model, script.manifest.reads, [], SERVER_FEATURES);
  const out = await runScript(script, { slice, values: {}, scriptHash: "sample", packs });
  expect(out).toMatchObject({ kind: "edits", steps: 0, batches: [] });
  return out.report?.[0]?.value as FloorFinishCoverage;
}

it("checks only named saved pieces, leaves the model unchanged and locates the missing 100 mm strip", async () => {
  const before = canonicalJson(saved);
  expect(await check(full)).toMatchObject({
    status: "pass", levelId: "L1", expectedArea: area(12), coveredArea: area(12), uncoveredArea: area(0),
    tolerance: units.of("area", 1, "mm2"), regions: [],
  });
  const short = await check({ target, finishIds: ["short"] });
  expect(short).toMatchObject({ status: "fail", uncoveredArea: area(0.3), regions: [
    { area: area(0.3), outline: expect.arrayContaining(points(rect(3900, 4000))) },
  ] });
  expect(await check({ target, finishIds: ["shifted"] })).toMatchObject({
    status: "fail", uncoveredArea: area(0.3), regions: [{ outline: expect.arrayContaining(points(rect(0, 100))) }],
  });
  expect(canonicalJson(saved)).toBe(before);
});

it.each([[0, 1], [0.002, 1], [0, 20], [0.002, 20]] as const)("keeps 1 mm² inclusive from x=%s across %s bands", async (left, bands) => {
  const boundary = (right: number) => {
    const ring = rect(left, right, 0, 1000);
    for (let i = 1; i < bands; i++) ring.splice(i + 1, 0, { x: right, y: i * 1000 / bands });
    return points(ring);
  };
  const zone = { levelId: "L1", outline: boundary(4000.001) };
  expect(await check({ target: { zone }, finishIds: ["full"] })).toMatchObject({
    status: "pass", uncoveredArea: { value: expect.closeTo(1e-6, 12) },
  });
  const larger = { ...zone, outline: boundary(4000.002) };
  expect(await check({ target: { zone: larger }, finishIds: ["full"] })).toMatchObject({ status: "fail" });
});

it("keeps a triangular 1 mm² gap inclusive when another finish only overlaps covered material", async () => {
  const wedge = (right: number) => ({ zone: { levelId: "L1", outline: points([
    { x: 0, y: 0 }, { x: right, y: 0 }, { x: 4000, y: 2000 }, { x: 0, y: 2000 },
  ]) } });
  for (const finishIds of [["full"], ["full", "infill"], ["full", "upper-right"]]) {
    expect(await check({ target: wedge(4000.001), finishIds })).toMatchObject({
      status: "pass", uncoveredArea: units.of("area", 1, "mm2"),
    });
    expect(await check({ target: wedge(4000.00101), finishIds })).toMatchObject({
      status: "fail", uncoveredArea: { value: expect.closeTo(1.01e-6, 12) },
    });
  }
});

it("takes a closed zone on a specific plane, including non-rectangular boundaries", async () => {
  const zone = { levelId: "L1", outline: points(outline.slice(0, 3)), offset: units.mm(20) };
  expect(await check({ target: { zone }, finishIds: ["raised"] })).toMatchObject({
    status: "pass", expectedArea: area(6), coveredArea: area(6),
  });
});

it("keeps a sub-millimetre strip when its total area exceeds the default tolerance", async () => {
  const zone = { levelId: "L1", outline: points(rect(0, 4000.00049)) };
  const result = await check({ target: { zone }, finishIds: ["full"] });
  expect(result).toMatchObject({ status: "fail", uncoveredArea: { value: expect.closeTo(1.47e-6, 12) } });
});

it("measures edited outlines at the saved material boundary without rounding the caller's zone", async () => {
  const m = new Log(saved);
  // The editor keeps the full placement but mirrors the actual outline at 0.001 mm.
  const ring = rect(0, 4000.00049);
  const placement = { kind: "area", levelId: "L1", offsetMm: 0, outline: ring } as const;
  m.ok({ type: "set_element_placement", elementId: "full", placement: { ...placement, vertical: "top" } });
  expect(m.head.elements.full).toMatchObject({ outline, placement: { outline: ring } });
  const zone = { levelId: "L1", outline: points(ring) };
  expect(await check({ target: { zone }, finishIds: ["full"] }, m.head)).toMatchObject({
    status: "fail", uncoveredArea: { value: expect.closeTo(1.47e-6, 12) },
  });
  m.ok({ type: "set_element_placement", elementId: "studio", placement: { ...placement, vertical: "bottom" } });
  expect(await check(full, m.head)).toMatchObject({ status: "pass", expectedArea: area(12), coveredArea: area(12) });
});

it("rejects an open space even if its last saved outline would pass", async () => {
  const m = new Log(saved);
  m.ok({ type: "create_space", spaces: [{ spaceId: "bay", levelId: "L1", number: "B", name: "Bay", outline }] });
  const spec = { ...full, target: { roomId: "bay" } };
  expect(await check(spec, m.head)).toMatchObject({ status: "pass" });
  const bay = m.head.elements.bay;
  if (bay?.kind !== "space" || !bay.levelId) throw new Error("Missing space fixture.");
  const stale: ModelState = { ...m.head, elements: { ...m.head.elements, bay: {
    ...bay, bounds: { kind: "bounded", levelId: bay.levelId, outline, boundary: [], seed: { x: 500, y: 500 }, open: { near: { x: 0, y: 0 } } },
  } } };
  expect(await check(spec, stale)).toMatchObject(unknown);
});

it("requires a consistent footprint and resolves the top of a bottom-aligned finish", async () => {
  const m = new Log(saved);
  m.ok({ type: "set_element_placement", elementId: "full",
    placement: { kind: "area", levelId: "L1", vertical: "bottom", offsetMm: -15, outline } });
  expect(await check(full, m.head)).toMatchObject({ status: "pass" });
  const slab = m.head.elements.full;
  if (slab?.kind !== "slab") throw new Error("Missing finish fixture.");
  const stale = { ...slab, outline: rect(0, 3900) };
  const { placement: _placement, ...legacy } = slab;
  for (const piece of [stale, legacy]) {
    expect(await check(full, { ...saved, elements: { ...saved.elements, full: piece } })).toMatchObject(unknown);
  }
});

it("respects an authored void in the room independently of the finish", async () => {
  const m = new Log(saved);
  m.ok({ type: "set_element_placement", elementId: "studio",
    placement: { kind: "area", levelId: "L1", vertical: "bottom", offsetMm: 0, outline, holes: [stair] } });
  expect(await check(full, m.head)).toMatchObject({ status: "pass", expectedArea: area(11), coveredArea: area(11) });
});

it.each(["cut", "panel"])("keeps the saved hole in %s unless excluded or occupied by another piece", async (id) => {
  const spec = { target, finishIds: [id] };
  expect(await check(spec)).toMatchObject({ status: "fail", uncoveredArea: area(1) });
  expect(await check({ ...spec, exclusions: [points(stair)] })).toMatchObject({
    status: "pass", expectedArea: area(11), coveredArea: area(11), uncoveredArea: area(0),
  });
  expect(await check({ target, finishIds: [id, "infill"] })).toMatchObject({ status: "pass", coveredArea: area(12) });
});

it("refuses stale area anchors", async () => {
  const panel = saved.elements.panel;
  if (panel?.kind !== "component" || panel.placement?.kind !== "area") throw new Error("Missing panel.");
  const spec = { target, finishIds: ["panel", "infill"] };
  const position = { x: panel.position.x + 100, y: panel.position.y };
  const stale = { ...saved, elements: { ...saved.elements, panel: { ...panel, position } } };
  expect(await check(spec, stale)).toMatchObject(unknown);
});

it("moves the panel outline and hole together and restores coverage on undo", async () => {
  const panel = saved.elements.panel;
  if (panel?.kind !== "component" || panel.placement?.kind !== "area") throw new Error("Missing panel.");
  const spec = { target, finishIds: ["panel", "infill"] };
  const position = { x: panel.position.x + 100, y: panel.position.y };
  const m = new Log(saved);
  const move = { type: "move_elements", ids: ["panel"], delta: { x: 100, y: 0 } };
  m.refused(move, feature => feature !== "elements:core");
  expect(await check(spec, m.head)).toMatchObject({ status: "pass" });
  const cs = m.ok(move);
  expect(m.head.elements.panel).toMatchObject({
    position, placement: { outline: rect(100, 4100), holes: [rect(1100, 2100, 1000, 2000)] },
  });
  expect(m.head.elements.infill).toEqual(saved.elements.infill);
  expect(await check(spec, m.head)).toMatchObject({
    status: "fail", uncoveredArea: { value: expect.closeTo(0.4, 12) },
  });
  m.ok({ type: "undo", revision: cs.revision });
  expect(m.head.elements.panel).toMatchObject({ position: panel.position, placement: panel.placement });
  expect(await check(spec, m.head)).toMatchObject({ status: "pass" });
});

it("unions disjoint and overlapping pieces without counting any patch twice", async () => {
  for (const finishIds of [["left", "right"], ["left", "overlap", "left"]]) {
    expect(await check({ target, finishIds })).toMatchObject({ status: "fail", coveredArea: area(11.7), uncoveredArea: area(0.3) });
  }
  expect(await check({ target, finishIds: ["right", "overlap", "left"] })).toMatchObject({ status: "pass", coveredArea: area(12) });
});

it("applies the area tolerance to total missing material and retains the measured gaps", async () => {
  const spec = { target, finishIds: ["short"] };
  expect(await check({ ...spec, tolerance: area(0.3) })).toMatchObject({ status: "pass", uncoveredArea: area(0.3) });
  expect(await check({ ...spec, tolerance: area(0.299) })).toMatchObject({ status: "fail" });
  expect(await check({ target, finishIds: ["inset"], tolerance: area(0.4) })).toMatchObject({
    status: "fail", uncoveredArea: area(0.6), regions: [{ area: area(0.3) }, { area: area(0.3) }],
  });
  for (const tolerance of [area(-1), units.mm(10)]) expect(await check({ ...full, tolerance })).toMatchObject(unknown);
});

it("cannot certify a selection with missing, unsupported or non-coplanar geometry even alongside a complete finish", async () => {
  for (const id of ["missing", "studio", "proxy", "upstairs", "raised", "ramp", "deck"]) {
    expect(await check({ target, finishIds: ["full", id] })).toMatchObject(unknown);
  }
  const misplaced = { levelId: "L1", outline: points(outline), offsetMm: 20 };
  expect(await check({ ...full, target: { zone: misplaced } })).toMatchObject(unknown);
  expect(await check({ target, finishIds: [] })).toMatchObject(unknown);
  expect(await check({ ...full, target: { roomId: "missing" } })).toMatchObject(unknown);
  expect(await check(full, saved, { ids: ["studio", "full"] })).toMatchObject(unknown);
  expect(await check(full, saved, { ids: ["studio"], levels: true })).toMatchObject(unknown);
  expect(await check({ ...full, exclusions: [points(stair.slice(0, 2))] })).toMatchObject(unknown);
});

it("withholds a verdict when a registered cutter is present or its records were omitted", async () => {
  const pack = definePack({ id: "zz", name: "Shaft", version: "1.0.0", kernel: "^" + PACK_CONTRACT_VERSION }, [
    contribute(HOST_VOID_POINT, [{ kind: "zz.shaft", label: "Shaft", hostKinds: ["slab"], voidOf: () => null }]),
  ]);
  const packs = PackSet.create([pack]);
  const shaft = { id: "shaft", kind: "zz.shaft", hostId: "full", version: 1, authoredRev: {} } as unknown as BimElement;
  const model = { ...saved, elements: { ...saved.elements, shaft } };
  expect(await check(full, saved, { all: true }, packs)).toMatchObject({ status: "pass" });
  expect(await check(full, model, { all: true }, packs)).toMatchObject(unknown);
  expect(await check(full, model, { levels: true, ids: ["studio", "full"] }, packs)).toMatchObject(unknown);
});

it("does not certify a finish staged by the checking script", async () => {
  const script = defineScript({
    kind: "layout", reads: { all: true }, parameters: {},
    run(ctx) {
      ctx.edit({ type: "create_element", kind: "slab", levelId: "L1", elementId: "staged", placement: { kind: "area", outline } });
      ctx.report("Coverage", checks.floorFinishCoverage(ctx, { target, finishIds: ["staged"] }));
    },
  });
  const slice = sliceModel(saved, script.manifest.reads, [], SERVER_FEATURES);
  const out = await runScript(script, { slice, values: {}, scriptHash: "sample" });
  expect(out.report?.[0]?.value).toMatchObject(unknown);
});

it.each([
  { edge: "outline", panel: rect(0, 3999.99951), holes: [], missingM2: 1.47e-6 },
  { edge: "hole", panel: outline, holes: [rect(1000, 2000.00049, 200, 2800)], missingM2: 1.274e-6 },
])("preserves a sub-micrometre gap at the panel $edge during translation", async ({ panel, holes, missingM2 }) => {
  const m = new Log(saved);
  m.ok({ type: "set_element_placement", elementId: "panel",
    placement: { kind: "area", levelId: "L1", vertical: "top", offsetMm: 0, outline: panel, holes } });
  const gap = { status: "fail", uncoveredArea: { value: expect.closeTo(missingM2, 12) } };
  for (const dx of [0, 100]) {
    if (dx) m.ok({ type: "move_elements", ids: ["panel"], delta: { x: dx, y: 0 } });
    const zone = { levelId: "L1", outline: points(rect(dx, 4000 + dx)) };
    const exclusions = holes.length ? [points(rect(1000 + dx, 2000 + dx, 200, 2800))] : [];
    expect(await check({ target: { zone }, finishIds: ["panel"], exclusions }, m.head)).toMatchObject(gap);
  }
});

it("keeps the total 1 mm² limit inclusive across a true break in a wedge", async () => {
  const wedge = (x: number) => check({
    target: { zone: { levelId: "L1", outline: points([
      { x: 0, y: 0 }, { x, y: 0 }, { x: 5000, y: 2000 }, { x: 0, y: 2000 },
    ]) } },
    finishIds: ["wide"], exclusions: [points(rect(4995, 5005, 500, 1500))],
  });
  expect(await wedge(5000.002)).toMatchObject({
    status: "pass", uncoveredArea: units.of("area", 1, "mm2"), regions: [expect.anything(), expect.anything()],
  });
  expect(await wedge(5000.00202)).toMatchObject({ status: "fail", uncoveredArea: { value: expect.closeTo(1.01e-6, 12) } });
});

it("accepts an asymmetric 0.9595 + 0.0405 mm² gap and rejects the larger control", async () => {
  const wedge = (x: number) => check({
    target: { zone: { levelId: "L1", outline: points([{ x: 0, y: 0 }, { x, y: 0 }, { x: 5000, y: 1200 }, { x: 0, y: 1200 }]) } },
    finishIds: ["wide"], exclusions: [points(rect(4995, 5005, 380, 1020))],
  });
  expect(await wedge(5000.003)).toMatchObject({
    status: "pass", uncoveredArea: units.of("area", 1, "mm2"),
    regions: [{ area: units.of("area", 0.9595, "mm2") }, { area: units.of("area", 0.0405, "mm2") }],
  });
  expect(await wedge(5000.00303)).toMatchObject({ status: "fail", uncoveredArea: { value: expect.closeTo(1.01e-6, 12) } });
});

it("keeps the inclusive limit for a fine exclusion on a translated zone", async () => {
  const wedge = (x: number) => check({
    target: { zone: { levelId: "L1", outline: points([
      { x: 0, y: 0.1 }, { x, y: 0.1 }, { x: 5000, y: 1800.101 }, { x: 0, y: 1800.101 },
    ]) } },
    finishIds: ["wide"], exclusions: [points(rect(4995, 5005, 0, 1346.1945)), points(rect(4995, 5005, 1354.007, 2000))],
  });
  expect(await wedge(5000.512)).toMatchObject({ status: "pass", uncoveredArea: units.of("area", 1, "mm2") });
  expect(await wedge(5000.52)).toMatchObject({ status: "fail", uncoveredArea: units.of("area", 1.015625, "mm2") });
});

describe("floor-finish coverage validation, guard configuration, and confirmation (#1834)", () => {
  it("reports missing options from untyped scripts without staging changes", async () => {
    const script = defineScript({
      kind: "layout",
      reads: { all: true },
      parameters: {},
      run(ctx) {
        for (const missing of [null, undefined]) {
          ctx.report(String(missing), checks.validateFloorFinishCoverage(ctx, missing as never));
          expect(() => checks.configureFloorFinishCoverage(ctx, missing as never)).toThrow(/checks.configureFloorFinishCoverage accepts/);
          expect(() => checks.confirmFloorFinishExclusion(ctx, missing as never)).toThrow(/checks.confirmFloorFinishExclusion accepts/);
        }
      },
    });
    const slice = sliceModel(saved, script.manifest.reads, [], SERVER_FEATURES);
    const out = await runScript(script, { slice, values: {}, scriptHash: "missing-coverage-options" });
    expect(out.report?.map(row => row.value)).toMatchObject([{ status: "not_verified" }, { status: "not_verified" }]);
  });

  it("returns needs_target when no confirmed target or targetId is supplied", async () => {
    const script = defineScript({
      kind: "layout",
      reads: { all: true },
      parameters: {},
      run(ctx) {
        ctx.report("No target", checks.validateFloorFinishCoverage(ctx, { finishIds: ["full"] }));
      },
    });
    const slice = sliceModel(saved, script.manifest.reads, [], SERVER_FEATURES);
    const out = await runScript(script, { slice, values: {}, scriptHash: "needs-target" });
    expect(out.report?.[0]?.value).toMatchObject({ status: "needs_target", reason: expect.stringMatching(/confirm/i) });
  });

  it("evaluates proposed final geometry identically in either edit order and round-trips explicit exclusion confirmation", async () => {
    const m = twoLevels("script-guard-1834");
    m.ok({
      type: "add_architecture",
      levelId: "L1",
      walls: [],
      openings: [],
      casework: [],
      rooms: [{ roomId: "room-10m2", number: "101", name: "Room 101", outline: rect(0, 5000, 0, 2000) }],
    });
    m.ok({
      type: "create_element",
      kind: "slab",
      elementId: "piece-a",
      levelId: "L1",
      size: { thicknessMm: 15 },
      placement: { kind: "area", outline: rect(0, 2500, 0, 2000) },
    });
    m.ok({
      type: "create_element",
      kind: "slab",
      elementId: "piece-b",
      levelId: "L1",
      size: { thicknessMm: 15 },
      placement: { kind: "area", outline: rect(2500, 5000, 0, 2000) },
    });

    // 1. Configure opted-in guard target through checks.configureFloorFinishCoverage.
    const cfgScript = defineScript({
      kind: "layout",
      reads: { all: true },
      parameters: {},
      run(ctx) {
        checks.configureFloorFinishCoverage(ctx, {
          id: "cov-room-10m2",
          label: "Room 101 floor finish",
          target: { roomId: "room-10m2" },
          finishIds: ["piece-a", "piece-b"],
        });
        ctx.report("Targets", checks.floorFinishCoverageTargets(ctx));
      },
    });
    const cfgOut = await runScript(cfgScript, { slice: sliceModel(m.head, cfgScript.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: "cfg" });
    expect(cfgOut.kind).toBe("edits");
    if (cfgOut.kind !== "edits") throw new Error("Expected edits.");
    expect(cfgOut.report?.[0]?.value).toMatchObject([{ id: "cov-room-10m2", phaseId: "phase-new", finishIds: ["piece-a", "piece-b"] }]);
    const cfgBatch = cfgOut.batches[0];
    if (!cfgBatch) throw new Error("Expected config batch.");
    m.ok(cfgBatch);

    // 2. Preview moving piece-a -100 mm and piece-b +100 mm in EITHER order -> identical 0.40 m² gap and digest!
    const runOrder = async (firstId: string, firstDx: number, secondId: string, secondDx: number) => {
      const s = defineScript({
        kind: "layout",
        reads: { all: true },
        parameters: {},
        run(ctx) {
          ctx.edit({ type: "move_elements", ids: [firstId], delta: { x: firstDx, y: 0 } });
          ctx.edit({ type: "move_elements", ids: [secondId], delta: { x: secondDx, y: 0 } });
          ctx.report("Proposed", checks.validateFloorFinishCoverage(ctx, { targetId: "cov-room-10m2" }));
        },
      });
      const out = await runScript(s, { slice: sliceModel(m.head, s.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: `ord-${firstId}` });
      return { out, val: out.report?.[0]?.value as FloorFinishCoverageValidation };
    };
    const orderA = await runOrder("piece-a", -100, "piece-b", 100);
    const orderB = await runOrder("piece-b", 100, "piece-a", -100);
    expect(orderA.val).toMatchObject({ status: "fail", expectedArea: area(10), coveredArea: area(9.6), uncoveredArea: { kind: "area", value: expect.closeTo(0.4, 12) } });
    expect(orderB.val).toEqual(orderA.val);
    if (orderA.val.status !== "fail" || orderA.out.kind !== "edits") throw new Error("Expected gap.");

    // Applying the unconfirmed batch fails!
    const unconfirmedBatch = orderA.out.batches[0];
    if (!unconfirmedBatch) throw new Error("Expected batch.");
    expect(withUpgradePolicy(() => true, () => executeCommand(m.head, unconfirmedBatch)).ok).toBe(false);

    // 3. Script explicitly confirms the 0.40 m² strip using confirmationDigest -> survives parseScriptOutput & commits!
    const digest = orderA.val.confirmationDigest;
    const confirmScript = defineScript({
      kind: "layout",
      reads: { all: true },
      parameters: {},
      run(ctx) {
        ctx.edit({ type: "move_elements", ids: ["piece-a"], delta: { x: -100, y: 0 } });
        ctx.edit({ type: "move_elements", ids: ["piece-b"], delta: { x: 100, y: 0 } });
        checks.confirmFloorFinishExclusion(ctx, {
          targetId: "cov-room-10m2",
          digest,
          exclusions: [points(rect(2400, 2600, 0, 2000))],
          reason: "Intentional brass expansion strip",
        });
      },
    });
    const confirmRaw = await runScript(confirmScript, { slice: sliceModel(m.head, confirmScript.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: "confirm" });
    const confirmParsed = parseScriptOutput(JSON.parse(JSON.stringify(confirmRaw)));
    expect(confirmParsed.kind).toBe("edits");
    if (confirmParsed.kind !== "edits") throw new Error("Expected edits.");
    const confirmBatch = confirmParsed.batches[0];
    if (!confirmBatch) throw new Error("Expected confirm batch.");
    expect(confirmBatch.coverageConfirmations).toHaveLength(1);
    m.ok(confirmBatch);

    // 4. Removing the target via checks.removeFloorFinishCoverage works cleanly.
    const removeScript = defineScript({
      kind: "layout",
      reads: { all: true },
      parameters: {},
      run(ctx) {
        checks.removeFloorFinishCoverage(ctx, "cov-room-10m2");
      },
    });
    const removeOut = await runScript(removeScript, { slice: sliceModel(m.head, removeScript.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: "remove" });
    if (removeOut.kind !== "edits" || !removeOut.batches[0]) throw new Error("Expected remove batch.");
    m.ok(removeOut.batches[0]);
  });
});
