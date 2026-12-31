/**
 * @jest-environment node
 *
 * #2293 in the kit: `routes.proposeSpools` divides pipe into spools,
 * `routes.makeSpools` stores them without moving a segment out of another
 * spool, `routes.spoolTakeoff` reads the cut list, and
 * `documents.spoolSheets` draws one live sheet per spool. Unknown option
 * keys, a partial or area-only read and bad input are refused in words.
 */
import { DEFAULT_SETTINGS, executeCommand, resolveField, sizeLabel, view3dShownElements, withUpgradePolicy, type BimElement, type ModelState, type Revision, type ViewElement } from "@permitzip/bim-kernel";
import { storedScheduleFields } from "@permitzip/bim-kernel/schedules";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { defineScript, documents, kitDeclarations, routes, runScript, searchReference, sliceModel, units, type ScriptOutput, type SpoolProposal, type SpoolTakeoff } from "../src";

function applyOutput(start: ModelState, output: ScriptOutput): ModelState {
  if (output.kind !== "edits") return start;
  let current = start;
  withUpgradePolicy(() => true, () => {
    for (const batch of output.batches) for (const cmd of batch.commands) {
      const res = executeCommand(current, cmd);
      if (!res.ok) throw new Error(`${cmd.type}: ${res.error.message}`);
      current = res.model;
    }
  });
  return current;
}

const FEATURES = Object.values(PROTOCOL_FEATURES);

function baseModel(): ModelState {
  const level = { id: "L1", version: 1, authoredRev: {}, kind: "level", name: "Level 1", elevationMm: 0 } as unknown as BimElement;
  return { modelId: "spools-kit", revision: 1 as Revision, elements: { L1: level }, connections: [], settings: DEFAULT_SETTINGS };
}

type Ctx = Parameters<Parameters<typeof defineScript>[0]["run"]>[0];

const ft = (x: number, y: number) => ({ x: units.ft(x), y: units.ft(y) });
const SYSTEM = { id: "chws", kind: "chilled_water_supply" as const, name: "CHWS" };

/** A 4 in. header 20 ft east then 10 ft north, with a 2 in. branch off a tee 10 ft along, 5 ft south. */
function route(ctx: Ctx): string[] {
  const header = routes.along(ctx, { level: "L1", domain: "pipe", height: units.mm(2500), system: SYSTEM, id: "h", size: routes.pipe(units.in(4), "steel"), points: [ft(0, 0), ft(20, 0), ft(20, 10)] });
  const branch = routes.branch(ctx, { level: "L1", domain: "pipe", system: SYSTEM, id: "b", trunk: header.segment(1), size: routes.pipe(units.in(2), "steel"), points: [ft(10, 0), ft(10, -5)] });
  return [header.segment(1), header.segment(2), branch.segment(1)];
}

async function run(body: (ctx: Ctx) => void, reads: Parameters<typeof defineScript>[0]["reads"] = { all: true }) {
  const script = defineScript({ kind: "layout", reads, parameters: {}, run: (ctx) => body(ctx) });
  return runScript(script, { slice: sliceModel(baseModel(), reads, [], FEATURES), values: {}, scriptHash: "sha256:spools-kit" });
}

