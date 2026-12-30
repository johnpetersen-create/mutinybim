/**
 * @jest-environment node
 *
 * #2323 in the kit: `electrical.loadScenarios` totals declared scenarios on a
 * panel's circuits (the `electrical.loads` read's `scenarios` option) and
 * `electrical.placeLoadScenarios` stores the same scenarios on a live sheet
 * block. Synthetic fixture: the reference building's H1 (277/480 V 3-phase).
 */
import { buildSheetSceneFor, executeCommand, withUpgradePolicy, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { referenceBuilding } from "../../bim-kernel/__tests__/fixtures/electrical-building";
import { defineScript, documents, electrical, runScript, searchReference, sliceModel, units, type LoadScenarioSpec, type LoadScenariosResult, type ScriptContext } from "../src";

const ALL_KINDS = ["part", "part_type", "service_link", "service_catalog", "organization", "load_point", "sheet", "determination"];

function apply(m: ModelState, cmds: readonly Command[]): ModelState {
  return withUpgradePolicy(() => true, () => cmds.reduce((cur, c) => {
    const r = executeCommand(cur, c);
    if (!r.ok) throw new Error(`${c.type}: ${r.error.message}`);
    return { ...r.model, revision: (cur.revision + 1) as Revision };
  }, m));
}

async function preview(model: ModelState, run: (ctx: ScriptContext) => void, kinds = ALL_KINDS) {
  const script = defineScript({ kind: "layout", reads: { levels: true, kinds }, parameters: {}, run });
  return runScript(script, { slice: { ...sliceModel(model, script.manifest.reads), features: Object.values(PROTOCOL_FEATURES) }, values: {}, scriptHash: "sha256:load-scenarios-kit" });
}

const SUMMER: LoadScenarioSpec = { name: "Summer peak", circuits: ["H1-1,3,5", "c-rtu2", "h1-13", "H1-15"], coincidence: 0.9, inrushVa: units.of("power_apparent", 6, "kVA"), basis: "Mechanical schedule rev B, reviewed" };
const KITCHEN: LoadScenarioSpec = { name: "Kitchen service", circuits: ["H1-19,21,23", "H1-13", "H1-15", "H1-17"], coincidence: 1, basis: "Kitchen operator's stated hours" };

describe("electrical.loadScenarios and placeLoadScenarios (#2323)", () => {
  beforeAll(() => installFirstPartyAddOns());

  it("totals the scenarios the same as the read, with the starting load as a measure or VA", async () => {
    let result: LoadScenariosResult | undefined;
    let viaNumber: LoadScenariosResult | undefined;
    const out = await preview(referenceBuilding().head, (ctx) => {
      result = electrical.loadScenarios(ctx, "H1", [SUMMER, KITCHEN]);
      viaNumber = electrical.loadScenarios(ctx, "h1", [{ ...SUMMER, inrushVa: 6000 }, KITCHEN]);
      ctx.report("Scenarios", result);
    });
    expect(out.report?.[0]?.label).toBe("Scenarios");
    expect(result?.rows.map((r) => r.simultaneousVa)).toEqual([42_540, 11_500]);
    expect(result?.rows[0]?.simultaneousA).toBe(51.2);
    expect(result?.rows[0]?.perPhase).toEqual([
      { phase: "A", connectedVa: 13_800, simultaneousVa: 12_420, simultaneousA: 44.8 },
      { phase: "B", connectedVa: 13_800, simultaneousVa: 12_420, simultaneousA: 44.8 },
      { phase: "C", connectedVa: 13_000, simultaneousVa: 11_700, simultaneousA: 42.2 },
    ]);
    expect(result).toMatchObject({ largest: "Summer peak", panelId: "h1", purpose: "declared_assumptions" });
    expect(viaNumber?.rows).toEqual(result?.rows);
  });

  it("reads and places known scenarios even if a different panel circuit lacks a load", async () => {
    const b = referenceBuilding();
    b.place("rtu9", "mech3", { voltage: 460 }, "RTU-9");
    b.ok({ type: "create_service_link", linkId: "c-rtu9", sourceId: "h1", positions: [25, 27, 29], members: [{ elementId: "rtu9" }] });
    let result: LoadScenariosResult | undefined;
    const out = await preview(b.head, (ctx) => {
      result = electrical.loadScenarios(ctx, "H1", [SUMMER, { ...KITCHEN, circuits: ["c-rtu9"] }]);
      const sheet = documents.sheet(ctx, { number: "E-701", name: "Summer" });
      electrical.placeLoadScenarios(ctx, sheet, "H1", [SUMMER], { x: units.mm(20), y: units.mm(30) });
    });
    expect(result?.rows.map(row => row.simultaneousVa)).toEqual([42_540, null]);
    expect(out.kind).toBe("edits");
  });

  it("refuses a partial read, a misspelled key and an unknown panel in words", async () => {
    // A slice that leaves a record out (the sheet) is not whole; one whose parts pull in every type and circuit is.
    const withSheet = referenceBuilding();
    withSheet.ok({ type: "create_sheet", sheetId: "sheet-x", number: "X-1", name: "Other" });
    await expect(preview(withSheet.head, (ctx) => { electrical.loadScenarios(ctx, "H1", [SUMMER]); }, ["part"]))
      .rejects.toThrow(/partial inventory/);
    await expect(preview(referenceBuilding().head, (ctx) => { electrical.loadScenarios(ctx, "H1", [{ ...SUMMER, inrush: 5 } as unknown as LoadScenarioSpec]); }))
      .rejects.toThrow(/inrush/);
    await expect(preview(referenceBuilding().head, (ctx) => { electrical.loadScenarios(ctx, "H9", [SUMMER]); }))
      .rejects.toThrow(/No panel "H9"/);
  });

  it("places a live block: the saved sheet prints the totals and follows a load edit", async () => {
    const base = referenceBuilding().head;
    const out = await preview(base, (ctx) => {
      const sheet = documents.sheet(ctx, { number: "E-900", name: "Scenarios", id: "sheet-e900" });
      electrical.placeLoadScenarios(ctx, sheet, "H1", [SUMMER, KITCHEN], { x: units.mm(40), y: units.mm(30) }, { id: "blk-scenarios" });
    });
    if (out.kind !== "edits") throw new Error(JSON.stringify(out));
    const saved = apply(base, out.batches);
    const block = JSON.stringify(saved.elements["blk-scenarios"]);
    expect(block).toContain("electrical.load_scenarios");
    expect(block).not.toContain("42540");
    const words = (m: ModelState) => buildSheetSceneFor(m, "sheet-e900", { projectName: "Kit" }).primitives.flatMap((p) => (p.kind === "text" ? [p.text] : [])).join(" ");
    expect(words(saved)).toContain("42,540");
    const edited = apply(saved, [{ type: "set_parameters", id: "k3", scope: "instance", values: { load_va: 12_000 } } as Command]);
    expect(words(edited)).toContain("14,500");
  });

  it("refuses what a block can't store before placing anything", async () => {
    await expect(preview(referenceBuilding().head, (ctx) => {
      const sheet = documents.sheet(ctx, { number: "E-900", name: "Scenarios" });
      electrical.placeLoadScenarios(ctx, sheet, "H1", [{ ...KITCHEN, circuits: ["H1-13;H1-15"] }], { x: units.mm(40), y: units.mm(30) });
    })).rejects.toThrow(/";"/);
    await expect(preview(referenceBuilding().head, (ctx) => {
      const sheet = documents.sheet(ctx, { number: "E-900", name: "Scenarios" });
      electrical.placeLoadScenarios(ctx, sheet, "H1", [{ ...KITCHEN, basis: "y".repeat(401) }], { x: units.mm(40), y: units.mm(30) });
    })).rejects.toThrow(/at most 400/);
  });

  it("records a resolved scenario as a status: draft decision anchored to the panel, with circuit inputs and per-phase provenance", async () => {
    const base = referenceBuilding().head;
    let detId = "";
    const out = await preview(base, (ctx) => {
      detId = electrical.recordLoadScenarioDraft(ctx, "H1", SUMMER, { decidedBy: "K. Engineer, PE", determinationId: "det-summer-peak" });
      const entries = ctx.decisions.query({ subjectId: "h1", key: "electrical.load_scenario" });
      ctx.report("Draft entries", entries);
    });
    if (out.kind !== "edits") throw new Error(JSON.stringify(out));
    expect(detId).toBe("det-summer-peak");
    const saved = apply(base, out.batches);
    const det = saved.elements[detId];
    expect(det?.kind).toBe("determination");
    if (det?.kind !== "determination") throw new Error("expected determination");
    expect(det.determination).toMatchObject({
      subject: { kind: "element", id: "h1" },
      key: "electrical.load_scenario",
      value: 42_540,
      unit: "VA",
      status: "draft",
      decidedBy: "K. Engineer, PE",
      confidence: "low",
    });
    expect(det.determination.reasoning).toMatch(/Summer peak/);
    expect(det.determination.reasoning).toMatch(/Mechanical schedule rev B, reviewed/);
    expect(det.determination.reasoning).toMatch(/not a code demand calculation/);
    expect(det.determination.inputs).toEqual(expect.arrayContaining([
      { key: "scenario.name", value: "Summer peak" },
      { key: "scenario.basis", value: "Mechanical schedule rev B, reviewed" },
      { key: "scenario.coincidence", value: 0.9 },
      { key: "scenario.inrush_va", value: 6000, unit: "VA" },
      { key: "scenario.phase_a_va", value: 12_420, unit: "VA" },
      { key: "scenario.phase_c_va", value: 11_700, unit: "VA" },
      { key: "service_link.connected_va", elementId: "c-rtu1", value: 24_000, unit: "VA" },
    ]));
  });

  it("refuses to record a draft decision for an unresolved scenario, blank decidedBy, or partial read", async () => {
    await expect(preview(referenceBuilding().head, (ctx) => {
      electrical.recordLoadScenarioDraft(ctx, "H1", { ...SUMMER, circuits: ["H1-99"] }, { decidedBy: "PE" });
    })).rejects.toThrow(/Cannot record a draft decision for unresolved scenario/);
    await expect(preview(referenceBuilding().head, (ctx) => {
      electrical.recordLoadScenarioDraft(ctx, "H1", SUMMER, { decidedBy: "   " });
    })).rejects.toThrow(/decidedBy/);
    await expect(preview(referenceBuilding().head, (ctx) => {
      electrical.recordLoadScenarioDraft(ctx, "H1", SUMMER, { decidedBy: "PE", extra: 1 } as never);
    })).rejects.toThrow(/extra/);
    const withSheet = referenceBuilding();
    withSheet.ok({ type: "create_sheet", sheetId: "sheet-x", number: "X-1", name: "Other" });
    await expect(preview(withSheet.head, (ctx) => {
      electrical.recordLoadScenarioDraft(ctx, "H1", SUMMER, { decidedBy: "PE" });
    }, ["part"])).rejects.toThrow(/partial inventory/);
  });

  it("preserves the full basis of a scenario longer than a single decision input", async () => {
    const base = referenceBuilding().head;
    const basis = "a".repeat(399) + "b".repeat(101);
    const result = await preview(base, (ctx) => {
      electrical.recordLoadScenarioDraft(ctx, "H1", { ...SUMMER, basis }, { decidedBy: "Reviewer", determinationId: "long-basis" });
    });
    if (result.kind !== "edits") throw new Error("Expected a draft");
    const record = apply(base, result.batches).elements["long-basis"];
    if (record?.kind !== "determination") throw new Error("Missing draft");
    const source = record.determination.inputs?.filter(i => i.key.startsWith("scenario.basis")).map(i => i.value).join("");
    expect(source).toBe(basis);
    expect(record.determination.reasoning).toContain(basis);
  });

  it("reports large scenarios without dropping circuit references from a draft", async () => {
    const b = referenceBuilding();
    b.place("extra-panel", "panel480", { panel_name: "EP" }, "EP");
    const circuits: string[] = [];
    for (let n = 1; n <= 39; n++) {
      const id = "extra-" + n;
      b.place(id, "mech1", { voltage: 277, load_va: 277 }, "M-" + n);
      const linkId = "c-" + id;
      b.ok({ type: "create_service_link", linkId, sourceId: "extra-panel", positions: [n], members: [{ elementId: id }] });
      circuits.push(linkId);
    }
    const scenario = { ...SUMMER, circuits };
    const read = await preview(b.head, (ctx) => ctx.report("load", electrical.loadScenarios(ctx, "EP", [scenario]).rows[0]?.connectedVa));
    expect(read.report?.[0]?.value).toBe(39 * 277);
    const record = (ids: string[]) => preview(b.head, (ctx) => {
      electrical.recordLoadScenarioDraft(ctx, "EP", { ...scenario, circuits: ids }, { decidedBy: "Reviewer", determinationId: "many" });
    });
    const atLimit = await record(circuits.slice(0, 38));
    if (atLimit.kind !== "edits") throw new Error("Expected draft at capacity");
    const item = apply(b.head, atLimit.batches).elements.many;
    if (item?.kind !== "determination") throw new Error("Missing draft");
    expect(item.determination.inputs?.filter(i => i.key === "service_link.connected_va")).toHaveLength(38);
    await expect(record(circuits)).rejects.toThrow(/51 inputs.*50.*circuit/i);
  });

  it("is found in the reference by the words people use", () => {
    for (const q of ["what if circuits run together", "simultaneous load", "coincidence", "save load scenario draft decision"]) {
      expect(searchReference(q).slice(0, 8).map((h) => h.name)).toEqual(expect.arrayContaining([expect.stringMatching(/loadScenarios|recordLoadScenarioDraft|panel-load-scenarios/)]));
    }
  });
});
