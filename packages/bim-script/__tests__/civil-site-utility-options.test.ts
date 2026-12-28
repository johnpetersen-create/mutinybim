// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, withUpgradePolicy, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { building, civil, defineScript, routes, runScript, sliceModel, units, type ScriptContext } from "@permitzip/bim-script";
import { serverProtocol } from "@permitzip/bim-sync";
import { kitTypes } from "../src/reference";

installFirstPartyAddOns();
const empty: ModelState = { modelId: "civil-site-utility-options", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const ft = units.ft;

type Helper = "siteUtilities" | "siteDiagnostics";
type Options = Readonly<Record<string, unknown>>;
type Pipe = { readonly id: string; readonly kind: string; readonly down: number; readonly from: readonly [number, number]; readonly to: readonly [number, number]; readonly startInvertFt?: number; readonly endInvertFt?: number; readonly ownCoverFt?: number; readonly systemCoverFt?: number };

/** 8 in. pipes, their centre `down` feet below flat ground. Each has its default cover with little to spare. */
const PIPES: readonly Pipe[] = [
  { id: "water", kind: "civil.water", down: 4.5, from: [0, 0], to: [100, 0] },
  // 11.3 ft clear beside the water main.
  { id: "sewer", kind: "civil.sanitary", down: 3.6, from: [0, 12], to: [100, 12] },
  // 22 in. clear under the water main.
  { id: "deep-sewer", kind: "civil.sanitary", down: 7, from: [50, -20], to: [50, 5] },
  { id: "storm", kind: "civil.storm", down: 2.6, from: [0, 200], to: [100, 200] },
  // 11.3 ft clear beside the storm drain.
  { id: "gas", kind: "civil.gas_site", down: 2.6, from: [0, 212], to: [100, 212] },
  // 21 in. clear under a second gas main.
  { id: "far-gas", kind: "civil.gas_site", down: 2.6, from: [0, 300], to: [100, 300] },
  { id: "deep-storm", kind: "civil.storm", down: 5, from: [50, 290], to: [50, 310] },
];

function layOut(ctx: ScriptContext, pipes: readonly Pipe[], levelFt: number): void {
  const level = building.level(ctx, { name: "Site", elevation: ft(levelFt) });
  for (const [id, height] of [["grade", 0], ["fill", 10]] as const) {
    civil.buildGradingSurface(ctx, {
      id, name: id, role: "proposed", level,
      spotPoints: [[-50, -50], [150, -50], [150, 400], [-50, 400]].map(([x = 0, y = 0]) => ({ x: ft(x), y: ft(y), elevation: ft(height) })),
    });
  }
  for (const pipe of pipes) {
    const run = routes.along(ctx, {
      id: pipe.id, level, domain: "pipe", size: routes.pipe(units.in(8), "pvc"), system: { id: `sys-${pipe.id}`, kind: pipe.kind, name: pipe.id },
      height: ft(-pipe.down), points: [pipe.from, pipe.to].map(([x, y]) => ({ x: ft(x), y: ft(y) })),
    });
    for (const [end, invert] of [["start", pipe.startInvertFt], ["end", pipe.endInvertFt]] as const) {
      if (invert !== undefined) ctx.edit({ type: "set_element_values", elementIds: [run.segment(1)], values: { [`gravity.${end}_invert_mm`]: invert * 304.8 } });
    }
    if (pipe.ownCoverFt !== undefined) ctx.edit({ type: "set_element_values", elementIds: [run.segment(1)], values: { "civil.min_cover": pipe.ownCoverFt * 304.8 } });
    if (pipe.systemCoverFt !== undefined) ctx.edit({ type: "set_element_values", elementIds: [`sys-${pipe.id}`], values: { "civil.min_cover": pipe.systemCoverFt * 304.8 } });
  }
}

async function run<T = Record<string, unknown>>(helper: Helper, options: Options, pipes = PIPES, levelFt = 0): Promise<T> {
  const read: (ctx: ScriptContext, options: never) => unknown = civil[helper];
  let answer: unknown;
  const script = defineScript({
    kind: "layout", reads: { all: true }, parameters: {},
    run(ctx) {
      layOut(ctx, pipes, levelFt);
      answer = Reflect.apply(read, civil, [ctx, options]);
    },
  });
  const slice = sliceModel(empty, script.manifest.reads, [], serverProtocol().features);
  await withUpgradePolicy(() => true, () => runScript(script, { slice, values: {}, scriptHash: "sha256:civil-site-utility-options" }));
  return answer as T;
}

/** The fields the reference tells a script author this type takes. */
function taught(type: string): string[] {
  const declaration = kitTypes().topic(type, Infinity)?.declaration ?? "";
  return [...declaration.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/readonly (\w+)\??:/g)].map((m) => m[1] ?? "").sort();
}