describe("prefab spools in the kit (#2293)", () => {
  it("proposes, stores, reads and draws spools: one live sheet per spool and a schedule", async () => {
    let proposal: SpoolProposal | undefined;
    let takeoff: SpoolTakeoff | undefined;
    let sheets: ReturnType<typeof documents.spoolSheets> | undefined;
    const out = await run((ctx) => {
      const ids = route(ctx);
      proposal = routes.proposeSpools(ctx, ids, { maxLength: units.ft(32) });
      expect(routes.makeSpools(ctx, proposal.spools)).toEqual(["SP-101", "SP-102"]);
      expect(routes.spoolNumbers(ctx)).toEqual(["SP-101", "SP-102"]);
      expect(routes.spoolNumbers(ctx, { system: "nope" })).toEqual([]);
      takeoff = routes.spoolTakeoff(ctx, "SP-102");
      sheets = documents.spoolSheets(ctx, { spools: ["SP-102", "SP-101"], firstSheet: "M-601", scheduleSheet: "M-600" });
      expect(documents.spoolSheets(ctx, { spools: [], firstSheet: "M-701" })).toEqual({ sheets: {}, scheduleSheetId: null, isometricViews: {} });
    });
    const model: ModelState | undefined = applyOutput(baseModel(), out);
    expect(proposal!.spools.map((s) => [s.number, s.segmentIds])).toEqual([["SP-101", ["b-s1"]], ["SP-102", ["h-s1", "h-s2"]]]);
    expect(takeoff!.pieces.map((p) => p.segmentId)).toEqual(["h-s1", "h-s1", "h-s2"]);
    expect([takeoff!.joints.shop, takeoff!.joints.field, takeoff!.joints.open]).toEqual([4, 1, 2]);
    const sheetOf = (id: string) => model!.elements[id];
    expect(sheetOf(sheets!.sheets["SP-102"]!)).toMatchObject({ kind: "sheet", number: "M-601", title: "SPOOL SP-102" });
    expect(sheetOf(sheets!.sheets["SP-101"]!)).toMatchObject({ kind: "sheet", number: "M-602" });
    expect(sheetOf(sheets!.scheduleSheetId!)).toMatchObject({ kind: "sheet", number: "M-600" });
    // The blocks store the field, never the text.
    const blocks = Object.values(model!.elements).filter((e) => e.kind === "drawing_item" && Reflect.get(e, "shape") === "field_block");
    expect(JSON.stringify(blocks)).toContain("{spool_sheet.SP_102}");
    expect(JSON.stringify(blocks)).toContain("{spool_schedule}");
    expect(resolveField(model!.elements, SYSTEM.id, "spool_sheet.SP_102").text).toContain("SPOOL SP-102 · CHWS · 3 pieces");
  });

  it("puts an isometric of the spool alone on each sheet: a 3D view cropped round it, the rest of its box hidden", async () => {
    let sheets: ReturnType<typeof documents.spoolSheets> | undefined;
    const out = await run((ctx) => {
      const ids = route(ctx);
      routes.makeSpools(ctx, routes.proposeSpools(ctx, ids, { maxLength: units.ft(32) }).spools);
      sheets = documents.spoolSheets(ctx, { spools: ["SP-101", "SP-102"], firstSheet: "M-601" });
    });
    const model = applyOutput(baseModel(), out);
    const view = (n: string) => model.elements[sheets!.isometricViews[n]!] as ViewElement;
    expect(view("SP-102")).toMatchObject({ kind: "view", viewType: "three_d", name: "Spool SP-102 isometric (M-602)" });
    expect(view("SP-102").props).toMatchObject({ detailLevel: "fine" });
    // SP-102 is the header with its tee and elbow; the branch (SP-101) starts at the tee, inside its box, so it is hidden.
    expect(view("SP-102").props?.hiddenElementIds).toEqual(["b-s1"]);
    expect(view3dShownElements(model, view("SP-102")).map((e) => e.id).sort()).toEqual(expect.arrayContaining(["h-s1", "h-s2", "h-f1"]));
    expect(view3dShownElements(model, view("SP-102")).map((e) => e.id)).not.toContain("b-s1");
    expect(view3dShownElements(model, view("SP-101")).map((e) => e.id)).toEqual(["b-s1"]);
    // Each view is on its own spool's sheet.
    for (const n of ["SP-101", "SP-102"]) {
      const ports = Object.values(model.elements).filter((e) => e.kind === "viewport" && Reflect.get(e, "viewId") === sheets!.isometricViews[n]);
      expect(ports.map((p) => Reflect.get(p, "sheetId"))).toEqual([sheets!.sheets[n]]);
    }
  });

  it("leaves the isometric out when asked, and refuses it without the whole model", async () => {
    const out = await run((ctx) => {
      routes.makeSpools(ctx, routes.proposeSpools(ctx, route(ctx)).spools);
      expect(documents.spoolSheets(ctx, { spools: ["SP-101"], firstSheet: "M-601", isometric: false }).isometricViews).toEqual({});
      expect(() => documents.spoolSheets(ctx, { spools: ["SP-101"], firstSheet: "M-701", isometric: "yes" as never })).toThrow(/isometric is true or false/);
    });
    const model = applyOutput(baseModel(), out);
    expect(Object.values(model.elements).filter((e) => e.kind === "view" || e.kind === "viewport")).toEqual([]);
    // A wall the script doesn't read: the slice is partial, so what else is in a spool's box can't be known.
    const walled = withUpgradePolicy(() => true, () => executeCommand(baseModel(), { type: "create_element", elementId: "w", kind: "wall", levelId: "L1", placement: { kind: "line", start: { x: 0, y: -1000 }, end: { x: 3000, y: -1000 } } }));
    if (!walled.ok) throw new Error(walled.error.message);
    const reads: Parameters<typeof defineScript>[0]["reads"] = { levels: true, kinds: ["level", "run_segment", "run_fitting", "mep_system", "sheet"] };
    const partial = defineScript({ kind: "layout", reads, parameters: {}, run: (ctx) => {
      routes.makeSpools(ctx, routes.proposeSpools(ctx, route(ctx)).spools);
      documents.spoolSheets(ctx, { spools: ["SP-101"], firstSheet: "M-601" });
    } });
    await expect(runScript(partial, { slice: sliceModel(walled.model, reads, [], FEATURES), values: {}, scriptHash: "sha256:spools-kit" })).rejects.toThrow(/needs the whole model\. Set reads: \{ all: true \}, or pass isometric: false/);
  });

  it.each(["metric", "imperial"] as const)("uses %s sizes on the sheet and takeoff, preserving long sheet numbers", async (unitSystem) => {
    const base = baseModel();
    const model = { ...base, settings: { ...DEFAULT_SETTINGS, unitSystem } };
    const reads = { all: true } as const;
    const expected = sizeLabel({ shape: "pipe", nominalMm: 101.6, material: "steel" }, unitSystem);
    const script = defineScript({ kind: "layout", reads, parameters: {}, run: (ctx) => {
      const ids = route(ctx);
      routes.makeSpools(ctx, routes.proposeSpools(ctx, ids).spools);
      const list = routes.spoolTakeoff(ctx, "SP-102");
      expect(list.pieces.map((p) => p.size)).toEqual([expected, expected, expected]);
      expect(list.fittings.find((f) => f.id === "h-f1")?.size).toBe(expected);
      documents.spoolSheets(ctx, { spools: ["SP-102", "SP-101"], firstSheet: "M-9007199254740992" });
    } });
    const out = await runScript(script, { slice: sliceModel(model, reads, [], FEATURES), values: {}, scriptHash: "sha256:spools-kit" });
    const result = applyOutput(model, out);
    const numbers = Object.values(result.elements).flatMap((el) => el.kind === "sheet" ? [el.number] : []);
    expect(numbers.sort()).toEqual(["M-9007199254740992", "M-9007199254740993"]);
    const text = resolveField(result.elements, SYSTEM.id, "spool_sheet.SP_102", { unitSystem }).text;
    expect(text).toContain(expected + " · cut");
    expect(text.split("\n").some((line) => line.includes("h-f1") && line.includes(expected))).toBe(true);
    expect(storedScheduleFields(result)(["mep.pipe"]).map((f) => f.path)).not.toContain("fab.spool");
  });

  it("refuses sparse proposals and sparse segment lists before writing numbers", async () => {
    await run((ctx) => {
      const ids = route(ctx);
      const rows = [{ number: "SP-1", segmentIds: ids }];
      rows.length = 2;
      expect(() => routes.makeSpools(ctx, rows)).toThrow(/each spool needs/);
      ids.length += 1;
      expect(() => routes.makeSpools(ctx, [{ number: "SP-1", segmentIds: ids }])).toThrow(/list of ids/);
      expect(routes.spoolNumbers(ctx)).toEqual([]);
    });
  });

  it("refuses to move a segment out of another spool, and writes nothing", async () => {
    await expect(run((ctx) => {
      const ids = route(ctx);
      routes.makeSpools(ctx, [{ number: "SP-1", segmentIds: [ids[0]!] }]);
      routes.makeSpools(ctx, [{ number: "SP-2", segmentIds: [ids[0]!, ids[1]!] }]);
    })).rejects.toThrow(/routes\.makeSpools: h-s1 is already in spool SP-1\. Clear it first/);
  });

  it("clears spools, and refuses a number nothing carries", async () => {
    await run((ctx) => {
      const ids = route(ctx);
      routes.makeSpools(ctx, [{ number: "SP-1", segmentIds: [ids[0]!] }]);
      expect(routes.clearSpools(ctx, ["SP-1"])).toEqual(["h-s1"]);
      expect(routes.spoolNumbers(ctx)).toEqual([]);
      expect(() => routes.clearSpools(ctx, ["SP-1"])).toThrow(/no segment carries spool number SP-1/);
    });
  });

  it("refuses unknown option keys, a bad cut rule, a bad first sheet and a spool no segment carries", async () => {
    await run((ctx) => {
      const ids = route(ctx);
      expect(() => routes.proposeSpools(ctx, ids, { maxLenght: units.ft(30) } as never)).toThrow(/maxLenght/);
      expect(() => routes.proposeSpools(ctx, ids, { maxLength: units.ft(0) })).toThrow(/more than 0/);
      expect(() => routes.proposeSpools(ctx, ids, { startNumber: "SP" })).toThrow(/routes\.proposeSpools: .*end in digits/);
      expect(() => routes.spoolTakeoff(ctx, "SP-1", { cutRule: "inside" as never })).toThrow(/"takeout", "centre", or "fabricator"/);
      expect(() => documents.spoolSheets(ctx, { spools: ["SP-9"], firstSheet: "M-601" })).toThrow(/no segment carries spool number SP-9/);
      routes.makeSpools(ctx, [{ number: "SP-9", segmentIds: [ids[2]!] }]);
      expect(() => documents.spoolSheets(ctx, { spools: ["SP-9"], firstSheet: "SPOOLS" })).toThrow(/firstSheet must end in digits/);
      expect(() => documents.spoolSheets(ctx, { spools: ["SP-9", "SP-9"], firstSheet: "M-601" })).toThrow(/listed twice/);
      // An empty segment list proposes nothing.
      expect(routes.proposeSpools(ctx, [])).toEqual({ spools: [], skippedNumbers: [], problems: [] });
    });
  });

  it("refuses to read spools without every pipe segment, fitting and system", async () => {
    await expect(run((ctx) => {
      routes.spoolTakeoff(ctx, "SP-1");
    }, { kinds: ["run_segment"] })).rejects.toThrow(/add "run_fitting", "mep_system" to reads\.kinds/);
  });

  it("is in the reference and the declarations", () => {
    const decl = kitDeclarations();
    expect(decl).toContain("proposeSpools(ctx: ScriptContext, segmentIds: readonly string[], options?: ProposeSpoolsOptions): SpoolProposal");
    expect(decl).toContain("spoolSheets(ctx: ScriptContext, spec: SpoolSheetsSpec): SpoolSheets");
    expect(decl).toContain("export interface SpoolTakeoff");
    const hits = searchReference("spool sheet cut length").map((h) => h.name);
    expect(hits).toEqual(expect.arrayContaining(["documents.spoolSheets", "routes.spoolTakeoff"]));
  });
});

