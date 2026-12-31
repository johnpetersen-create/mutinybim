/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import {
  building,
  defineScript,
  electrical,
  runScript,
  sliceModel,
  units,
  type AnnualDaylightStudyResult,
  type HourlySkyPoint,
  type ScriptContext,
  type ScriptDefinition,
  type ScriptOutput,
} from "@permitzip/bim-script";
import { serverProtocol } from "@permitzip/bim-sync";

installFirstPartyAddOns();

const mm = units.mm;
const at = (x: number, y: number) => ({ x: mm(x), y: mm(y) });
const EMPTY: ModelState = { modelId: "annual-daylight-kit", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };

async function run(script: ScriptDefinition, model = EMPTY): Promise<ScriptOutput> {
  const slice = sliceModel(model, script.manifest.reads, [], serverProtocol().features);
  return withUpgradePolicy(() => true, () => runScript(script, { slice, values: {}, scriptHash: "sha256:annual-daylight-kit" }));
}

function apply(model: ModelState, cmds: readonly Command[]): ModelState {
  return withUpgradePolicy(() => true, () =>
    cmds.reduce<ModelState>((m, cmd) => {
      const r = executeCommand(m, cmd);
      if (!r.ok) throw new Error(r.error.message);
      return r.model;
    }, model),
  );
}

function makeHourly(): HourlySkyPoint[] {
  const monthLengths = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as const;
  const rows: HourlySkyPoint[] = [];
  for (let m = 1; m <= 12; m++) {
    for (let d = 1; d <= monthLengths[m - 1]!; d++) {
      for (let h = 8; h < 18; h++) {
        const factor = Math.sin(((h - 6) / 12) * Math.PI);
        rows.push({ month: m, day: d, hour: h, dniWm2: Math.round(680 * factor), dhiWm2: Math.round(120 * factor) });
      }
    }
  }
  return rows;
}

function makeEpw(rows: readonly HourlySkyPoint[]): string {
  const header = [
    "LOCATION,Richmond,VA,USA,TMY3,724010,37.54,-77.44,-5.0,50.0",
    "DATA PERIODS,1,1,Data,Sunday,1/1,12/31",
  ];
  const body = rows.map((r) => {
    const c = new Array<string>(16).fill("0");
    c[0] = "2027";
    c[1] = String(r.month);
    c[2] = String(r.day);
    c[3] = String(r.hour + 1);
    c[4] = "60";
    c[14] = String(r.dniWm2);
    c[15] = String(r.dhiWm2);
    return c.join(",");
  });
  return [...header, ...body].join("\n");
}

let model: ModelState;
const hourly = makeHourly();
const epw = makeEpw(hourly);

beforeAll(async () => {
  const setup = defineScript({
    kind: "layout",
    reads: { all: true },
    parameters: {},
    run(ctx) {
      const level = building.level(ctx, { id: "L1", name: "Level 1", elevation: mm(0) });
      const walls = building.walls(ctx, {
        level,
        points: [at(0, 0), at(10000, 0), at(10000, 5000), at(0, 5000)],
        closed: true,
        thickness: mm(200),
        height: mm(3000),
      });
      building.wall(ctx, { level, from: at(6000, 0), to: at(6000, 5000), thickness: mm(150), height: mm(3000) });
      building.window(ctx, { wall: walls.element(1), along: mm(3000), width: mm(3000), height: mm(1600), sill: mm(800), mark: "W1" });
      building.roof(ctx, { level, points: [at(0, 0), at(10000, 0), at(10000, 5000), at(0, 5000)], form: "flat", baseOffset: mm(3000) });
      building.spaceInWalls(ctx, { id: "office", level, inside: at(3000, 2500), number: "101", name: "Office" });
      building.spaceInWalls(ctx, { id: "closet", level, inside: at(8000, 2500), number: "102", name: "Closet" });
      building.setSiteLocation(ctx, { location: { latitudeDeg: 37.54, longitudeDeg: -77.44, timeZoneOffsetHours: -5 } });
    },
  });
  const out = await run(setup, EMPTY);
  if (out.kind !== "edits") throw new Error(JSON.stringify(out));
  model = apply(EMPTY, out.batches);
}, 120_000);

