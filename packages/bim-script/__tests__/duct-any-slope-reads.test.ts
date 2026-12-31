/**
 * @jest-environment node
 *
 * What reads a duct reads one at 1.2° or 20° as it reads one at a listed slope: its length, surface and schedule row,
 * its gaps, clashes and support, its insulation, its size for an airflow, its tag, and its IFC file. The same duct is
 * drawn at each slope with the same things around it, so every answer but the slope has to be the same.
 */
import { asRevision, DEFAULT_SETTINGS, executeCommand, gatedRecordFeatures, planIfcImport, withUpgradePolicy, type BimElement, type ModelState, type RunSegment } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { exportIfc, readIfcSource } from "@permitzip/bim-ifc";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { measureIn, type Measure } from "@permitzip/bim-units";
import { building, checks, cost, defineScript, documents, mechanical, parts, routes, runScript, sliceModel, units } from "../src";

beforeAll(() => installFirstPartyAddOns());

const RAD = Math.PI / 180;
const LISTED = 15;
const LENGTH = 4000;
const { mm } = units;
const EMPTY: ModelState = { modelId: "duct-reads", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const tenth = (v: number) => Math.round(v * 10) / 10;

type Shape = "rect" | "round";
/** What each tool says of the duct at `slope`, and the model it was drawn in. */
async function read(slope: number, shape: Shape) {
  const said: Record<string, unknown> = {};
  const [c, s] = [Math.cos(slope * RAD), Math.sin(slope * RAD)];
  /** A point `along` the slope, `up` square to it and `side` across it, mm. */
  const at = (along: number, up = 0, side = 0) => ({ x: mm(along * c - up * s), y: mm(side), height: mm(3000 + along * s + up * c) });
  const size = shape === "rect" ? routes.rect(mm(400), mm(250)) : routes.round(mm(250));
  const script = defineScript({
    kind: "route", reads: { all: true }, parameters: {},
    run(ctx) {
      const level = building.level(ctx, { name: "Level 1", elevation: mm(0) });
      const run = (id: string, kind: string, points: readonly ReturnType<typeof at>[], of: typeof size = size, insulated = false) => routes.along(ctx, {
        id, level, domain: "duct", size: of, system: { id: `sys-${kind}`, kind, name: kind }, height: points[0]!.height, riseStyle: "vertices", points,
        insulation: insulated ? { kind: "wrap", thicknessMm: 50 } : null,
      }).segment(1);
      const duct = run("duct", "supply_air", [at(0), at(LENGTH)], size, true);
      const beside = run("beside", "return_air", [at(0, 0, 1000), at(LENGTH, 0, 1000)]);
      const above = run("above", "exhaust_air", [at(0, 700), at(LENGTH, 700)]);
      const through = run("through", "outside_air", [at(LENGTH / 2, 0, -1500), at(LENGTH / 2, 0, -100)], routes.round(mm(100)));
      const gap = (other: string) => {
        const e = checks.clearanceEvidence(ctx, { first: duct, second: other, softClearance: mm(25) });
        return [e.status, e.gap ? tenth(measureIn(e.gap as Measure, "mm")) : null];
      };
      said.gaps = { beside: gap(beside), above: gap(above), through: gap(through) };
      said.hard = checks.clashes(ctx, { types: ["hard"] }).map((f) => [...f.elementIds].sort());
      said.sizing = mechanical.sizeDucts(ctx, { segments: [duct], cfm: 800 } as Parameters<typeof mechanical.sizeDucts>[1]).segments;

      // A bearing bar under the insulated duct, its top on the lowest point above it.
      const half = 20;
      const under = -(125 + 50);
      const low = at(1000, under);
      const bar = parts.part("Bearing bar", { type: "Test", category: "generic" }).box({ length: mm(2 * half), width: mm(600), height: mm(50) }).build();
      ctx.edit({ type: "save_part_types", label: "Bar", types: [{ typeId: "bar", definition: bar }] });
      const x = measureIn(low.x, "mm");
      ctx.edit({ type: "place_part", partId: "bar-1", typeId: "bar", levelId: level, position: { x, y: 0 }, offsetMm: measureIn(low.height, "mm") - half * Math.tan(slope * RAD) - 50 });
      const bearing = () => checks.clashes(ctx, { ids: ["bar-1"], involving: true }).map((f) => [f.rule, [...f.elementIds].sort()]);
      said.loose = bearing();
      routes.setSupport(ctx, "bar-1", duct);
      said.held = [routes.supportedRun(ctx, "bar-1"), bearing()];

      said.takeoff = cost.takeoff(ctx, { only: new Set([duct]) }).map((t) => [t.classId, t.sizeGroup, Math.round(t.value * 1e4) / 1e4]);
      const schedule = documents.schedule(ctx, { name: "Ducts", category: "duct", columns: ["mark", "size", "length"] });
      said.rows = documents.scheduleRows(ctx, schedule).rows.map((row) => row.display);
      const plan = documents.planView(ctx, { name: "Plan", level });
      const tags = documents.autoTag(ctx, { view: plan, categories: ["duct"], only: [duct] });
      said.tags = [tags.tagged, tags.skipped];
    },
  });
  const features = [...new Set([...Object.values(PROTOCOL_FEATURES), ...gatedRecordFeatures()])];
  const result = await runScript(script, { slice: sliceModel(EMPTY, { all: true }, [], features), values: {}, scriptHash: "sha256:duct-reads" });
  if (result.kind !== "edits") throw new Error("The script drew nothing");
  const model = withUpgradePolicy(() => true, () => result.batches.reduce<ModelState>((m, batch) => {
    const landed = executeCommand(m, batch);
    if (!landed.ok) throw new Error(landed.error.message);
    return landed.model;
  }, EMPTY));
  return { said, model };
}

/** The runs of `model` once written to IFC and read back, each by its two ends, tenths of a millimetre. */
function throughFile(model: ModelState): string[] {
  const out = exportIfc({ model, project: { id: "duct-reads", name: "Duct reads" }, timeStamp: "2026-12-30T00:00:00" });
  const source = readIfcSource(out.text, { sourceId: "rt", label: "Round trip", disciplines: ["mechanical"] });
  return ends(planIfcImport(source, { model: EMPTY, referenceId: "ref", sourceKey: "rt" }).records);
}
const ends = (records: readonly BimElement[]): string[] => records.filter((el): el is RunSegment => el.kind === "run_segment")
  .map((r) => [r.start, r.end].map((p) => [p.x, p.y, p.z].map(tenth).join(",")).sort().join(" > ")).sort();

describe.each(["rect", "round"] as const)("a %s duct", (shape) => {
  it("reads the same at 45°, 20° and 1.2° as at 15°", async () => {
    const listed = await read(LISTED, shape);
    // The answers say something: an insulated gap, one clash, a bearing only its support excuses, a tag.
    const wide = shape === "rect" ? 400 : 250;
    expect(listed.said).toMatchObject({
      gaps: { beside: ["measured", 1000 - wide - 50], above: ["measured", 400], through: ["measured", 0] },
      hard: [["duct-s1", "through-s1"]], loose: [["clash-soft", ["bar-1", "duct-s1"]]], held: ["duct-s1", []], tags: [1, []],
    });
    expect(ends(Object.values(listed.model.elements))).toHaveLength(4);
    for (const slope of [45, 20, 1.2]) {
      const other = await read(slope, shape);
      expect({ slope, said: other.said }).toEqual({ slope, said: listed.said });
      expect(throughFile(other.model)).toEqual(ends(Object.values(other.model.elements)));
    }
  });
});