type Row = Readonly<Record<string, unknown>>;
type Utilities = { readonly pipes: readonly Row[]; readonly crossings: readonly Row[]; readonly cover_issues: readonly Row[]; readonly surfaceId: string };
type Diagnostics = { readonly cover_checks: readonly Row[]; readonly crossings: readonly Row[]; readonly crossing_violations: readonly Row[] };
const shortOf = (rows: readonly Row[]) => rows.map((row) => [row.serviceKind, row.required_cover_ft]);

describe("civil.siteUtilities", () => {
  it.each(["waterCover", "minHorizontalSep", "minVerticalSep"])("rejects an ambiguous unit on %s instead of treating millimeters as meters", async (option) => {
    const mislabeled = { kind: "length", value: 900, unit: "mm" };
    await expect(run("siteUtilities", { [option]: mislabeled })).rejects.toThrow(new RegExp(option + ".*units.mm"));
  });

  it("uses the converted 900 mm cover rather than treating it as 900 meters", async () => {
    const read = await run<Utilities>("siteUtilities", { waterCover: units.mm(900) });
    expect(read.cover_issues).toEqual([]);
  });

  it("finds nothing wrong at the default limits", async () => {
    const read = await run<Utilities>("siteUtilities", {});
    expect(read.pipes.map((p) => p.meets_min_cover)).toEqual(PIPES.map(() => true));
    expect(read.cover_issues).toEqual([]);
    expect(read.crossings.filter((c) => c.compliant === false)).toEqual([]);
  });

  it.each<[string, unknown, string, number, number]>([
    ["waterCover", units.mm(1524), "civil.water", 5, 1],
    ["waterCover", ft(5), "civil.water", 5, 1],
    ["sewerCover", ft(4), "civil.sanitary", 4, 1],
    ["stormCover", ft(3), "civil.storm", 3, 1],
    ["dryCover", 3, "civil.gas_site", 3, 2],
  ])("%s decides which pipes are too shallow", async (option, value, kind, required, count) => {
    expect(shortOf((await run<Utilities>("siteUtilities", { [option]: value })).cover_issues)).toEqual(Array.from({ length: count }, () => [kind, required]));
  });

  it.each<[string, unknown, string]>([["minHorizontalSep", ft(15), "parallel"], ["minVerticalSep", units.in(24), "crossing"]])("%s decides which pipes are too close", async (option, value, kind) => {
    const close = (await run<Utilities>("siteUtilities", { [option]: value })).crossings.filter((c) => c.compliant === false);
    expect(close.map((c) => c.kind)).toEqual([kind]);
  });

  it("surfaceId measures cover to that surface", async () => {
    const [grade, fill] = [await run<Utilities>("siteUtilities", { surfaceId: "grade" }), await run<Utilities>("siteUtilities", { surfaceId: "fill" })];
    expect([grade.surfaceId, grade.pipes[0]?.min_cover_ft]).toEqual(["grade", 4.17]);
    expect([fill.surfaceId, fill.pipes[0]?.min_cover_ft]).toEqual(["fill", 14.17]);
  });

  it("teaches the options tested here and refuses the names it used to teach", async () => {
    expect(taught("CivilSiteUtilitiesSpec")).toEqual(["dryCover", "minHorizontalSep", "minVerticalSep", "sewerCover", "stormCover", "surfaceId", "waterCover"]);
    for (const option of ["includeStorm", "minCoverFt", "minHorizontalSepFt", "minVerticalSepIn"]) {
      await expect(run("siteUtilities", { [option]: 5 })).rejects.toThrow(`Unknown civil.siteUtilities option "${option}"`);
    }
  });
});

