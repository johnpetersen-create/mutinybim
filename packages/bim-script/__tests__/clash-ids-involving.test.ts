/**
 * @jest-environment node
 *
 * `checks.clashes` / `checks.clashReport` with `ids`: a live coordination run named one panel
 * and the duct over it and read back hundreds of findings. Near the ids is not the same as
 * naming them: `involving: true` keeps only the findings that name an id, and the report says
 * which filter ran and which ids the model doesn't have.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, asRevision, withUpgradePolicy, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { serverProtocol } from "@permitzip/bim-sync";
import { building, checks, defineScript, routes, runScript, sliceModel, units, type ClashReport, type ScriptContext, type ScriptOutput } from "../src";

installFirstPartyAddOns();

const { ft, in: inch } = units;

function empty(): ModelState {
  const level = { id: "L1", version: 1, authoredRev: {}, kind: "level", name: "Level 1", elevationMm: 0 } as unknown as BimElement;
  return { modelId: "clash-ids-involving", revision: asRevision(1), elements: { L1: level }, connections: [], settings: DEFAULT_SETTINGS };
}

async function run(body: (ctx: ScriptContext) => void): Promise<ScriptOutput> {
  const script = defineScript({ kind: "layout", parameters: {}, reads: { all: true }, run: body });
  const slice = sliceModel(empty(), script.manifest.reads, [], serverProtocol().features);
  return withUpgradePolicy(() => true, () => runScript(script, { slice, values: {}, scriptHash: "sha256:clash-ids-involving" }));
}

const report = <T>(output: ScriptOutput, label: string): T => {
  const row = output.report?.find((r) => r.label === label);
  if (!row) throw new Error(`Missing report row '${label}': ${JSON.stringify(output.report ?? output)}`);
  return row.value as T;
};

/**
 * At each of three spots 30 m apart: a duct (`duct-<i>`) crossed by a pipe (`pipe-<i>`), and a
 * second pipe (`other-<i>`) crossing the first pipe 1.5 m away, near the duct but not touching it.
 */
function draw(ctx: ScriptContext): Record<string, string> {
  const segments: Record<string, string> = {};
  building.level(ctx, { id: "L1", name: "Level 1", elevation: ft(0) });
  const sa = { id: "sa", kind: "supply_air" as const, name: "Supply air" };
  for (const [i, x] of [0, 100, 200].entries()) {
    segments[`duct-${i}`] = routes.along(ctx, {
      id: `duct-${i}`, level: "L1", domain: "duct", size: routes.rect(inch(12), inch(8)), system: sa, height: ft(9),
      points: [{ x: ft(x - 10), y: ft(0) }, { x: ft(x + 10), y: ft(0) }],
    }).segment(1);
    routes.along(ctx, {
      id: `pipe-${i}`, level: "L1", domain: "pipe", size: routes.pipe(inch(2), "copper"), height: ft(9),
      system: { id: `dcw-${i}`, kind: "domestic_cold_water", name: `DCW ${i}` },
      points: [{ x: ft(x), y: ft(-8) }, { x: ft(x), y: ft(8) }],
    });
    routes.along(ctx, {
      id: `other-${i}`, level: "L1", domain: "pipe", size: routes.pipe(inch(2), "copper"), height: ft(9),
      system: { id: `hw-${i}`, kind: "domestic_hot_water", name: `DHW ${i}` },
      points: [{ x: ft(x - 3), y: ft(5) }, { x: ft(x + 3), y: ft(5) }],
    });
  }
  return segments;
}

const TYPES = ["dedicated_space", "clearance", "hard"] as const;
const elementsOf = (r: ClashReport) => (r.findings ?? []).map((f) => ("elements" in f ? f.elements : f.elementIds));