describe("electrical.annualDaylightStudy kit helper (#2292)", () => {
  it("runs end-to-end with hourly input and returns read-only sDA/ASE results", async () => {
    const script = defineScript({
      kind: "layout",
      reads: { all: true },
      parameters: {},
      run(ctx) {
        const res = electrical.annualDaylightStudy(ctx, {
          level: "Level 1",
          hourly,
          source: "Test sky profile",
          location: "Richmond, VA",
          gridSpacing: units.ft(2),
          workplaneHeight: units.in(30),
          occupiedHours: { start: 8, end: 18 },
          thresholds: { targetLux: 300, targetFraction: 0.5, aseLux: 1000, aseHours: 250 },
        });
        ctx.report("annual", res as never);
      },
    });
    const out = await run(script, model);
    expect(out.kind).toBe("edits");
    if (out.kind !== "edits") return;
    expect(out.batches).toHaveLength(0);
    const res = out.report?.[0]?.value as AnnualDaylightStudyResult;
    expect(res.rooms).toHaveLength(1);
    expect(res.rooms[0]!.roomId).toBe("office");
    expect(res.rooms[0]!.sdaPct).toBeGreaterThan(0);
    expect(res.rooms[0]!.asePct).toBeGreaterThan(0);
    expect(res.unstudied).toHaveLength(1);
    expect(res.unstudied[0]!.roomId).toBe("closet");
    expect(res.unstudied[0]!.reasons[0]!.code).toBe("no_glazing");
  });

  it("runs end-to-end with EPW input", async () => {
    const script = defineScript({
      kind: "layout",
      reads: { all: true },
      parameters: {},
      run(ctx) {
        const res = electrical.annualDaylightStudy(ctx, { epw });
        ctx.report("epw", res as never);
      },
    });
    const out = await run(script, model);
    expect(out.kind).toBe("edits");
    if (out.kind !== "edits") return;
    expect(out.batches).toHaveLength(0);
    const res = out.report?.[0]?.value as AnnualDaylightStudyResult;
    expect(res.weatherSummary.format).toBe("epw");
    expect(res.weatherSummary.source).toBe("TMY3");
    expect(res.rooms[0]!.sdaPct).toBeGreaterThan(0);
  });

  it("rejects unknown top-level and nested options before reading the model", () => {
    const dummyCtx = { edit: () => undefined, id: () => "x", report: () => undefined } as unknown as ScriptContext;
    expect(() => electrical.annualDaylightStudy(dummyCtx, { hourly, unknownTop: 1 } as never)).toThrow(/unknownTop/);
    expect(() =>
      electrical.annualDaylightStudy(dummyCtx, { hourly, site: { latitudeDeg: 37, longitudeDeg: -77, badSiteKey: 1 } } as never),
    ).toThrow(/badSiteKey/);
    expect(() =>
      electrical.annualDaylightStudy(dummyCtx, { hourly, occupiedHours: { start: 8, end: 18, extra: 1 } } as never),
    ).toThrow(/extra/);
    expect(() =>
      electrical.annualDaylightStudy(dummyCtx, { hourly, thresholds: { targetLux: 300, badThreshold: 1 } } as never),
    ).toThrow(/badThreshold/);
    expect(() =>
      electrical.annualDaylightStudy(dummyCtx, {
        hourly: [{ month: 1, day: 1, hour: 12, dniWm2: 500, dhiWm2: 100, typo: 1 }] as never,
      }),
    ).toThrow(/typo/);
    expect(() =>
      electrical.annualDaylightStudy(dummyCtx, { hourly, gridSpacing: units.of("area", 4, "ft2") }),
    ).toThrow(/length Measure/i);
  });

  it("refuses partial-slice reads and requires reads: { all: true }", async () => {
    const partial = defineScript({
      kind: "layout",
      reads: { kinds: ["space"] },
      parameters: {},
      run(ctx) {
        electrical.annualDaylightStudy(ctx, { hourly });
      },
    });
    await expect(run(partial, model)).rejects.toThrow(/reads:\s*\{\s*all:\s*true\s*\}/i);
  });
});
