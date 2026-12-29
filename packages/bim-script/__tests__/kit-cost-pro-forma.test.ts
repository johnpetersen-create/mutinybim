/**
 * @jest-environment node
 *
 * cost.proForma from a script: it reads the script's working model (floors the
 * script just drew count), needs the whole model, turns bad assumptions into the
 * kit's own refusal, and adds no edit: the assumptions never reach the model.
 */
import { DEFAULT_SETTINGS, type BimElement, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { PROTOCOL_FEATURES, serverProtocol } from "@permitzip/bim-sync";
import { building, cost, defineScript, kitDeclarations, runScript, sliceModel, units, type ProFormaInput, type ProFormaReport, type ScriptContext } from "../src";
import { typeCheck } from "./support/type-check";

it("declares the optional count on pro forma warnings in the script editor", () => {
  expect(typeCheck(new Map([["/kit/bim-script.d.ts", kitDeclarations()], ["/script.ts", `
    import type { ProFormaReport } from "@permitzip/bim-script";
    declare const report: ProFormaReport;
    const count: "units" | "stalls" | undefined = report.warnings[0]?.quantity;
  `]]))).toEqual([]);
});

const FEATURES = [...new Set([...Object.values(PROTOCOL_FEATURES), ...serverProtocol().features])];

const usd = (dollars: number) => ({ minor: Math.round(dollars * 100), currency: "USD" });
const { ft } = units;
const rect = (x0: number, y0: number, x1: number, y1: number) => [
  { x: ft(x0), y: ft(y0) },
  { x: ft(x1), y: ft(y0) },
  { x: ft(x1), y: ft(y1) },
  { x: ft(x0), y: ft(y1) },
];

function head(): ModelState {
  const els = [{ id: "L1", version: 1, authoredRev: {}, kind: "level", name: "Level 1", elevationMm: 0 }] as unknown as BimElement[];
  return { modelId: "kit-pro-forma", revision: 3 as Revision, elements: Object.fromEntries(els.map((e) => [e.id, e])), connections: [], settings: DEFAULT_SETTINGS };
}

const INPUT: ProFormaInput = {
  currency: "USD",
  columns: "none",
  capRate: 0.06,
  uses: {
    residential: { hardCost: { amount: usd(200), per: "ft2" }, rent: { amount: usd(30), per: "ft2", period: "year" }, efficiency: 0.8 },
    parking_garage: { hardCost: { amount: usd(25_000), per: "stall" } },
  },
};

async function run(reads: { all?: boolean }, body: (ctx: ScriptContext) => unknown) {
  const script = defineScript({ kind: "layout", reads, parameters: {}, run: (ctx) => void ctx.report("out", body(ctx) as never) });
  return runScript(script, { slice: sliceModel(head(), reads, [], FEATURES), values: {}, scriptHash: "kit-pro-forma" });
}

describe("cost.proForma from a script", () => {
  it("reads the floors and stalls the script just drew, and adds no edit of its own", async () => {
    const output = await run({ all: true }, (ctx) => {
      building.floor(ctx, { level: "Level 1", points: rect(0, 0, 100, 50), thickness: units.in(10), occupancy: "residential" });
      building.floor(ctx, { level: "Level 1", points: rect(0, 60, 100, 110), thickness: units.in(10), occupancy: "parking_garage", values: { "development.parking_stalls": 20 } });
      return cost.proForma(ctx, INPUT);
    });
    // The script's two floors are its only steps: the pro forma adds none.
    expect(output.kind === "edits" && output.steps).toBe(2);
    const r = output.report?.[0]?.value as unknown as ProFormaReport;
    const [all] = r.columns;
    // 5,000 SF residential × $200 + 20 stalls × $25,000 = $1,500,000; rent 4,000 rentable SF × $30 = $120,000 a year.
    expect(all!.hardCost).toEqual(usd(1_500_000));
    expect(all!.grossPotentialRent).toEqual(usd(120_000));
    expect(all!.noi).toEqual(usd(120_000));
    expect(all!.stabilizedValue).toEqual(usd(2_000_000));
    expect(r.sources.find((s) => s.quantity === "stalls")?.source).toBe("model");
    // The edits the script returns are its two floors; nothing financial rides along.
    expect(JSON.stringify(output.kind === "edits" ? output.batches : null)).not.toMatch(/minor|capRate|USD/);
  });

  it("needs the whole model, so a floor left out of reads is never read as missing", async () => {
    await expect(run({}, (ctx) => cost.proForma(ctx, INPUT))).rejects.toThrow(/set reads: \{ all: true \}/);
  });

  it("refuses a malformed assumption in the kit's words", async () => {
    await expect(run({ all: true }, (ctx) => cost.proForma(ctx, { ...INPUT, capRate: 6 }))).rejects.toThrow(/capRate is a share more than 0 and less than 1/);
    await expect(run({ all: true }, (ctx) => cost.proForma(ctx, undefined as unknown as ProFormaInput))).rejects.toThrow(/takes your script's ctx, then the assumptions/);
    await expect(run({ all: true }, () => (cost.proForma as unknown as (...a: unknown[]) => unknown)(INPUT))).rejects.toThrow(/cost\.proForma\(ctx, input\): the first argument must be the script context/);
  });
});
