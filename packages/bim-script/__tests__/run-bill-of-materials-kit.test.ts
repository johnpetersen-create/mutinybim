/**
 * @jest-environment node
 *
 * #2285, third step, in the kit: `routes.setSystemProduct` stores a run
 * product on its system (a lead time refused without its source),
 * `schedule.billOfMaterials` with `runs` lists runs by length, and
 * `documents.runBillOfMaterialsSchedule` prints the same rows live.
 */
import { DEFAULT_SETTINGS, type BimElement, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { defineScript, documents, kitDeclarations, routes, runScript, schedule, searchReference, sliceModel, type BillOfMaterials } from "../src";

const FEATURES = Object.values(PROTOCOL_FEATURES);

function baseModel(): ModelState {
  const level = { id: "L1", version: 1, authoredRev: {}, kind: "level", name: "Level 1", elevationMm: 0 } as unknown as BimElement;
  return { modelId: "run-bill-kit", revision: 1 as Revision, elements: { L1: level }, connections: [], settings: DEFAULT_SETTINGS };
}

type Ctx = Parameters<Parameters<typeof defineScript>[0]["run"]>[0];
type Route = Extract<Command, { type: "route_run" }>;

const route = (idPrefix: string, system: Route["system"], size: Route["size"], points: Route["points"]): Route =>
  ({ type: "route_run", idPrefix, domain: "profile", levelId: "L1", elevationMm: 3000, system, size, points }) as Route;

function drawRuns(ctx: Ctx): void {
  const busway = { id: "sys-bus", kind: "electrical.busway_path", name: "Busway A" };
  const tray = { id: "sys-tray", kind: "electrical.data_tray", name: "Data tray" };
  ctx.edit(route("bus", busway, { shape: "rect", width: 203.2, height: 127 }, [{ x: 0, y: 0 }, { x: 10_000, y: 0 }, { x: 10_000, y: 4_000 }]));
  ctx.edit(route("tray", tray, { shape: "rect", width: 457.2, height: 101.6, openWallMm: 2 }, [{ x: 0, y: 2_000 }, { x: 6_000, y: 2_000 }]));
}

async function run(body: (ctx: Ctx) => void, reads: Parameters<typeof defineScript>[0]["reads"] = { all: true }) {
  const script = defineScript({ kind: "layout", reads, parameters: {}, run: (ctx) => body(ctx) });
  return runScript(script, { slice: sliceModel(baseModel(), reads, [], FEATURES), values: {}, scriptHash: "sha256:run-bill-kit" });
}

describe("runs in the bill of materials, in the kit (#2285)", () => {
  it("stores a run product on its system, reads runs by length and prints the same rows", async () => {
    let bill: BillOfMaterials | undefined;
    let rows: ReturnType<typeof documents.scheduleRows> | undefined;
    await run((ctx) => {
      drawRuns(ctx);
      expect(routes.setSystemProduct(ctx, "sys-bus", {
        manufacturer: "Example Busway Co",
        model: "XB-4000",
        cutSheet: "https://example.com/xb-4000.pdf",
        leadTime: { weeks: 30, source: "Quote Q-300", basis: "selected" },
      })).toEqual({ systemId: "sys-bus" });
      bill = schedule.billOfMaterials(ctx, { longLeadOver: { weeks: 12 }, runs: {} });
      const view = documents.runBillOfMaterialsSchedule(ctx, { longLeadOver: { weeks: 12 }, id: "view-runs" });
      rows = documents.scheduleRows(ctx, view);
    });
    expect(bill!.rows).toEqual([]);
    expect(bill!.runs.map((r) => [r.label, Math.round(r.quantity), r.sizes.map((s) => s.size), r.product, r.leadTime?.weeks ?? null, r.longLead])).toEqual([
      ["Busway A", 14, ['8"x5"'], "Example Busway Co XB-4000", 30, true],
      ["Data tray", 6, ['18"x4"'], "Generic, not selected", null, false],
    ]);
    expect(rows!.rows.map((r) => r.display)).toEqual([
      expect.objectContaining({ name: "Busway A", system_run_sizes: '8"x5"', product: "Example Busway Co", system_product_model: "XB-4000", system_cut_sheet: "https://example.com/xb-4000.pdf", system_lead_weeks: "30", system_lead_source: "Quote Q-300", long_lead: "LONG LEAD" }),
      expect.objectContaining({ name: "Data tray", product: "Generic, not selected", long_lead: "" }),
    ]);
  });

  it("keeps only the system kinds asked for, and clears a stored lead time with null", async () => {
    await run((ctx) => {
      drawRuns(ctx);
      routes.setSystemProduct(ctx, "sys-bus", { manufacturer: "Example Busway Co", leadTime: { weeks: 30, source: "Quote Q-300" } });
      const busOnly = schedule.billOfMaterials(ctx, { runs: { systemKinds: ["electrical.busway_path"] } });
      expect(busOnly.runs.map((r) => r.systemId)).toEqual(["sys-bus"]);
      const view = documents.runBillOfMaterialsSchedule(ctx, { systemKinds: ["electrical.busway_path"], id: "view-bus" });
      expect(documents.scheduleRows(ctx, view).rows.map((r) => r.display.name)).toEqual(["Busway A"]);
      routes.setSystemProduct(ctx, "sys-bus", { leadTime: null });
      const cleared = schedule.billOfMaterials(ctx, { runs: {}, longLeadOver: { weeks: 12 } }).runs.find((r) => r.systemId === "sys-bus")!;
      expect(cleared).toMatchObject({ manufacturer: "Example Busway Co", leadTime: null, longLead: false });
    });
  });

  it("refuses a lead time with no source, a part type, and the runs option on the part schedule", async () => {
    await expect(run((ctx) => {
      drawRuns(ctx);
      routes.setSystemProduct(ctx, "sys-bus", { leadTime: { weeks: 30, source: " " } });
    })).rejects.toThrow(/routes\.setSystemProduct: Busway A: a lead time needs its source/);
    await expect(run((ctx) => {
      drawRuns(ctx);
      routes.setSystemProduct(ctx, "bus-s1", { manufacturer: "Maker" });
    })).rejects.toThrow(/bus-s1 is not a system/);
    await expect(run((ctx) => {
      documents.billOfMaterialsSchedule(ctx, { runs: {} } as never);
    })).rejects.toThrow(/use documents\.runBillOfMaterialsSchedule/);
  });

  it("refuses to read runs without every run and system", async () => {
    await expect(run((ctx) => {
      schedule.billOfMaterials(ctx, { runs: {} });
    }, { kinds: ["part", "part_type", "submittal"] })).rejects.toThrow(/add "run_segment", "mep_system" to reads\.kinds/);
  });

  it("is in the reference and the declarations", () => {
    const decl = kitDeclarations();
    expect(decl).toContain("setSystemProduct(ctx: ScriptContext, systemId: string, input: RunProductInput)");
    expect(decl).toContain("runBillOfMaterialsSchedule(ctx: ScriptContext, input?: RunBillOfMaterialsScheduleOptions)");
    expect(decl).toContain("export interface BillOfMaterialsRunRow");
    const hits = searchReference("busway bill of materials by length").map((h) => h.name);
    expect(hits).toEqual(expect.arrayContaining(["documents.runBillOfMaterialsSchedule"]));
  });
});