it("prints the same centreline lengths on the schedule and its shop sheets", async () => {
  const out = await run((ctx) => {
    const ids = route(ctx);
    routes.makeSpools(ctx, [{ number: "A", segmentIds: ids }]);
    documents.spoolSheets(ctx, { spools: ["A"], firstSheet: "M-621", scheduleSheet: "M-620", cutRule: "centre" });
  });
  const { elements } = applyOutput(baseModel(), out);
  expect(JSON.stringify(elements)).toContain("{spool_schedule.centre}");
  const text = resolveField(elements, SYSTEM.id, "spool_schedule.centre").text;
  expect(text).toContain("35'");
  expect(text).not.toEqual(resolveField(elements, SYSTEM.id, "spool_schedule").text);
});

it("splits over-long segments when proposing spools and applies them cleanly via makeSpools", async () => {
  let proposal: SpoolProposal | undefined;
  const out = await run((ctx) => {
    const ids = route(ctx);
    proposal = routes.proposeSpools(ctx, ids, { maxLength: units.ft(15), splitLongSegments: true });
    expect(proposal.problems).toEqual([]);
    expect(proposal.splits).toHaveLength(1);
    const stored = routes.makeSpools(ctx, proposal.spools, { splits: proposal.splits });
    expect(stored).toHaveLength(proposal.spools.length);
    // Manual split helper also works directly.
    const manual = routes.split(ctx, ids[1]!, units.ft(5));
    expect(manual.headId).toBe(ids[1]);
    expect(manual.tailId).toContain("-s1");
  });
  const model = applyOutput(baseModel(), out);
  for (const s of proposal!.spools) {
    expect(s.centrelineMm).toBeLessThanOrEqual(15 * 304.8 + 1);
    expect(model.elements[s.segmentIds[0]!]).toMatchObject({ kind: "run_segment" });
  }
});

