/**
 * @jest-environment node
 *
 * Wood engineering checks kept in the model: what the model fills in, what goes stale, and the reactions a truss
 * analysis hands on. Runs the example, then changes the model under it.
 */
import { installFirstPartyAddOns } from "../src";
import { DEFAULT_SETTINGS, ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, executeCommand, GEOMETRY_SOLID_PROGRAM_2_FEATURE, KINDS_ADDON_OWNED_FEATURE, PARTS_PACK_VALUES_FEATURE, withUpgradePolicy, type BimElement, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { building, units, defineScript, runScript, sliceModel, structural, type ScriptContext } from "@permitzip/bim-script";
import example from "../../bim-script/examples/wood-engineering-checks";
import { trussBearingCases, trussResultOf, WOOD_ENGINEERING_SHEET_ID, woodEngineeringOf, woodEngineeringRecords, woodEngineeringSheet, type WoodEngineeringRead } from "@permitzip/bim-pack-structural";

installFirstPartyAddOns();
const FEATURES = [ELEMENTS_CREATE_FEATURE, ELEMENTS_CORE_FEATURE, GEOMETRY_SOLID_PROGRAM_2_FEATURE, PARTS_PACK_VALUES_FEATURE, KINDS_ADDON_OWNED_FEATURE, "kinds:addon_shapes", "parts:unit_codes", "parts:long_text_values", "graph:determinations"];
const apply = (model: ModelState, cmds: readonly Command[]): ModelState => withUpgradePolicy(() => true, () => cmds.reduce((cur, cmd) => {
  const res = executeCommand(cur, cmd);
  if (!res.ok) throw new Error(`${cmd.type}: ${res.error.message}`);
  return { ...res.model, revision: (cur.revision + 1) as Revision };
}, model));
async function runOn(model: ModelState, script: ReturnType<typeof defineScript>): Promise<ModelState> {
  const out = await withUpgradePolicy(() => true, () => runScript(script, { slice: sliceModel(model, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:wood-eng" }));
  if (out.kind !== "edits") throw new Error(JSON.stringify(out).slice(0, 700));
  return apply(model, out.batches);
}
const run = (m: ModelState, body: (ctx: ScriptContext) => void) => runOn(m, defineScript({ kind: "layout", parameters: {}, reads: { all: true }, run: body }));

let model: ModelState;
beforeAll(async () => { model = await runOn({ modelId: "wood-eng", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS }, example); }, 90_000);
const reads = (m: ModelState): Record<string, WoodEngineeringRead> => Object.fromEntries(woodEngineeringRecords(m.elements).map((el) => { const r = woodEngineeringOf(m.elements, el)!; return [r.record!.kind, r]; }));
const without = (m: ModelState, id: string): ModelState => { const { [id]: _gone, ...elements } = m.elements; return { ...m, elements }; };

it("checks the saved fabrication layout and reports missing external evidence", () => {
  const r = reads(model).truss_fabrication!;
  expect(r.input).not.toHaveProperty("mark");
  expect(r.output?.detail).toMatchObject({ cuts: expect.any(Array), plates: expect.any(Array) });
  const problems = r.output?.issues.map((i) => i.message).join(" ");
  expect(problems).toMatch(/external joint/i);
  expect(problems).not.toMatch(/overlap|no cut layout/i);
});

describe("a member at the holes services make", () => {
  it("reads the member, its two pipes and the NDS edition from the model", () => {
    const { input } = reads(model).cut_section!;
    expect(input).toMatchObject({ nominal: "2x10", plies: 1, nds: { edition: "2018" } });
    const cuts = input.cuts as { kind: string; at_in: number; height_in: number; from_bottom_in: number; prescriptive: string }[];
    expect(cuts.map((c) => c.kind)).toEqual(["hole", "hole"]);
    // The 2 in drain leaves the joist's middle level at x = 3 ft and falls 1/4 in. a foot: 1/4 in. lower at this joist.
    const first = [...cuts].sort((a, b) => a.at_in - b.at_in)[0]!;
    expect(first.from_bottom_in).toBeCloseTo((9.25 - first.height_in) / 2 - 0.25, 2);
    expect(first.prescriptive).toBe("within");
  });
  it("is out of date once a pipe joins or leaves, and back when it is saved again", async () => {
    const now = reads(model).cut_section!;
    expect(now.stale).toBe(true);
    expect(now.findings.map((f) => f.code)).toContain("stale");
    const pipes = Object.values(model.elements).filter((e) => e.kind === "run_segment");
    // The second pipe out again: what was saved stands.
    const late = [...pipes].sort((a, b) => b.start.y - a.start.y)[0]!;
    expect(reads(without(model, late.id)).cut_section!.stale).toBe(false);
    const again = await run(model, (ctx) => { const r = structural.woodEngineeringOf(ctx, now.id); structural.woodEngineering(ctx, { id: r.id, kind: "cut_section", name: r.name, member: now.record!.member!, revision: "B", input: now.stated }); });
    expect(reads(again).cut_section).toMatchObject({ stale: false, record: { revision: "B" } });
  });
  it("with nothing cutting it, or its member gone, it says so and passes nothing", () => {
    const bare = Object.values(model.elements).filter((e) => e.kind === "run_segment").reduce((m, p) => without(m, p.id), model);
    expect(reads(bare).cut_section).toMatchObject({ status: "incomplete", output: null });
    expect(reads(bare).cut_section!.findings[0]!.message).toMatch(/Nothing cuts/);
    const floor = reads(model).cut_section!.record!.member!.framing;
    expect(reads(without(model, floor)).cut_section!.findings[0]!.message).toMatch(/not a wood framing set/);
  });
  it("refuses a value the model gives", async () => {
    const r = reads(model).cut_section!;
    await expect(run(model, (ctx) => { structural.woodEngineering(ctx, { kind: "cut_section", name: "x", member: r.record!.member!, revision: "A", input: { ...r.stated, length_in: 100 } }); })).rejects.toThrow(/leave out length_in/);
  });
});

describe("a truss analysis", () => {
  it("hands its reactions on by case: half the load each side", () => {
    const r = reads(model).truss_analysis!;
    const by = trussBearingCases(trussResultOf(r)!, "Balanced snow") as Record<string, { case: string; verticalN: number }[]>;
    const LB = 4.4482216152605;
    // Dead 30 plf and snow 40 plf over 24 ft, half to each end.
    for (const joint of ["A", "C"]) expect(by[joint]!.map((c) => [c.case, Math.round(c.verticalN / LB)])).toEqual([["dead", 360], ["snow", 480]]);
    const type = Object.values(model.elements).find((e) => e.kind === "part_type")!;
    const data = JSON.parse((type as Extract<BimElement, { kind: "part_type" }>).definition.typeValues.truss_data as string);
    expect(data.bearings.map((b: { cases: object[] }) => b.cases.length)).toEqual([2, 2]);
    expect(data.source).toMatch(/struct.wood_truss_analysis/);
    expect(r.findings).toEqual([]);
  });
  it("rejects three supports sharing two bearings before editing either record, and accepts reordered keys", async () => {
    const analysis = reads(model).truss_analysis!;
    const type = Object.values(model.elements).find((e) => e.kind === "part_type")!;
    const base = { truss: type.id, set: "Balanced snow", replace: true };
    const three = await run(model, (ctx) => {
      const { nds: _nds, ...input } = analysis.input;
      structural.woodEngineering(ctx, { kind: "truss_analysis", name: "Three supports", id: analysis.id, revision: "B",
        input: { ...input, supports: [{ joint: "A", kind: "pin" }, { joint: "B", kind: "roller" }, { joint: "C", kind: "roller" }] } });
    });
    const before = [three.elements[analysis.id], three.elements[type.id]];
    const after = await run(three, (ctx) => {
      try {
        structural.trussReactions(ctx, { ...base, check: analysis.id, bearings: { A: "L", B: "L", C: "R" } });
        throw new Error("Accepted a duplicate bearing");
      } catch (e) {
        if (!String(e).includes("exactly one support")) throw e;
      }
      // Apply a harmless edit so the runner commits any earlier staged writes.
      building.level(ctx, { name: "Bearing refusal test", elevation: units.ft(60) });
    });
    expect([after.elements[analysis.id], after.elements[type.id]]).toEqual(before);
    const valid = await run(model, (ctx) => { structural.trussReactions(ctx, { ...base, check: analysis.id, bearings: { C: "R", A: "L" } }); });
    expect(reads(valid).truss_analysis!.findings).toEqual([]);
  });
  it("says when the truss's reactions are no longer its own", async () => {
    const type = Object.values(model.elements).find((e) => e.kind === "part_type")!;
    const changed = await run(model, (ctx) => { const { data } = building.woodTrussData(ctx, type.id); building.setWoodTrussData(ctx, type.id, { ...data, bearings: data.bearings.map((b) => ({ ...b, cases: b.cases?.map((c) => ({ ...c, verticalN: c.verticalN * 0.9 })) })) }); });
    expect(reads(changed).truss_analysis!.findings.map((f) => f.code)).toEqual(["reactions"]);
  });
  it.each(["constructor", "__proto__", "toString"])("keeps a joint named %s as its own reaction group", (joint) => {
    const reactions = [{ joint, set: "s", case: "D" as const, downLb: 100, rightLb: 0 }];
    const byJoint = trussBearingCases({ reactions }, "s");
    expect(Object.keys(byJoint)).toEqual([joint]);
    expect(byJoint).toEqual({ [joint]: [{ case: "dead", verticalN: 444.8 }] });
  });
  it("a wind case that lifts the truss is the uplift case; rain has none", () => {
    const x = (c: "W" | "R", downLb: number) => ({ set: "s", joint: "A", case: c, downLb, rightLb: 0 });
    expect(trussBearingCases({ reactions: [x("W", -100)] }, "s")).toEqual({ A: [{ case: "wind_up", verticalN: -444.8 }] });
    expect(trussBearingCases({ reactions: [x("W", 100)] }, "s")).toEqual({ A: [{ case: "wind_down", verticalN: 444.8 }] });
    const named = trussBearingCases({ reactions: [{ ...x("W", 100), joint: "__proto__" }] }, "s");
    expect(Object.getPrototypeOf(named)).toBeNull();
    expect(named).toHaveProperty(["__proto__"], [{ case: "wind_down", verticalN: 444.8 }]);
    expect(trussBearingCases({ reactions: [x("R", 100)] }, "s")).toHaveProperty("refused");
  });
});

it("the model check reports each one that is open", () => {
  const engine = new LintEngine();
  engine.build(model, []);
  const found = engine.check({ config: DEFAULT_LINT_CONFIG }).filter((f) => f.rule === "struct.wood_engineering_review");
  expect(found.map((f) => f.subject)).toContain("stale");
  expect(found.every((f) => f.elementIds.length > 0)).toBe(true);
});
it("each check has a sheet that carries its standing", () => {
  for (const r of Object.values(reads(model))) {
    const s = woodEngineeringSheet(model, { template: WOOD_ENGINEERING_SHEET_ID, subjectId: r.id } as never);
    if ("refused" in s) throw new Error(s.refused);
    expect(s.title).toMatch({ passes: /WITHIN/, fails: /FAILS/, incomplete: /INCOMPLETE/, refused: /NOT WORKED/ }[r.status]);
    expect(s.sections!.find((x) => x.title.startsWith("Checks"))!.rows.length).toBeGreaterThan(1);
  }
});
it("a notch where none is permitted is named, never called over its limit or left to read as a pass", () => {
  const base = reads(model).cut_section!;
  const [first, second] = Object.values(model.elements).flatMap((e) => (e.kind === "run_segment" ? [e] : [])).sort((a, b) => a.start.y - b.start.y);
  // One pipe left, moved to mid-span and down until it cuts the joist's bottom edge.
  const cuts = [...(base.input.cuts as { at_in: number }[])].sort((a, b) => a.at_in - b.at_in);
  const along = (Number(base.input.length_in) / 2 - cuts[0]!.at_in) * 25.4;
  const moved = (p: { x: number; y: number; z?: number }) => ({ ...p, y: p.y + along, z: (p.z ?? 0) - 4.5 * 25.4 });
  const next = without({ ...model, elements: { ...model.elements, [first!.id]: { ...first!, start: moved(first!.start), end: moved(first!.end) } as BimElement } }, second!.id);
  const r = reads(next).cut_section!;
  const id = (r.input.cuts as { id: string; kind: string }[]).find((c) => c.kind === "notch")!.id;
  expect(r.status).toBe("fails");
  expect(r.utilisation).toBeLessThan(1);
  expect(r.notPermitted).toBe(`${id} is in the middle third of the span`);
  const said = r.findings.find((f) => f.code === "fails")!.message;
  expect(said).toContain(`not permitted, whatever its strength: ${id} is in the middle third of the span`);
  expect(said).not.toContain("over its limit");
  const s = woodEngineeringSheet(next, { template: WOOD_ENGINEERING_SHEET_ID, subjectId: r.id } as never);
  if ("refused" in s) throw new Error(s.refused);
  expect(s.result.label).toMatch(/^NOT PERMITTED/);
  expect(s.inputs[0]!.basis).toMatch(/^NOT PERMITTED: /);
  expect(s.sections!.find((x) => x.title.startsWith("Checks"))!.rows[0]).toEqual(["What may be cut", `${id} is in the middle third of the span`, "-", "BARRED", "NDS 4.4.3"]);
});