describe("civil.siteDiagnostics", () => {
  const cover = async (options: Options, pipes?: readonly Pipe[]) => (await run<Diagnostics>("siteDiagnostics", options, pipes)).cover_checks;

  it("minCoverFt decides which storm pipes are too shallow", async () => {
    expect((await cover({ minCoverFt: 2 })).map((c) => c.meets_min_cover)).toEqual([true, true]);
    // 2.27 ft is short of the 2.5 ft it checks by default.
    expect((await cover({})).map((c) => [c.required_cover_ft, c.meets_min_cover])).toEqual([[2.5, false], [2.5, true]]);
    expect((await cover({ minCoverFt: 3 })).map((c) => [c.required_cover_ft, c.meets_min_cover])).toEqual([[3, false], [3, true]]);
  });

  it.each<[string, number, string]>([["minVerticalClearanceIn", 24, "vertical_clearance"], ["minHorizontalClearanceFt", 15, "horizontal_clearance"]])("%s decides which pipes are too close", async (option, value, kind) => {
    expect((await run<Diagnostics>("siteDiagnostics", {})).crossing_violations).toEqual([]);
    expect((await run<Diagnostics>("siteDiagnostics", { [option]: value })).crossing_violations.map((v) => v.kind)).toEqual([kind]);
  });

  it("surfaceId measures cover to that surface", async () => {
    expect((await cover({ surfaceId: "grade" }))[0]?.min_cover_ft).toBe(2.27);
    expect((await cover({ surfaceId: "fill" }))[0]?.min_cover_ft).toBe(12.27);
  });

  it("teaches the options tested here", () => {
    expect(taught("CivilSiteDiagnosticsSpec")).toEqual(["minCoverFt", "minHorizontalClearanceFt", "minVerticalClearanceIn", "surfaceId"]);
    expect(kitTypes().topic("CivilSiteDiagnosticsSpec", Infinity)?.declaration).toContain("Default 2.5 ft.");
  });

  it("puts a storm pipe's own and system minimum cover first, as civil.siteUtilities does", async () => {
    const storm: Pipe = { id: "storm", kind: "civil.storm", down: 2.6, from: [0, 0], to: [100, 0] };
    // The pipe has 2.27 ft. Its own minimum comes first, then its system's, then the limit given. One below zero is no minimum.
    const cases = [[{}, undefined], [{ ownCoverFt: 1 }, 1], [{ ownCoverFt: 3 }, 3], [{ systemCoverFt: 3 }, 3], [{ ownCoverFt: 1, systemCoverFt: 3 }, 1], [{ ownCoverFt: -1, systemCoverFt: 3 }, 3]] as const;
    for (const [minimums, own] of cases) {
      const pipe = { ...storm, ...minimums };
      for (const limit of [undefined, 2.5]) {
        const [diagnostics] = await cover(limit === undefined ? {} : { minCoverFt: limit }, [pipe]);
        const [utilities] = (await run<Utilities>("siteUtilities", limit === undefined ? {} : { stormCover: limit }, [pipe])).pipes;
        const required = own ?? limit ?? 2.5;
        expect([diagnostics?.required_cover_ft, diagnostics?.meets_min_cover]).toEqual([required, required < 2.27]);
        expect(utilities?.meets_min_cover).toBe((own ?? limit ?? 2) < 2.27);
      }
    }
  });
});

/** Flat ground at 0 ft. Drawn 2.6 ft below its level, the 8 in. storm pipe has 2.27 ft of cover. An invert of -1.5 ft leaves 0.83 ft. */
it.each<[string, number, Partial<Pipe>, number, number, number]>([
  ["no inverts", 0, {}, 2.27, 2.93, 32.8],
  ["a start invert", 0, { startInvertFt: -1.5 }, 0.83, 2.93, 41.4],
  ["an end invert", 0, { endInvertFt: -1.5 }, 0.83, 2.93, 41.4],
  ["both inverts", 0, { startInvertFt: -1.5, endInvertFt: -1.5 }, 0.83, 1.5, 50],
  ["no inverts", 1, {}, 1.27, 1.93, 32.8],
  ["a start invert", 1, { startInvertFt: -1.5 }, 0.83, 1.93, 35.4],
  ["an end invert", 1, { endInvertFt: -1.5 }, 0.83, 1.93, 35.4],
  ["both inverts", 1, { startInvertFt: -1.5, endInvertFt: -1.5 }, 0.83, 1.5, 38],
])("both reads measure cover and crossings alike with %s and the level at %d ft", async (_, levelFt, inverts, least, trench, clearIn) => {
  const pipes: Pipe[] = [{ id: "storm", kind: "civil.storm", down: 2.6, from: [0, 0], to: [100, 0], ...inverts }, { id: "water", kind: "civil.water", down: 6, from: [50, -20], to: [50, 20] }];
  const diagnostics = await run<Diagnostics>("siteDiagnostics", { minCoverFt: 2 }, pipes, levelFt);
  const utilities = await run<Utilities>("siteUtilities", {}, pipes, levelFt);
  const cover = (row: Row | undefined) => [row?.min_cover_ft, row?.max_trench_ft, row?.meets_min_cover];
  expect(cover(diagnostics.cover_checks[0])).toEqual([least, trench, least >= 2]);
  expect(cover(utilities.pipes.find((row) => row.serviceKind === "civil.storm"))).toEqual([least, trench, least >= 2]);
  expect([diagnostics.crossings[0]?.vertical_clearance_in, utilities.crossings[0]?.vertical_clearance_in].map((n) => Math.round(Number(n) * 10) / 10)).toEqual([clearIn, clearIn]);
});

