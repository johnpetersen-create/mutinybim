/**
 * @jest-environment node
 *
 * Idea #35: an edit to a shared type shows every instance it changes. First
 * step: heaters H1 and H2 share a type; overriding the type's load must list
 * both. `parts.typeChangeImpact` lists every placed part of the type with each
 * parameter and connector value it would read differently, before anything
 * is saved.
 */
import { DEFAULT_SETTINGS, type BimElement, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { building, defineScript, equipment, parts, runScript, searchReference, sliceModel, units, type TypeChangeImpact } from "../src";

const FEATURES = Object.values(PROTOCOL_FEATURES);
const TYPE = "demo.unit-heater";

function baseModel(): ModelState {
  const level = { id: "L1", version: 1, authoredRev: {}, kind: "level", name: "Level 1", elevationMm: 0 } as unknown as BimElement;
  // Saved work a partial read leaves out.
  const grid = { id: "G1", version: 1, authoredRev: {}, kind: "grid", name: "A", start: { x: 0, y: 0 }, end: { x: 0, y: 10000 } } as unknown as BimElement;
  return { modelId: "mike35", revision: 1 as Revision, elements: { L1: level, G1: grid }, connections: [], settings: DEFAULT_SETTINGS };
}

/** Saves the heater type, places H1, H2 (and an unrelated part), then runs `body` and reports what it returns. */
async function run(body: (ctx: Parameters<typeof parts.typeChangeImpact>[0]) => unknown, reads: Parameters<typeof sliceModel>[1] = { all: true }) {
  const script = defineScript({
    kind: "layout",
    reads,
    parameters: {},
    run(ctx) {
      const b = parts.part("Unit heater", { type: "UH-A", category: "mechanical_equipment" });
      b.box({ length: units.mm(600), width: units.mm(400), height: units.mm(450) });
      const airflow = b.param("airflow", { label: "Airflow", value: 400, unit: "cfm" });
      b.param("load_kw", { label: "Heating load", value: 5, unit: "kw" });
      b.instanceParam("panel_name", { label: "Panel name", kind: "text", default: "LP-1" });
      b.connector("front", { id: "discharge", label: "Discharge", domain: "duct", systemKind: "supply_air", shape: "rect", width: units.mm(300), height: units.mm(200), flow: airflow, role: "source" });
      ctx.edit({ type: "save_part_types", types: [{ typeId: TYPE, definition: b.build() }] });
      const other = parts.part("Cabinet", { type: "A", category: "generic" });
      other.box({ length: units.mm(500), width: units.mm(500), height: units.mm(500) });
      other.param("load_kw", { label: "Heating load", value: 5, unit: "kw" });
      ctx.edit({ type: "save_part_types", types: [{ typeId: "demo.cabinet", definition: other.build() }] });
      const level = building.level(ctx, { name: "Level 2", elevation: units.mm(3000) });
      equipment.place(ctx, { level, type: TYPE, mark: "H2", at: { x: units.m(8), y: units.m(2) }, values: { panel_name: "LP-2" } });
      equipment.place(ctx, { level, type: TYPE, mark: "H1", at: { x: units.m(2), y: units.m(2) } });
      equipment.place(ctx, { level, type: "demo.cabinet", mark: "C1", at: { x: units.m(5), y: units.m(5) } });
      ctx.report("out", body(ctx));
    },
  });
  const out = await runScript(script, { slice: sliceModel(baseModel(), reads, [], FEATURES), values: {}, scriptHash: "sha256:mike35" });
  if (out.kind !== "edits") throw new Error(`unexpected ${out.kind}`);
  return out.report?.find((r) => r.label === "out")?.value;
}

describe("idea #35: parts.typeChangeImpact", () => {
  beforeAll(() => installFirstPartyAddOns());

  it("overriding the type's load lists both heaters, and nothing of another type", async () => {
    const impact = (await run((ctx) => parts.typeChangeImpact(ctx, { typeId: TYPE, values: { load_kw: 7.5 } }))) as TypeChangeImpact;
    expect(impact.instanceCount).toBe(2);
    expect(impact.changed.map((p) => p.mark)).toEqual(["H1", "H2"]);
    for (const p of impact.changed) expect(p.changes).toEqual([{ name: "load_kw", label: "Heating load", kind: "power_real", unit: "kW", before: 5, after: 7.5 }]);
    expect(impact.unchanged).toEqual([]);
  });

  it("a type value a connector reads shows on the connector too", async () => {
    const impact = (await run((ctx) => parts.typeChangeImpact(ctx, { typeId: TYPE, values: { airflow: 600 } }))) as TypeChangeImpact;
    const h1 = impact.changed.find((p) => p.mark === "H1");
    expect(h1?.changes).toEqual([
      { name: "airflow", label: "Airflow", kind: "flow_air", unit: "cfm", before: 400, after: 600 },
      { name: "connector:discharge.flow", label: "Discharge flow", kind: "flow_air", unit: "cfm", before: 400, after: 600 },
    ]);
  });

  it("a value the type already has changes nothing, and the parts are listed as unchanged", async () => {
    const impact = (await run((ctx) => parts.typeChangeImpact(ctx, { typeId: TYPE, values: { load_kw: 5 } }))) as TypeChangeImpact;
    expect(impact.changed).toEqual([]);
    expect(impact.unchanged.map((p) => p.mark)).toEqual(["H1", "H2"]);
  });

  it("stages nothing", async () => {
    const saved = await run((ctx) => {
      parts.typeChangeImpact(ctx, { typeId: TYPE, values: { load_kw: 9 } });
      return parts.typeChangeImpact(ctx, { typeId: TYPE, values: { load_kw: 7 } }).changed[0]?.changes[0]?.before;
    });
    expect(saved).toBe(5);
  });

  it.each([
    [{ panel_name: "LP-9" }, /panel_name is set on each part, not on the type/],
    [{ watts: 1 }, /watts isn't a parameter of UH-A/],
    [{ load_kw: "lots" }, /Heating load/],
  ])("refuses %j in words", async (values, why) => {
    await expect(run((ctx) => parts.typeChangeImpact(ctx, { typeId: TYPE, values }))).rejects.toThrow(why);
  });

  it("refuses a read that holds only some parts, rather than understate the reach", async () => {
    await expect(run((ctx) => parts.typeChangeImpact(ctx, { typeId: TYPE, values: { load_kw: 7.5 } }), { levels: true })).rejects.toThrow(/reads only some parts\. Add "part" to reads\.kinds/);
    const impact = (await run((ctx) => parts.typeChangeImpact(ctx, { typeId: TYPE, values: { load_kw: 7.5 } }), { levels: true, kinds: ["part", "part_type"] })) as TypeChangeImpact;
    expect(impact.instanceCount).toBe(2);
  });

  it("the reference finds it for the question people ask", () => {
    for (const q of ["which instances does a type change affect", "edit shared type every instance"]) {
      expect(searchReference(q).map((h) => h.name)).toContain("parts.typeChangeImpact");
    }
  });
});