it("supports fabricator cutRule, setSpoolTakeouts, and annotated spool isometrics on sheets", async () => {
  let sheets: ReturnType<typeof documents.spoolSheets> | undefined;
  const out = await run((ctx) => {
    const ids = route(ctx);
    routes.makeSpools(ctx, routes.proposeSpools(ctx, ids, { maxLength: units.ft(32) }).spools);
    const table = {
      name: "Shop A",
      weldGap: units.mm(3),
      entries: [
        { fittingType: "elbow" as const, nominal: units.in(4), takeout: units.in(6) },
        { fittingType: "tee" as const, nominal: units.in(4), branchNominal: units.in(2), takeout: units.in(3.5), runHalf: units.in(4) },
      ],
    };
    routes.setSpoolTakeouts(ctx, SYSTEM.id, table);
    const fab = routes.spoolTakeoff(ctx, "SP-102", { cutRule: "fabricator" });
    expect(fab.problems).toEqual([]);
    expect(fab.takeoutTableName).toBe("Shop A");
    expect(fab.pieces[2]?.cutLengthMm).toBeCloseTo(10 * 304.8 - (6 * 25.4 + 3), 3);
    sheets = documents.spoolSheets(ctx, { spools: ["SP-102"], firstSheet: "M-611", scheduleSheet: "M-610", cutRule: "fabricator" });
  });
  const model = applyOutput(baseModel(), out);
  expect(JSON.stringify(model.elements)).toContain("{spool_sheet.SP_102.fabricator}");
  expect(JSON.stringify(model.elements)).toContain("{spool_schedule.fabricator}");
  const text = resolveField(model.elements, SYSTEM.id, "spool_sheet.SP_102.fabricator").text;
  expect(text).toContain("fabricator take-out table (Shop A)");
  expect(text).toContain("P1.");
  expect(text).toContain("F1.");
  // Isometric is locked and holds piece-mark notes and cut-length 3D dimensions.
  const viewId = sheets!.isometricViews["SP-102"]!;
  const view = model.elements[viewId] as ViewElement;
  expect(view.props?.locked).toBe(true);
  const owned = Object.values(model.elements).filter((e) => e.kind === "drawing_item" && e.ownerId === viewId);
  expect(owned.filter((e) => e.kind === "drawing_item" && e.shape === "dimension").length).toBeGreaterThanOrEqual(3);
  expect(owned.filter((e) => e.kind === "drawing_item" && e.shape === "text").length).toBeGreaterThanOrEqual(5);
});