it("civil.groundcover's advice on a mislabeled depth works when followed", async () => {
  const plant = (depth: unknown) => {
    const script = defineScript({
      kind: "layout", reads: { all: true }, parameters: {},
      run(ctx) {
        const level = building.level(ctx, { name: "Site", elevation: ft(0) });
        const points = [[0, 0], [10, 0], [10, 10]].map(([x = 0, y = 0]) => ({ x: ft(x), y: ft(y) }));
        Reflect.apply(civil.groundcover, civil, [ctx, { level, points, depth }]);
      },
    });
    const slice = sliceModel(empty, script.manifest.reads, [], serverProtocol().features);
    return withUpgradePolicy(() => true, () => runScript(script, { slice, values: {}, scriptHash: "sha256:civil-groundcover" }));
  };
  await expect(plant({ kind: "length", value: 150, unit: "mm" })).rejects.toThrow(/extra unit field\. Use units\.mm\(…\) for millimeters\.$/);
  await expect(plant(units.mm(150))).resolves.toBeDefined();
});

it.each<Helper>(["siteUtilities", "siteDiagnostics"])("civil.%s says when the surface isn't there, and ignores an option set to undefined", async (helper) => {
  await expect(run(helper, { surfaceId: "gone" })).rejects.toThrow("no finished grading surface gone");
  await expect(run(helper, { typo: undefined })).resolves.toBeDefined();
});

/** Read as zero, any of these would turn the check off without a word. */
it.each<[Helper, string]>([
  ...["waterCover", "sewerCover", "stormCover", "dryCover", "minHorizontalSep", "minVerticalSep"].map((option): [Helper, string] => ["siteUtilities", option]),
  ...["minCoverFt", "minVerticalClearanceIn", "minHorizontalClearanceFt"].map((option): [Helper, string] => ["siteDiagnostics", option]),
])("civil.%s refuses a damaged %s by name", async (helper, option) => {
  for (const value of [null, -1, NaN, "5", { kind: "length", value: null }, { kind: "length", value: -1 }]) await expect(run(helper, { [option]: value })).rejects.toThrow(option);
});

/** Turned into mm, the largest number overflows, and every pipe used to pass. It's tried on covers only: as a separation, it kept the search for close pipes from finishing. */
it.each<[Helper, readonly string[], readonly string[], string]>([
  ["siteUtilities", ["waterCover", "sewerCover", "stormCover", "dryCover"], ["minHorizontalSep"], "minVerticalSep"],
  ["siteDiagnostics", ["minCoverFt"], ["minHorizontalClearanceFt"], "minVerticalClearanceIn"],
])("civil.%s refuses a limit over 1,000,000 mm, naming the option and the most it takes", async (helper, covers, distances, height) => {
  const tooMuch = (option: string, unit: string) => new RegExp(`${option}(:| is) over the limit of 1,000,000 mm\\. Try ${unit} or less\\.`);
  for (const option of covers) await expect(run(helper, { [option]: Number.MAX_VALUE })).rejects.toThrow(tooMuch(option, "3,280.8 ft"));
  for (const option of [...covers, ...distances]) {
    await expect(run(helper, { [option]: 3281 })).rejects.toThrow(tooMuch(option, "3,280.8 ft"));
    for (const taken of [3280.8, 3280.83]) await expect(run(helper, { [option]: taken })).resolves.toBeDefined();
  }
  await expect(run(helper, { [height]: 39_371 })).rejects.toThrow(tooMuch(height, "39,370 in"));
  await expect(run(helper, { [height]: 39_370 })).resolves.toBeDefined();
  await expect(run(helper, { [height]: Infinity })).rejects.toThrow(height);
});

it("civil.siteUtilities names the option and the most it takes when a length overflows on its way to feet or inches", async () => {
  for (const [option, most] of [["waterCover", "3,280.8 ft"], ["minHorizontalSep", "3,280.8 ft"], ["minVerticalSep", "39,370 in"]] as const) {
    await expect(run("siteUtilities", { [option]: units.m(Number.MAX_VALUE) })).rejects.toThrow(`${option} is over the limit of 1,000,000 mm. Try ${most} or less.`);
  }
});
