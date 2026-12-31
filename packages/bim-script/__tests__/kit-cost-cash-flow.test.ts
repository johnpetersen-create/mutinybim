/**
 * @jest-environment node
 *
 * cost.cashFlow from a script: reads live floors and dated construction stages,
 * reconciles to exact cents, requires reads: { all: true }, refuses misspelt
 * options before reading the model, and writes zero money to the model.
 */
import { DEFAULT_SETTINGS, type BimElement, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { PROTOCOL_FEATURES, serverProtocol } from "@permitzip/bim-sync";
import { building, cost, defineScript, kitDeclarations, runScript, schedule, sliceModel, units, type CashFlowInput, type CashFlowReport, type ScriptContext } from "../src";
import { typeCheck } from "./support/type-check";

it("declares CashFlowInput and CashFlowReport cleanly in the script editor", () => {
  expect(
    typeCheck(
      new Map([
        ["/kit/bim-script.d.ts", kitDeclarations()],
        [
          "/script.ts",
          `
          import { cost, type CashFlowInput, type CashFlowReport, type ScriptContext } from "@permitzip/bim-script";
          declare const ctx: ScriptContext;
          declare const input: CashFlowInput;
          const report: CashFlowReport = cost.cashFlow(ctx, input);
          const irr: number | null = report.summary.annualIrr;
          const reason: string | null = report.summary.irrReason;
          const m0: string | undefined = report.months[0]?.month;
          void irr; void reason; void m0;
          `,
        ],
      ]),
    ),
  ).toEqual([]);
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
  return { modelId: "kit-cash-flow", revision: 5 as Revision, elements: Object.fromEntries(els.map((e) => [e.id, e])), connections: [], settings: DEFAULT_SETTINGS };
}

const INPUT: CashFlowInput = {
  currency: "USD",
  capRate: 0.06,
  vacancy: 0,
  opex: { shareOfIncome: 0 },
  softCostShare: 0.25,
  land: usd(1_000_000),
  uses: {
    residential: {
      label: "Residential",
      hardCost: { amount: usd(200), per: "ft2" },
      rent: { amount: usd(25), per: "ft2", period: "year" },
    },
  },
  timing: {
    landMonth: "2026-12",
    leaseUpMonths: 6,
    holdMonthsAfterBuild: 18,
    sellingCostShare: 0,
  },
};

async function run(reads: { all?: boolean }, body: (ctx: ScriptContext) => unknown) {
  const script = defineScript({ kind: "layout", reads, parameters: {}, run: (ctx) => void ctx.report("out", body(ctx) as never) });
  return runScript(script, { slice: sliceModel(head(), reads, [], FEATURES), values: {}, scriptHash: "kit-cash-flow" });
}

describe("cost.cashFlow from a script", () => {
  it("computes the #4441 12-month vs 24-month comparison from model stages without writing money", async () => {
    const output = await run({ all: true }, (ctx) => {
      const slab = building.floor(ctx, { level: "Level 1", points: rect(0, 0, 200, 120), thickness: units.in(10), occupancy: "residential" });
      const stageId = schedule.addStage(ctx, {
        id: "st-main",
        name: "Main Build",
        plannedStart: "2027-01-01",
        plannedFinish: "2027-12-31",
        elementIds: [slab],
      });
      const r12 = cost.cashFlow(ctx, INPUT);
      const r24 = cost.cashFlow(ctx, {
        ...INPUT,
        timing: { ...INPUT.timing, stageDates: { [stageId]: { start: "2027-01-01", finish: "2028-12-31" } } },
      });
      const pack = (r: CashFlowReport) => ({
        status: r.status,
        months: r.months.length,
        saleMonth: r.saleMonth,
        annualIrr: r.summary.annualIrr,
        irrReason: r.summary.irrReason,
        peakCashMinor: r.summary.peakCashNeeded?.minor ?? null,
        equityMultiple: r.summary.equityMultiple,
        hardSum: r.months.reduce((a, m) => a + m.hardCost.minor, 0),
        proFormaHard: r.proForma.total.hardCost.minor,
        softSum: r.months.reduce((a, m) => a + m.softCost.minor, 0),
        proFormaSoft: r.proForma.total.softCost.minor,
        landSum: r.months.reduce((a, m) => a + m.land.minor, 0),
        proFormaLand: r.proForma.total.land.minor,
      });
      return { r12: pack(r12), r24: pack(r24) };
    });

    expect(output.kind).toBe("edits");
    type Packed = {
      status: string;
      months: number;
      saleMonth: string | null;
      annualIrr: number | null;
      irrReason: string | null;
      peakCashMinor: number | null;
      equityMultiple: number | null;
      hardSum: number;
      proFormaHard: number;
      softSum: number;
      proFormaSoft: number;
      landSum: number;
      proFormaLand: number;
    };
    const { r12, r24 } = output.report?.[0]?.value as unknown as { r12: Packed; r24: Packed };
    expect(r12.status).toBe("complete");
    expect(r24.status).toBe("complete");
    expect((r12.annualIrr! * 100).toFixed(1)).toBe("24.1");
    expect((r24.annualIrr! * 100).toFixed(1)).toBe("18.1");
    expect(r12.hardSum).toBe(r12.proFormaHard);
    expect(r12.softSum).toBe(r12.proFormaSoft);
    expect(r12.landSum).toBe(r12.proFormaLand);
    expect(r24.hardSum).toBe(r24.proFormaHard);
    expect(r24.softSum).toBe(r24.proFormaSoft);
    expect(r24.landSum).toBe(r24.proFormaLand);
    // Nothing financial appears in the script's model edits.
    expect(JSON.stringify(output.kind === "edits" ? output.batches : null)).not.toMatch(/minor|capRate|USD|irr/i);
  });

  it("needs the whole model (reads: { all: true })", async () => {
    await expect(run({}, (ctx) => cost.cashFlow(ctx, INPUT))).rejects.toThrow(/set reads: \{ all: true \}/);
  });

  it("refuses misspelt options in input, timing and stageDates before reading the model", async () => {
    const fakeCtx = { edit: () => undefined, id: () => "x", report: () => undefined } as unknown as ScriptContext;
    expect(() => cost.cashFlow(fakeCtx, { ...INPUT, extraKey: 1 } as unknown as CashFlowInput)).toThrow(/"extraKey"/);
    expect(() =>
      cost.cashFlow(fakeCtx, { ...INPUT, timing: { ...INPUT.timing, leaseUpMonth: 6 } } as unknown as CashFlowInput),
    ).toThrow(/"leaseUpMonth".*"leaseUpMonths"/);
    expect(() =>
      cost.cashFlow(fakeCtx, {
        ...INPUT,
        timing: { ...INPUT.timing, stageDates: { "st-1": { start: "2027-01-01", end: "2027-12-31" } } },
      } as unknown as CashFlowInput),
    ).toThrow(/"end"/);
  });

  it("refuses malformed inputs and wrong ctx in the kit's words", async () => {
    await expect(run({ all: true }, (ctx) => cost.cashFlow(ctx, undefined as unknown as CashFlowInput))).rejects.toThrow(/takes your script's ctx/);
    await expect(run({ all: true }, () => (cost.cashFlow as unknown as (...a: unknown[]) => unknown)(INPUT))).rejects.toThrow(
      /cost\.cashFlow\(ctx, input\): the first argument must be the script context/,
    );
  });
});