describe("duct spools in the kit (#2293 Later Step 1)", () => {
  const DUCT_SYS = { id: "sa-kit", kind: "supply_air" as const, name: "Supply Air Main" };

  it("proposes, splits over-long runs, takes off and draws shop sheets for rectangular and round ducts", async () => {
    let proposal: SpoolProposal | undefined;
    let rectTakeoff: SpoolTakeoff | undefined;
    let roundTakeoff: SpoolTakeoff | undefined;
    let sheets: ReturnType<typeof documents.spoolSheets> | undefined;
    const out = await run((ctx) => {
      const main = routes.along(ctx, {
        level: "L1", domain: "duct", height: units.ft(10), system: DUCT_SYS, id: "dm",
        size: routes.rect(units.in(24), units.in(12)), points: [ft(0, 0), ft(15, 0), ft(15, 8)],
      });
      const branch = routes.branch(ctx, {
        level: "L1", domain: "duct", system: DUCT_SYS, id: "db", trunk: main.segment(1),
        size: routes.round(units.in(10)), points: [ft(6, 0), ft(6, -6)],
      });
      const ids = [main.segment(1), main.segment(2), branch.segment(1)];
      proposal = routes.proposeSpools(ctx, ids, { maxLength: units.ft(10), splitLongSegments: true, startNumber: "DS-101" });
      expect(proposal.problems).toEqual([]);
      expect(proposal.splits?.length).toBeGreaterThanOrEqual(1);
      expect(proposal.spools.every((s) => s.domain === "duct")).toBe(true);
      const stored = routes.makeSpools(ctx, proposal.spools, { splits: proposal.splits });
      expect(stored).toEqual(proposal.spools.map((s) => s.number));
      const branchSpool = proposal.spools.find((s) => s.segmentIds.includes(branch.segment(1)))!;
      const elbowSpool = proposal.spools.find((s) => s.segmentIds.includes(main.segment(2)))!;
      rectTakeoff = routes.spoolTakeoff(ctx, elbowSpool.number);
      roundTakeoff = routes.spoolTakeoff(ctx, branchSpool.number);
      expect(rectTakeoff.domain).toBe("duct");
      expect(rectTakeoff.pieces[0]).toMatchObject({ shape: "rect", size: '24"x12"', widthMm: 609.6, heightMm: 304.8, nominalMm: 0 });
      expect(roundTakeoff.domain).toBe("duct");
      expect(roundTakeoff.pieces[0]).toMatchObject({ shape: "round", size: '10"Ø', diameterMm: 254, nominalMm: 0 });

      // Fabricator take-out table with typed rectangular width/height and round diameter entries.
      const fab = routes.spoolTakeoff(ctx, elbowSpool.number, {
        cutRule: "fabricator",
        takeoutTable: {
          name: "Sheet Metal Standard",
          entries: [{ fittingType: "elbow", width: units.in(24), height: units.in(12), takeout: units.in(18) }],
        },
      });
      expect(fab.problems).toEqual([]);
      expect(fab.pieces.find((p) => p.segmentId === main.segment(2))?.cutLengthMm).toBeCloseTo(8 * 304.8 - 18 * 25.4, 2);

      sheets = documents.spoolSheets(ctx, { spools: stored, firstSheet: "M-651", scheduleSheet: "M-650" });
    });
    const model = applyOutput(baseModel(), out);
    expect(sheets!.scheduleSheetId).not.toBeNull();
    const firstSpool = proposal!.spools[0]!.number;
    const sheetBlock = resolveField(model.elements, DUCT_SYS.id, `spool_sheet.${firstSpool.replace(/-/g, "_")}`).text;
    expect(sheetBlock).toContain(`SPOOL ${firstSpool} · Supply Air Main`);
    expect(sheetBlock).toContain("of duct");
    const schedBlock = resolveField(model.elements, DUCT_SYS.id, "spool_schedule").text;
    expect(schedBlock).toMatch(/of duct\.$/);
    const viewId = sheets!.isometricViews[firstSpool]!;
    expect((model.elements[viewId] as ViewElement).props?.locked).toBe(true);
  });

  it("refuses mixing pipe and duct segments in the same spool via routes.makeSpools", async () => {
    await expect(run((ctx) => {
      const pIds = route(ctx);
      const duct = routes.along(ctx, {
        level: "L1", domain: "duct", height: units.ft(10), system: DUCT_SYS, id: "dm",
        size: routes.rect(units.in(20), units.in(10)), points: [ft(0, 20), ft(10, 20)],
      });
      routes.makeSpools(ctx, [{ number: "MIX-101", segmentIds: [pIds[0]!, duct.segment(1)] }]);
    })).rejects.toThrow(/mixes pipe and duct/);
  });

  it("discovers duct spool helpers in reference search and declarations", () => {
    const decl = kitDeclarations();
    expect(decl).toContain('export type SpoolDomain = "pipe" | "duct"');
    expect(decl).toContain("readonly width?: Measure");
    const hits = searchReference("duct spool sheet cut list").map((h) => h.name);
    expect(hits).toEqual(expect.arrayContaining(["documents.spoolSheets", "routes.proposeSpools", "routes.spoolTakeoff"]));
  });
});