describe("checks with ids: near them, or involving them", () => {
  it("the model has three findings at every spot", async () => {
    const out = await run((ctx) => {
      draw(ctx);
      ctx.report("all", checks.clashReport(ctx, { types: [...TYPES], detail: "compact", maxFindings: 60 }));
    });
    const all = report<ClashReport>(out, "all");
    expect(all.total).toBe(6);
    expect(all.ids).toBeUndefined();
  });

  it("near one duct: both crossings at its spot, none at the others", async () => {
    const out = await run((ctx) => {
      const seg = draw(ctx);
      ctx.report("near", checks.clashReport(ctx, { ids: [seg["duct-1"]!], types: [...TYPES], detail: "full", includeLinked: true, maxFindings: 60 }));
    });
    const near = report<ClashReport>(out, "near");
    expect(near.total).toBe(2);
    expect(elementsOf(near).flat().every((id) => /-1/.test(id))).toBe(true);
    expect(near.ids).toEqual({ match: "near", given: 1 });
  });

  it("involving one duct: only the finding that names it", async () => {
    const out = await run((ctx) => {
      const duct = draw(ctx)["duct-1"]!;
      ctx.report("duct", duct);
      ctx.report("involving", checks.clashReport(ctx, { ids: [duct], involving: true, types: [...TYPES], detail: "compact", maxFindings: 60 }));
      ctx.report("clashes", checks.clashes(ctx, { ids: [duct], involving: true, types: [...TYPES] }).map((f) => f.elementIds));
    });
    const duct = report<string>(out, "duct");
    const involving = report<ClashReport>(out, "involving");
    expect(involving.total).toBe(1);
    expect(elementsOf(involving)[0]).toContain(duct);
    expect(involving.ids).toEqual({ match: "involving", given: 1 });
    expect(report<string[][]>(out, "clashes")).toEqual(elementsOf(involving));
  });

  it("counts unique ids and reports unknown names even if they exist on Object.prototype", async () => {
    const out = await run((ctx) => {
      const duct = draw(ctx)["duct-1"]!;
      ctx.report("summary", checks.clashReport(ctx, { ids: [duct, duct, "toString"], involving: true, types: [...TYPES], detail: "summary" }));
    });
    expect(report<ClashReport>(out, "summary")).toMatchObject({
      total: 1, shown: 0, ids: { match: "involving", given: 2, notFound: ["toString"] },
    });
  });

  it("an id the model doesn't have narrows nothing and is named", async () => {
    const out = await run((ctx) => {
      const seg = draw(ctx);
      ctx.report("unknown", checks.clashReport(ctx, { ids: [seg["duct-1"]!, "2O2Fr$t4X7Zf8NOew3FLOH"], types: [...TYPES], detail: "compact" }));
    });
    const r = report<ClashReport>(out, "unknown");
    expect(r.total).toBe(2);
    expect(r.ids).toEqual({ match: "near", given: 2, notFound: ["2O2Fr$t4X7Zf8NOew3FLOH"] });
  });
});

describe("checks.clashReport findings: how many and under which key", () => {
  /** 120 pipes crossing one duct: 120 hard clashes. */
  function many(ctx: ScriptContext): void {
    building.level(ctx, { id: "L1", name: "Level 1", elevation: ft(0) });
    routes.along(ctx, {
      id: "long-duct", level: "L1", domain: "duct", size: routes.rect(inch(12), inch(8)), system: { id: "sa", kind: "supply_air", name: "Supply air" }, height: ft(9),
      points: [{ x: ft(0), y: ft(0) }, { x: ft(250), y: ft(0) }],
    });
    for (let i = 0; i < 120; i += 1) {
      routes.along(ctx, {
        id: `cross-${i}`, level: "L1", domain: "pipe", size: routes.pipe(inch(1), "copper"), height: ft(9),
        system: { id: `cw-${i}`, kind: "domestic_cold_water", name: `CW ${i}` },
        points: [{ x: ft(1 + i * 2), y: ft(-2) }, { x: ft(1 + i * 2), y: ft(2) }],
      });
    }
  }

  it("maxFindings above 100 is honoured, and every finding names its elements as elementIds", async () => {
    // ctx.report keeps 16 KB, so the script checks the findings itself and reports what it saw.
    const out = await run((ctx) => {
      many(ctx);
      const shape = (r: ClashReport) => ({
        total: r.total, shown: r.shown, warning: r.warning ?? null,
        allNamed: (r.findings ?? []).every((f) => "elementIds" in f && f.elementIds.length === 2),
        sameAsElements: (r.findings ?? []).every((f) => !("elements" in f) || JSON.stringify(f.elements) === JSON.stringify(f.elementIds)),
      });
      ctx.report("compact", shape(checks.clashReport(ctx, { types: ["hard"], maxFindings: 1000 })));
      ctx.report("full", shape(checks.clashReport(ctx, { types: ["hard"], detail: "full", maxFindings: 150 })));
      ctx.report("clashes", checks.clashes(ctx, { types: ["hard"], maxFindings: 1000 }).length);
    });
    expect(report(out, "compact")).toEqual({ total: 120, shown: 120, warning: null, allNamed: true, sameAsElements: true });
    expect(report(out, "full")).toEqual({ total: 120, shown: 120, warning: null, allNamed: true, sameAsElements: true });
    expect(report<number>(out, "clashes")).toBe(120);
  });

  it("a smaller maxFindings still lists fewer, and total counts them all", async () => {
    const out = await run((ctx) => {
      many(ctx);
      const r = checks.clashReport(ctx, { types: ["hard"], maxFindings: 50, detail: "summary" });
      const listed = checks.clashReport(ctx, { types: ["hard"], maxFindings: 50 });
      ctx.report("r", { total: r.total, shown: listed.shown });
    });
    expect(report(out, "r")).toEqual({ total: 120, shown: 50 });
  });
});
